/**
 * The platform wiring around `handleSend`: who may trigger a send, and where the install settings come from.
 *
 * A send runs only for a frame whose DISPATCH CONTEXT says `messaging.send`. Core mints that context; a caller who invokes
 * the function directly (or through a tool token) cannot set it, so a forged `payload.kind` alone sends nothing.
 */

import { handleSend } from "./send.ts";
import type { ApnsSettings, Reporter, SendResult, SettingsReader } from "./frame.ts";
import type { AuthenticatedSender } from "./outbound.ts";

/** The dispatch context's own `kind`, set by core when it dispatches a provider send. */
export function isPlatformSend(context: unknown): boolean {
  return context !== null && typeof context === "object" && (context as Record<string, unknown>)["kind"] === "messaging.send";
}

export type ConfigClient = { baseUrl: string; projectSlug: string; extensionSlug: string; pluginToken: string };
export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; redirect: "error"; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

const READ_TIMEOUT_MS = 5000;
const ENTRY = /^([A-Za-z0-9-]+):([A-Za-z0-9.-]+)$/;

/** `bundle_ids` entries are `<app>:<bundle id>`. A malformed entry or a repeated app id refuses the whole read. */
export function parseBundleIds(list: unknown): Record<string, string> | undefined {
  if (!Array.isArray(list)) return undefined;
  const out: Record<string, string> = {};
  for (const item of list) {
    const m = typeof item === "string" ? ENTRY.exec(item) : null;
    if (m === null || Object.prototype.hasOwnProperty.call(out, m[1]!)) return undefined;
    out[m[1]!] = m[2]!;
  }
  return out;
}

/**
 * Reads this install's effective settings from `GET /@<project>/extensions/<slug>/config` with the
 * dispatch's own plugin token. Fails closed: any non-200, malformed answer, timeout or `needsReview` is `undefined`.
 */
export function configSettingsReader(client: ConfigClient, fetchFn: FetchFn = globalThis.fetch as unknown as FetchFn): SettingsReader {
  return {
    async read(): Promise<ApnsSettings | undefined> {
      try {
        const url = `${client.baseUrl}/@${encodeURIComponent(client.projectSlug)}/extensions/${encodeURIComponent(client.extensionSlug)}/config`;
        const res = await fetchFn(url, { method: "GET", headers: { authorization: `Bearer ${client.pluginToken}`, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
        if (res.status !== 200) return undefined;
        const data = ((await res.json()) as { data?: { values?: Record<string, unknown>; needsReview?: unknown } }).data;
        if (data === undefined || data === null || typeof data.values !== "object" || data.values === null || data.needsReview === true) return undefined;
        const bundleIds = parseBundleIds(data.values["bundle_ids"]);
        return bundleIds === undefined ? undefined : { bundleIds };
      } catch {
        return undefined;
      }
    },
  };
}

export type ServeDeps = {
  /** Built per dispatch from the frame's context (the plugin token is minted per call). */
  senderFor: (context: unknown) => AuthenticatedSender;
  settingsFor: (context: unknown) => SettingsReader;
  reporter: Reporter;
};

/** The function handler: a send only for a platform dispatch; anything else sends nothing and reads nothing. */
export async function serveSend(req: { payload: unknown; context?: unknown }, deps: ServeDeps): Promise<SendResult> {
  if (!isPlatformSend(req.context)) {
    return { result: "failed", code: "K9O_MESSAGING_PROVIDER_UNAVAILABLE", reason: "not_a_platform_dispatch" };
  }
  return handleSend(req.payload, { sender: deps.senderFor(req.context), settings: deps.settingsFor(req.context), reporter: deps.reporter });
}
