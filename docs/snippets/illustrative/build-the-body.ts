// Shows the notification body the extension builds from a frame, and that it stays inside the 4096-byte limit.
import { buildBody, MAX_PAYLOAD_BYTES, type PushFrame } from "../../../src/main.ts";

const frame: PushFrame = {
  kind: "messaging.send",
  channel: "push",
  sendId: "send-1042",
  recipientIndex: 0,
  deviceId: "<device-id>",
  platform: "ios",
  service: "apns",
  environment: "production",
  title: "Order shipped",
  text: "Your order is on its way.",
  reference: "order-1042",
  ttlSeconds: 3600,
  deviceLease: "<one-send-lease>",
};

const body = buildBody(frame);
// {"aps":{"alert":{"title":"Order shipped","body":"Your order is on its way."},"sound":"default"},"reference":"order-1042"}
console.log(body);
console.log(Buffer.byteLength(body, "utf8"), "of", MAX_PAYLOAD_BYTES, "bytes");

export {};
