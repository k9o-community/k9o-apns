import { describe, expect, test } from "bun:test";
import { configSettingsReader, isPlatformSend, parseBundleIds, serveSend, type FetchFn } from "../src/send-wiring.ts";
import type { AuthenticatedSender, LeasedRequest } from "../src/outbound.ts";

const frame = {
  kind: "messaging.send", channel: "push", sendId: "s1", recipientIndex: 0, deviceId: "d1", platform: "ios", service: "apns",
  environment: "production", title: "Hi", ttlSeconds: 60, deviceLease: "lease",
};
const good = { read: async () => ({ bundleIds: { main: "com.example.app" } }) };
const reporter = { report: async () => undefined };

function recorder() {
  const calls: LeasedRequest[] = [];
  const s: AuthenticatedSender = {
    async send(_role, request) {
      calls.push(request);
      return { status: 200, headers: { "apns-id": "abc" }, body: "" };
    },
  };
  return { s, calls };
}

describe("send wiring", () => {
  test("a platform dispatch sends", async () => {
    const { s, calls } = recorder();
    const r = await serveSend({ payload: frame, context: { kind: "messaging.send", pluginToken: "t" } }, { senderFor: () => s, settingsFor: () => good, reporter });
    expect(r.result).toBe("accepted");
    expect(calls.length).toBe(1);
  });
  test("a forged frame on any other context sends nothing and reads no settings", async () => {
    for (const context of [undefined, null, {}, { kind: "function" }, { kind: "mcp_tool" }, { kind: "bff" }, "messaging.send"]) {
      const { s, calls } = recorder();
      let read = 0;
      const r = await serveSend({ payload: frame, context }, { senderFor: () => s, settingsFor: () => ({ read: async () => (read++, undefined) }), reporter });
      expect(r).toMatchObject({ result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "not_a_platform_dispatch" });
      expect(calls.length).toBe(0);
      expect(read).toBe(0);
    }
    expect(isPlatformSend({ kind: "messaging.send" })).toBe(true);
  });
});

describe("bundle ids", () => {
  test("parses app:bundle entries", () => {
    expect(parseBundleIds(["main:com.example.app", "beta:com.example.beta"])).toEqual({ main: "com.example.app", beta: "com.example.beta" });
    expect(parseBundleIds([])).toEqual({});
  });
  test("refuses a repeated app, a malformed entry and a non-list", () => {
    expect(parseBundleIds(["main:a.b", "main:c.d"])).toBeUndefined();
    expect(parseBundleIds(["nocolon"])).toBeUndefined();
    expect(parseBundleIds(["main:a b"])).toBeUndefined();
    expect(parseBundleIds([1])).toBeUndefined();
    expect(parseBundleIds("main:a.b")).toBeUndefined();
    expect(parseBundleIds(["__proto__:a.b", "__proto__:c.d"])).toBeUndefined();
  });
});

const client = { baseUrl: "https://api.example.test", projectSlug: "p", extensionSlug: "apns", pluginToken: "tok" };
const values = { bundle_ids: ["main:com.example.app"] };
const fetchOf = (status: number, body: unknown, seen?: { url?: string; auth?: string }): FetchFn => async (url, init) => {
  if (seen !== undefined) { seen.url = url; seen.auth = init.headers["authorization"] as string; }
  return { status, json: async () => body };
};

describe("install settings read", () => {
  test("reads this install's config with the dispatch token", async () => {
    const seen: { url?: string; auth?: string } = {};
    const s = await configSettingsReader(client, fetchOf(200, { data: { values, needsReview: false } }, seen)).read();
    expect(s).toEqual({ bundleIds: { main: "com.example.app" } });
    expect(seen.url).toBe("https://api.example.test/@p/extensions/apns/config");
    expect(seen.auth).toBe("Bearer tok");
  });
  test("fails closed: non-200, needsReview, missing or bad list, bad body, throw", async () => {
    expect(await configSettingsReader(client, fetchOf(404, {})).read()).toBeUndefined();
    expect(await configSettingsReader(client, fetchOf(200, { data: { values, needsReview: true } })).read()).toBeUndefined();
    expect(await configSettingsReader(client, fetchOf(200, { data: { values: {} } })).read()).toBeUndefined();
    expect(await configSettingsReader(client, fetchOf(200, { data: { values: { bundle_ids: ["main:a.b", "main:c.d"] } } })).read()).toBeUndefined();
    expect(await configSettingsReader(client, fetchOf(200, { nope: 1 })).read()).toBeUndefined();
    expect(await configSettingsReader(client, async () => { throw new Error("down"); }).read()).toBeUndefined();
  });
  test("an end-to-end send reads the bundle id into the topic", async () => {
    const { s, calls } = recorder();
    const r = await serveSend(
      { payload: frame, context: { kind: "messaging.send" } },
      { senderFor: () => s, settingsFor: () => configSettingsReader(client, fetchOf(200, { data: { values, needsReview: false } })), reporter },
    );
    expect(r.result).toBe("accepted");
    expect(calls[0]!.headers["apns-topic"]).toBe("com.example.app");
  });
});

describe("credentials client", () => {
  test("the lease and the absolute url reach credentials.send", async () => {
    const { credentialsSender } = await import("../src/outbound.ts");
    const seen: Record<string, unknown>[] = [];
    const sender = credentialsSender({ send: async (_role, req) => (seen.push(req as unknown as Record<string, unknown>), { status: 200, headers: {}, body: new Uint8Array() }) });
    const { s: _unused } = recorder();
    const r = await serveSend({ payload: frame, context: { kind: "messaging.send" } }, { senderFor: () => sender, settingsFor: () => good, reporter });
    expect(r.result).toBe("accepted");
    expect(seen[0]!["deviceLease"]).toBe("lease");
    expect(String(seen[0]!["url"]).startsWith("https://")).toBe(true);
  });
});
