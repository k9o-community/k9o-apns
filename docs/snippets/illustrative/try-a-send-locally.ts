// Runs handleSend against an in-memory sender, so you can see accepted and token_invalid without calling Apple.
import { handleSend, type AuthenticatedSender, type PushFrame, type SendDeps } from "../../../src/main.ts";

const frame: PushFrame = {
  kind: "messaging.send",
  channel: "push",
  sendId: "send-1042",
  recipientIndex: 0,
  deviceId: "<device-id>",
  platform: "ios",
  service: "apns",
  environment: "sandbox",
  app: "main",
  title: "Order shipped",
  ttlSeconds: 3600,
  deviceLease: "<one-send-lease>",
};

// A stand-in for the platform's authenticated send. It answers with the status and body you give it.
const senderAnswering = (status: number, body: string, headers: Record<string, string> = {}): AuthenticatedSender => ({
  async send(role, request) {
    console.log("role:", role, "| topic:", request.headers["apns-topic"]);
    return { status, headers, body };
  },
});

const depsFor = (sender: AuthenticatedSender): SendDeps => ({
  sender,
  settings: { read: async () => ({ bundleIds: { main: "com.example.app" } }) },
  reporter: { report: async (r) => console.log("report:", r.kind, r.deviceId) },
});

console.log(await handleSend(frame, depsFor(senderAnswering(200, "", { "apns-id": "<apns-id>" }))));
// { result: "accepted", providerMessageId: "<apns-id>" }

console.log(await handleSend(frame, depsFor(senderAnswering(410, JSON.stringify({ reason: "Unregistered" })))));
// { result: "failed", code: "token_invalid", reason: "Unregistered" }

export {};
