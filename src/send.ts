/**
 * apns: send one notification to one iOS device.
 *
 * Deterministic broker, no inference. The title, text and reference are the caller's and are sent as given.
 * Nothing here writes a device token (there is none), a title, a text or a reference to a log, a table or an error.
 */

import { createHash } from "node:crypto";
import {
  parseFrame,
  type DeviceInvalidReport,
  type FailureCode,
  type PushFrame,
  type Reporter,
  type SendResult,
  type SettingsReader,
} from "./frame.ts";
import { APNS_URL, APNS_ROLE, sentState, type AuthenticatedSender, type LeasedRequest, type SenderResponse } from "./outbound.ts";

export const MAX_ATTEMPTS = 3;
/** Apple's payload ceiling for a notification (VoIP is 5120 and is not used). */
export const MAX_PAYLOAD_BYTES = 4096;
/** The lease lives 120 s; never wait longer than this between attempts. */
export const MAX_RETRY_WAIT_MS = 10_000;

export type SendDeps = {
  sender: AuthenticatedSender;
  settings: SettingsReader;
  reporter: Reporter;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Apple's answers that name the token itself. `DeviceTokenNotForTopic` is NOT among them: it comes from a wrong
 * bundle id in the install, so every device draws it, and it must never delete a device.
 */
const TOKEN_INVALID_REASONS = new Set(["Unregistered", "ExpiredToken", "BadDeviceToken"]);

const failed = (code: FailureCode, reason: string): SendResult => ({ result: "failed", code, reason });
const unavailable = (reason: string) => failed("K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason);

/** A UUID derived from the send and device ids, for tracing only: Apple does not dedupe on `apns-id`. It is NEVER sent as a request header: core's guest-header allowlist for a leased push delivery holds content-type, accept, apns-topic, apns-push-type, apns-priority and apns-expiration, and refuses `apns-id`. Apple creates the id and returns it in the response header. */
export function apnsId(sendId: string, deviceId: string): string {
  const h = createHash("sha256").update(`${sendId}\n${deviceId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function buildBody(frame: PushFrame): string {
  const alert: Record<string, string> = {};
  if (frame.title !== undefined) alert["title"] = frame.title;
  if (frame.text !== undefined) alert["body"] = frame.text;
  return JSON.stringify({
    aps: { alert, sound: "default" },
    ...(frame.reference !== undefined ? { reference: frame.reference } : {}),
  });
}

function topicFor(frame: PushFrame, bundleIds: Readonly<Record<string, string>>): string | undefined {
  if (frame.app !== undefined) return bundleIds[frame.app];
  const all = Object.values(bundleIds);
  return all.length === 1 ? all[0] : undefined;
}

/** A vendor reason is relayed only when it is a plain code word; anything else becomes `http_<status>` at the call site. */
const VENDOR_CODE = /^[A-Z_a-z]{1,64}$/;

function reasonOf(res: SenderResponse): string {
  try {
    const parsed = JSON.parse(res.body) as { reason?: unknown };
    return typeof parsed.reason === "string" && VENDOR_CODE.test(parsed.reason) ? parsed.reason : "";
  } catch {
    return "";
  }
}

function retryAfterMs(res: SenderResponse): number {
  const v = Number(res.headers["retry-after"]);
  return Number.isFinite(v) && v > 0 ? Math.min(v * 1000, MAX_RETRY_WAIT_MS) : 1000;
}

export async function handleSend(raw: unknown, deps: SendDeps): Promise<SendResult> {
  const frame = parseFrame(raw);
  if (frame === undefined) return unavailable("frame_malformed");

  const settings = await deps.settings.read();
  if (settings === undefined) return unavailable("settings_unavailable");
  const topic = topicFor(frame, settings.bundleIds);
  if (topic === undefined) return unavailable("app_not_configured");

  const body = buildBody(frame);
  if (Buffer.byteLength(body, "utf8") > MAX_PAYLOAD_BYTES) {
    return failed("K9O_MESSAGING_PUSH_PAYLOAD_INVALID", "payload_too_large");
  }

  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const request: LeasedRequest = {
    method: "POST",
    url: APNS_URL,
    headers: {
      "content-type": "application/json",
      "apns-topic": topic,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": String(Math.floor(now() / 1000) + frame.ttlSeconds),
    },
    body,
    deviceLease: frame.deviceLease,
  };

  let last = "no_attempt";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res: SenderResponse;
    try {
      res = await deps.sender.send(APNS_ROLE, request);
    } catch (e) {
      // Retry a transport error only when core wrote no request bytes; anything else may have reached Apple,
      // and Apple does not dedupe, so a repeat could deliver twice.
      if (sentState(e) === false && attempt < MAX_ATTEMPTS) {
        last = "transport_unsent";
        await sleep(1000);
        continue;
      }
      return unavailable(sentState(e) === false ? "transport_unsent" : "send_unknown");
    }
    const s = res.status;
    if (s >= 200 && s < 300) {
      return { result: "accepted", providerMessageId: res.headers["apns-id"] ?? apnsId(frame.sendId, frame.deviceId) };
    }
    const reason = reasonOf(res);
    // A 5xx leaves the outcome unknown: answer unavailable and never repeat. Only a 429 is retried.
    if (s >= 500) return unavailable(`http_${s}`);
    if (s === 429) {
      last = `http_${s}`;
      if (attempt < MAX_ATTEMPTS) {
        await sleep(retryAfterMs(res));
        continue;
      }
      return unavailable(last);
    }
    if (s === 413 || reason === "PayloadTooLarge") return failed("K9O_MESSAGING_PUSH_PAYLOAD_INVALID", "payload_too_large");
    if (TOKEN_INVALID_REASONS.has(reason)) {
      const report: DeviceInvalidReport = {
        kind: "device_invalid",
        sendId: frame.sendId,
        recipientIndex: frame.recipientIndex,
        deviceId: frame.deviceId,
      };
      // Best effort: core already removes the device on a vendor invalid-token receipt, so a failed or unwired report
      // must not change the result the platform gets.
      await deps.reporter.report(report).catch(() => undefined);
      return failed("token_invalid", reason);
    }
    // 403 key/team/environment faults and 400 request or topic faults: a defect here or in the install, never a device fault.
    return unavailable(reason !== "" ? reason : `http_${s}`);
  }
  return unavailable(last);
}
