import { describe, expect, test } from "bun:test";
import { handleSend, apnsId, MAX_ATTEMPTS, type SendDeps } from "../src/send.ts";
import { APNS_URL, APNS_ROLE, type AuthenticatedSender, type LeasedRequest, type SenderResponse } from "../src/outbound.ts";
import type { DeviceInvalidReport, PushFrame } from "../src/frame.ts";

const frame = (over: Partial<PushFrame> = {}): PushFrame => ({
  kind: "messaging.send", channel: "push", sendId: "snd_1", recipientIndex: 0, deviceId: "dvc_1", platform: "ios",
  service: "apns", environment: "production", app: "main", title: "Hello", text: "World", reference: "ref-1",
  ttlSeconds: 14400, deviceLease: "lease-opaque", ...over,
});
const res = (status: number, reason?: string, headers: Record<string, string> = {}): SenderResponse => ({
  status, headers, body: reason === undefined ? "" : JSON.stringify({ reason }),
});

function harness(script: (SenderResponse | Error)[]) {
  const calls: { role: string; req: LeasedRequest }[] = [];
  const reports: DeviceInvalidReport[] = [];
  const sleeps: number[] = [];
  let i = 0;
  const sender: AuthenticatedSender = {
    async send(role, req) {
      calls.push({ role, req });
      const next = script[Math.min(i++, script.length - 1)]!;
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const deps: SendDeps = {
    sender,
    settings: { async read() { return { bundleIds: { main: "com.example.app" } }; } },
    reporter: { async report(b) { reports.push(b); } },
    now: () => 1_700_000_000_000,
    sleep: async (ms) => { sleeps.push(ms); },
  };
  return { deps, calls, reports, sleeps };
}
const upstream = (sent: false | "unknown" | undefined) => {
  const e = new Error("upstream") as Error & { code: string; context?: Record<string, unknown> };
  e.code = "K9O_UPSTREAM_UNAVAILABLE";
  if (sent !== undefined) e.context = { sent, reason: "connection_failed" };
  return e;
};

describe("the request", () => {
  test("literal path, lease, apns headers, no Authorization, no token", async () => {
    const h = harness([res(200, undefined, { "apns-id": "abc" })]);
    const out = await handleSend(frame(), h.deps);
    expect(out).toEqual({ result: "accepted", providerMessageId: "abc" });
    const { role, req } = h.calls[0]!;
    expect(role).toBe(APNS_ROLE);
    expect(req.url).toBe(APNS_URL);
    expect(req.deviceLease).toBe("lease-opaque");
    expect(req.headers["apns-topic"]).toBe("com.example.app");
    expect(req.headers["apns-push-type"]).toBe("alert");
    expect(req.headers["apns-priority"]).toBe("10");
    expect(req.headers["apns-expiration"]).toBe(String(1_700_000_000 + 14400));
    expect(req.headers["apns-id"]).toBeUndefined();
    // Core's guest-header allowlist for a leased push delivery: any other request header is refused (guest_header_refused) and nothing reaches Apple.
    const ALLOWED = new Set(["content-type", "accept", "apns-topic", "apns-push-type", "apns-priority", "apns-expiration"]);
    for (const k of Object.keys(req.headers)) expect([k, ALLOWED.has(k.toLowerCase())]).toEqual([k, true]);
    expect(Object.keys(req.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    expect(JSON.parse(req.body)).toEqual({ aps: { alert: { title: "Hello", body: "World" }, sound: "default" }, reference: "ref-1" });
    expect(JSON.stringify(req)).not.toMatch(/token/i);
  });
  test("the caller's text is sent as given", async () => {
    const h = harness([res(200)]);
    await handleSend(frame({ title: "<b>\"x\"</b>", text: "a\nb" }), h.deps);
    expect(JSON.parse(h.calls[0]!.req.body).aps.alert).toEqual({ title: "<b>\"x\"</b>", body: "a\nb" });
  });
  test("an over-size payload is refused with no request", async () => {
    const h = harness([res(200)]);
    const out = await handleSend(frame({ text: "x".repeat(5000) }), h.deps);
    expect(out).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PUSH_PAYLOAD_INVALID" });
    expect(h.calls).toHaveLength(0);
  });
  test("a malformed frame, unreadable settings or an unmapped app makes no request", async () => {
    const h = harness([res(200)]);
    expect(await handleSend({ nope: 1 }, h.deps)).toMatchObject({ code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "frame_malformed" });
    expect(await handleSend(frame({ app: "other" }), h.deps)).toMatchObject({ reason: "app_not_configured" });
    expect(await handleSend(frame(), { ...h.deps, settings: { async read() { return undefined; } } })).toMatchObject({ reason: "settings_unavailable" });
    expect(h.calls).toHaveLength(0);
  });
  test("a frame with no app uses the install's only bundle id", async () => {
    const h = harness([res(200)]);
    await handleSend(frame({ app: undefined }), h.deps);
    expect(h.calls[0]!.req.headers["apns-topic"]).toBe("com.example.app");
  });
});

describe("answers", () => {
  test.each(["Unregistered", "ExpiredToken", "BadDeviceToken"])("%s reports the device invalid", async (reason) => {
    const h = harness([res(reason === "BadDeviceToken" ? 400 : 410, reason)]);
    const out = await handleSend(frame(), h.deps);
    expect(out).toMatchObject({ result: "failed", code: "token_invalid", reason });
    expect(h.reports).toEqual([{ kind: "device_invalid", sendId: "snd_1", recipientIndex: 0, deviceId: "dvc_1" }]);
    expect(h.calls).toHaveLength(1);
  });
  test.each([
    [403, "InvalidProviderToken"], [403, "ExpiredProviderToken"], [403, "BadEnvironmentKeyIdInToken"], [403, "Forbidden"],
    [400, "BadTopic"], [400, "DeviceTokenNotForTopic"], [400, "TopicDisallowed"], [400, "InvalidPushType"],
  ])("%d %s is a provider fault and deletes nothing", async (status, reason) => {
    const h = harness([res(status, reason)]);
    const out = await handleSend(frame(), h.deps);
    expect(out).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason });
    expect(h.reports).toHaveLength(0);
  });
  test.each(["x".repeat(65), "Bad\nReason", "bad reason", "Bad1", ""])("an unbounded vendor reason %j is not relayed", async (reason) => {
    const h = harness([res(400, reason)]);
    const out = await handleSend(frame(), h.deps);
    expect(out).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "http_400" });
    expect(h.reports).toHaveLength(0);
  });
  test("413 is a payload error", async () => {
    const h = harness([res(413, "PayloadTooLarge")]);
    expect(await handleSend(frame(), h.deps)).toMatchObject({ code: "K9O_MESSAGING_PUSH_PAYLOAD_INVALID" });
  });
});

describe("retries", () => {
  test("429 then 200: retried once, retry-after honoured", async () => {
    const h = harness([res(429, "TooManyRequests", { "retry-after": "2" }), res(200)]);
    expect((await handleSend(frame(), h.deps)).result).toBe("accepted");
    expect(h.calls).toHaveLength(2);
    expect(h.sleeps).toEqual([2000]);
  });
  test("a 5xx is not retried: one call, answered unavailable", async () => {
    const h = harness([res(503, "ServiceUnavailable"), res(200)]);
    const out = await handleSend(frame(), h.deps);
    expect(out).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "http_503" });
    expect(h.calls).toHaveLength(1);
  });
  test("a 429 that never clears stops at three attempts", async () => {
    const h = harness([res(429, "TooManyRequests")]);
    expect(await handleSend(frame(), h.deps)).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "http_429" });
    expect(h.calls).toHaveLength(MAX_ATTEMPTS);
  });
  test("a transport error with sent:false is retried", async () => {
    const h = harness([upstream(false), res(200)]);
    expect((await handleSend(frame(), h.deps)).result).toBe("accepted");
    expect(h.calls).toHaveLength(2);
  });
  test.each([["unknown", upstream("unknown")], ["missing field", upstream(undefined)], ["not a platform error", new Error("boom")]])(
    "a transport error with sent %s is never retried",
    async (_n, err) => {
      const h = harness([err, res(200)]);
      const out = await handleSend(frame(), h.deps);
      expect(out).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "send_unknown" });
      expect(h.calls).toHaveLength(1);
    },
  );
});

describe("secrets stay out", () => {
  test("no result or report carries the lease or any title or text", async () => {
    const h = harness([res(410, "Unregistered")]);
    const out = await handleSend(frame({ title: "SECRET-T", text: "SECRET-X", reference: "SECRET-R" }), h.deps);
    const seen = JSON.stringify([out, h.reports]);
    for (const s of ["SECRET-T", "SECRET-X", "SECRET-R", "lease-opaque"]) expect(seen).not.toContain(s);
  });
});

describe("the report is best effort", () => {
  test("a throwing reporter still returns token_invalid", async () => {
    const h = harness([res(410, "Unregistered")]);
    const deps = { ...h.deps, reporter: { async report() { throw new Error("no report call wired"); } } };
    expect(await handleSend(frame(), deps)).toMatchObject({ result: "failed", code: "token_invalid" });
  });
});

describe("the wire shapes the platform reads", () => {
  test("the answer carries `result`, which providers.ts parseProviderAnswer reads; `status` would be read as unclear", async () => {
    const h = harness([res(200, undefined, { "apns-id": "abc" })]);
    const ok = JSON.parse(JSON.stringify(await handleSend(frame(), h.deps)));
    expect(ok).toEqual({ result: "accepted", providerMessageId: "abc" });
    expect(ok.status).toBeUndefined();
    const h2 = harness([res(410, "Unregistered")]);
    const bad = JSON.parse(JSON.stringify(await handleSend(frame(), h2.deps)));
    expect(bad.result).toBe("failed");
    expect(bad.code).toMatch(/^[A-Za-z0-9_.:-]{1,64}$/);
  });
  test("a frame with a title only, a text only, or no reference is valid", async () => {
    for (const over of [{ text: undefined }, { title: undefined }, { reference: undefined }] as Partial<PushFrame>[]) {
      const h = harness([res(200, undefined, { "apns-id": "x" })]);
      expect((await handleSend({ ...frame(), ...over }, h.deps)).result).toBe("accepted");
      const body = JSON.parse(h.calls[0]!.req.body);
      if (over.reference === undefined && "reference" in over) expect(body.reference).toBeUndefined();
      if ("text" in over) expect(body.aps.alert.body).toBeUndefined();
      if ("title" in over) expect(body.aps.alert.title).toBeUndefined();
    }
    const h = harness([res(200)]);
    expect((await handleSend({ ...frame(), title: undefined, text: undefined }, h.deps)).result).toBe("failed");
    expect(h.calls).toHaveLength(0);
  });
});
