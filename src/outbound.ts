/**
 * The one outbound call: `authenticated_send` to Apple through core.
 *
 * Core holds the Apple key, signs and refreshes the provider token, holds the HTTP/2 connection,
 * picks the host from the device's environment and inserts the device token for the literal path
 * `/3/device/:device` under the lease. This file sets NO `authorization` header and never sees a
 * key, a provider token or a device token.
 */

/** Credential roles the install may bind (manifest `requires[].role`); core chooses by the device's environment. */
export const APNS_ROLE = "apns-key";
export const APNS_ROLE_PRODUCTION = "apns-key-production";
export const APNS_ROLE_SANDBOX = "apns-key-sandbox";
export const APNS_ROLES = [APNS_ROLE, APNS_ROLE_PRODUCTION, APNS_ROLE_SANDBOX] as const;

/** Written literally, as an absolute URL (the binding is host-bound): core checks the path is exactly `/3/device/:device`, swaps in the authority for the device's environment and substitutes the token for `:device`. */
export const APNS_URL = "https://api.push.apple.com/3/device/:device";

export type LeasedRequest = {
  method: "POST";
  url: typeof APNS_URL;
  headers: Record<string, string>;
  body: string;
  /** Local field: the SDK's send request has no lease yet. */
  deviceLease: string;
};

export type SenderResponse = { status: number; headers: Record<string, string>; body: string };

/** Mirrors `authenticated_send(role, request)`. A transport failure throws a platform error carrying `context.sent`. */
export interface AuthenticatedSender {
  send(role: string, request: LeasedRequest): Promise<SenderResponse>;
}

export interface CredentialsClient {
  send(role: string, request: LeasedRequest): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }>;
}

export function credentialsSender(credentials: CredentialsClient): AuthenticatedSender {
  return {
    async send(role, request) {
      const res = await credentials.send(role, request);
      return { status: res.status, headers: res.headers, body: new TextDecoder().decode(res.body) };
    },
  };
}

export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new Error("no authenticated sender is wired; no request was made");
  },
};

/** What a thrown transport failure says about whether core wrote any request bytes. */
export function sentState(e: unknown): false | "unknown" {
  if (e instanceof Error && (e as { code?: unknown }).code === "K9O_UPSTREAM_UNAVAILABLE") {
    const ctx = (e as { context?: Record<string, unknown> }).context;
    if (ctx !== undefined && ctx["sent"] === false) return false;
  }
  return "unknown";
}
