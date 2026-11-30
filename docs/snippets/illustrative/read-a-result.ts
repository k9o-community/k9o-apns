// Shows how to turn a send result into the next step: done, drop the device, shorten the message, or fix the install.
import type { SendResult } from "../../../src/main.ts";

export function nextStep(result: SendResult): string {
  if (result.result === "accepted") return "Apple accepted it. This is not a delivery receipt.";
  switch (result.code) {
    case "token_invalid":
      return `Apple says the device token is no longer valid (${result.reason}). The platform can drop the device.`;
    case "K9O_MESSAGING_PUSH_PAYLOAD_INVALID":
      // The reason carried with this code is payload_too_large.
      return `The notification body is over 4096 bytes (${result.reason}). Shorten the title, text or reference.`;
    case "K9O_MESSAGING_PROVIDER_UNAVAILABLE":
      // The reason says what to check: settings_unavailable, app_not_configured, http_<status>, or Apple's own reason word.
      return `The send did not complete: ${result.reason}. See the troubleshooting table in usage-guide.md.`;
  }
}

console.log(nextStep({ result: "failed", code: "K9O_MESSAGING_PUSH_PAYLOAD_INVALID", reason: "payload_too_large" }));

export {};
