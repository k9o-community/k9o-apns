/**
 * k9o-apns: apns, Apple Push Notification Service.
 *
 * A messaging provider behind `k9o.messaging.send` for the `push` channel, serving iOS devices through Apple's
 * push service with the installer's own Apple developer key. The platform hands this function one frame per
 * device; the function makes one `authenticated_send` to Apple and reports `accepted` or `failed`.
 *
 * Credential custody: this package holds no vendor credential and no device token. `requires` names the key
 * roles; core holds the key, signs and refreshes Apple's provider token, holds the HTTP/2 connection, picks the
 * host from the device's environment and inserts the device token into the literal path `/3/device/:device`
 * under the frame's one-send lease. The request carries no Authorization header.
 *
 * LOCAL TYPE EXTENSIONS (drop when the SDK carries them): `messaging_provider` and the `signed_jwt_bearer`
 * shape with `apns` issuer. The gateway validator refuses
 * these fields until they exist; everything else in the manifest passes.
 *
 * Not implemented: the report call for `device_invalid` (`k9o.messaging.report`, no SDK helper exists),
 * the status page, and core's push routes. The install settings are read from the install's own config route per dispatch.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

export const APNS_FUNCTION = "send";
// The `bundle_ids` install setting is declared in `install_config` below. Each dispatch reads it
// (src/send-wiring.ts `configSettingsReader`), an unreadable or unreviewed setting refuses the send `settings_unavailable`.
const APPLE_HOSTS = ["api.push.apple.com", "api.sandbox.push.apple.com"] as const;

type PushRequires = {
  readonly role: string;
  readonly shape: "signed_jwt_bearer";
  readonly issuer: "apns";
  readonly destination_hosts: readonly string[];
};
type MessagingProvider = {
  readonly channels: readonly ["push"];
  readonly platforms: readonly ["ios"];
  readonly push_service: "apns";
  readonly send_function: string;
};
type ApnsManifest = Omit<Manifest, "requires"> & {
  readonly requires: readonly PushRequires[];
  readonly messaging_provider: MessagingProvider;
};

const PRODUCTION_HOST = ["api.push.apple.com"] as const;
const SANDBOX_HOST = ["api.sandbox.push.apple.com"] as const;
// Core never uses the other environment's key, so each environment role names only its own host; the shared role covers both.
const role = (name: string, hosts: readonly string[] = APPLE_HOSTS): PushRequires => ({ role: name, shape: "signed_jwt_bearer", issuer: "apns", destination_hosts: hosts });

export const manifest: ApnsManifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "apns",
  name: "Apple Push Notifications",
  version: "0.1.10",

  publisher: { name: "Kilimanjaro", url: "https://kilimanjaro.dev" },

  description:
    "Send push notifications to iOS devices through Apple's push service with your own Apple developer key. The notification says what your project says.",

  messaging_provider: {
    channels: ["push"],
    platforms: ["ios"],
    push_service: "apns",
    send_function: APNS_FUNCTION,
  },

  permissions: [
    // The one outbound call per device: core signs it with the bound key role and inserts the device token.
    { domain: "egress", action: "authenticated_send", qualifier: ["apns-key", "apns-key-production", "apns-key-sandbox"] },
  ],

  requires: [role("apns-key"), role("apns-key-production", PRODUCTION_HOST), role("apns-key-sandbox", SANDBOX_HOST)],

  install_config: [
    {
      key: "bundle_ids",
      label: "App bundle ids",
      description: "One entry per app, written <app>:<bundle id>, for example main:com.example.app. The app is the id your project registers its devices under. Two entries for one app are refused.",
      type: "list",
      default: [],
      max_items: 50,
      item_max_length: 155,
      item_pattern: "^[A-Za-z0-9-]+:[A-Za-z0-9.-]+$",
      sink: "header_value",
    },
  ],

  surfaces: {
    console: null,
    runtime_api: null,
    background_logic: {
      functions: [
        {
          name: APNS_FUNCTION,
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "apns send function: one authenticated send to Apple per device frame.",
        },
      ],
    },
  },

  attribution: { built_by: "Kilimanjaro", function_category: "notification-messaging" },

  listing: {
    documentation_url: "https://github.com/k9o-community/k9o-apns/docs/",
    tagline: "Push to iOS devices with your own Apple key.",
    description: `Sends push notifications from your project to the iOS devices of your end users through Apple's push service. You add your own Apple developer key, key id and team id, and list the bundle ids of your apps. The platform holds the key and signs for Apple, so this extension never sees it.

You decide what a notification says. The title and text you write are sent to Apple as given, and Apple delivers them to the device. The send result tells you whether Apple accepted the notification. Apple does not report delivery, so there is no delivered or read status.

A device is removed when Apple says its token is no longer valid, so a user who turns notifications off or removes the app drops out on its own.`,
    categories_secondary: ["messaging", "push", "ios", "notifications"],
    keywords: ["apns", "apple", "push", "ios", "notifications", "messaging"],
  },
} as unknown as ApnsManifest;
