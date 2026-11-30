// Shows the frame the platform hands to the extension for one iOS device, and the two result shapes a send can end in.
import type { PushFrame, SendResult } from "../../../src/main.ts";

export const frame: PushFrame = {
  kind: "messaging.send",
  channel: "push",
  sendId: "send-1042",
  recipientIndex: 0,
  deviceId: "<device-id>",
  platform: "ios",
  service: "apns",
  environment: "sandbox",
  app: "main", // optional; matches the "main" entry of the bundle_ids setting
  title: "Order shipped",
  text: "Your order is on its way.",
  reference: "order-1042", // optional; sent at the top level of the notification body
  ttlSeconds: 3600,
  deviceLease: "<one-send-lease>", // the frame carries no device token
};

export const accepted: SendResult = { result: "accepted", providerMessageId: "<apns-id>" };
export const rejected: SendResult = { result: "failed", code: "token_invalid", reason: "Unregistered" };
