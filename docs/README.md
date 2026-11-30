# Apple Push Notifications

The Apple Push Notifications extension (slug `apns`) is a messaging provider for the `push` channel. When your project sends a push notification to an iOS device, the platform hands this extension one frame per device, and the extension makes one authenticated request to Apple's push service (`api.push.apple.com`, or `api.sandbox.push.apple.com` for sandbox devices) and reports `accepted` or `failed`. The extension holds no Apple key and no device token: the platform signs the request with your key and inserts the device token itself.

## Contents

1. [What it does and does not do](#1-what-it-does-and-does-not-do)
2. [Requirements](#2-requirements)
3. [Install and configure](#3-install-and-configure)
4. [What a send looks like](#4-what-a-send-looks-like)
5. [Results and failures](#5-results-and-failures)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Troubleshooting](#8-troubleshooting)
9. [Run the tests](#9-run-the-tests)

## 1. What it does and does not do

**It does**

- Send one notification to one iOS device per frame, with the title, text and reference your project supplies, as given.
- Choose the app's bundle id (the `apns-topic`) from the `bundle_ids` setting.
- Retry a rate-limited send (HTTP 429) and a send the platform reports it never wrote, up to 3 attempts in all.
- Answer `token_invalid` when Apple says the device token is no longer valid, so the platform can drop the device.
- Refuse to act on anything that is not a platform dispatch of a `messaging.send` frame.

**It does not**

- Hold, show or log the Apple key, a provider token or a device token. The request carries no `Authorization` header.
- Report delivery. Apple answers whether it accepted the notification; there is no delivered or read status.
- Serve a Console page, a route or a webhook. It exposes one background function, `send`.
- Send anything other than alert notifications (`apns-push-type: alert`, priority 10, sound `default`).
- Store anything: no table, no log line with a title, text, reference or token.

## 2. Requirements

| Need | Detail |
|---|---|
| Apple developer key | An APNs authentication key from your Apple developer account, with its key id and team id. |
| Credential roles | `apns-key` (used for both environments), and optionally `apns-key-production` (production host only) and `apns-key-sandbox` (sandbox host only). Each has shape `signed_jwt_bearer` with issuer `apns`. A project admin enters the key; it is held by the platform's credential custody and never shown again. |
| Network | The platform sends to `api.push.apple.com` and `api.sandbox.push.apple.com` on behalf of the extension. Allow them if your deployment restricts outbound traffic. |
| Grants | `egress` authenticated send on roles `apns-key`, `apns-key-production` and `apns-key-sandbox`. |

## 3. Install and configure

Install the extension in the project from the catalogue, enter your Apple key for the role you use, then set the install setting.

| Setting (label) | Key | Type | Default | Range | Effect |
|---|---|---|---|---|---|
| App bundle ids | `bundle_ids` | list of string | empty | at most 50 entries; each up to 155 characters, matching `<app>:<bundle id>` (letters, digits and hyphens, a colon, then letters, digits, dots and hyphens) | One entry per app, for example `main:com.example.app`. The app is the id your project registers its devices under. Two entries for one app are refused. |

When a frame names an app, the extension looks up that app's bundle id. When a frame names no app, the extension sends only if exactly one entry is configured; with none or several it refuses with `app_not_configured`.

The setting is read on every send from the install's own config route with the dispatch's plugin token, never from a request body. If the read fails, returns a non-200 answer, takes longer than 5 seconds, is malformed (including a malformed or repeated entry), or the install needs review, the send is refused with `settings_unavailable` and nothing is sent to Apple.

## 4. What a send looks like

The platform calls the `send` function with a frame for one device. The frame carries the send id, the device id, the environment (`sandbox` or `production`), an optional app id, a title and/or text (at least one), an optional reference, a time to live in seconds and a one-send lease. It carries no device token.

The extension builds the notification body as `{"aps":{"alert":{"title","body"},"sound":"default"}}`, plus `reference` at the top level when given, and posts it to `/3/device/:device` with these headers: `content-type: application/json`, `apns-topic` (the bundle id), `apns-push-type: alert`, `apns-priority: 10` and `apns-expiration` (the current time plus the time to live). The platform checks the path, picks the host for the device's environment and fills in the device token. The extension does not send `apns-id`; on acceptance the result carries the id Apple returns, or a derived trace id when Apple returns none.

A frame is accepted only when it is a `messaging.send` push frame for platform `ios` and service `apns`, with a non-empty send id (up to 128 characters from `A-Z a-z 0-9 . _ : ~ / -`), device id and lease, an integer recipient index, an integer time to live of at least 1, and a title or text. Anything else is answered `frame_malformed`.

Here is a frame for one sandbox device, and the result the extension returns for it. The frame has no device token.

```ts
import type { PushFrame, SendResult } from "@k9o-ext/apns";

const frame: PushFrame = {
  kind: "messaging.send",
  channel: "push",
  sendId: "send-1042",
  recipientIndex: 0,
  deviceId: "<device-id>",
  platform: "ios",
  service: "apns",
  environment: "sandbox",
  app: "main", // matches the "main" entry of bundle_ids, e.g. "main:com.example.app"
  title: "Order shipped",
  text: "Your order is on its way.",
  reference: "order-1042",
  ttlSeconds: 3600,
  deviceLease: "<one-send-lease>",
};

// Apple answered 2xx: providerMessageId is the apns-id Apple returned.
const accepted: SendResult = { result: "accepted", providerMessageId: "<apns-id>" };

// Apple answered Unregistered: the platform can drop the device.
const rejected: SendResult = { result: "failed", code: "token_invalid", reason: "Unregistered" };
```

The [usage guide](usage-guide.md) and the [snippets](snippets/) show the set-up, a local run of a send, and how to read each result.

## 5. Results and failures

The extension adds no error code of its own. A send ends in one of:

| Result | When |
|---|---|
| `accepted` | Apple answered 2xx. |
| `failed` with `token_invalid` | Apple answered `Unregistered`, `ExpiredToken` or `BadDeviceToken`. The extension also makes a best-effort report so the platform can remove the device. `DeviceTokenNotForTopic` is never treated as an invalid token, because it comes from a wrong bundle id in the install. |
| `failed` with `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` | The body is over 4096 bytes (checked before anything is sent), or Apple answered 413 or `PayloadTooLarge`. |
| `failed` with `K9O_MESSAGING_PROVIDER_UNAVAILABLE` | Everything else. The reason is one of: `not_a_platform_dispatch`, `frame_malformed`, `settings_unavailable`, `app_not_configured`, `transport_unsent`, `send_unknown`, `http_<status>` for a 5xx, a repeated 429 or an unnamed error, or Apple's own reason word (for example for a key, team, environment or topic fault). |

A 5xx answer, or a transport failure that may have reached Apple, is never repeated, because Apple does not deduplicate and a repeat could deliver twice.

## 6. What it stores and where it sends data

The extension stores nothing and writes no table. Titles, text, references and device tokens are in transit only and appear in no log and no error message. A vendor reason is relayed only when it is a plain code word of letters and underscores up to 64 characters.

What leaves the platform: one HTTPS request per attempt to Apple's push service, sent through the platform's authenticated send. It carries the notification body and the headers listed in [section 4](#4-what-a-send-looks-like). The extension sends to no other host; it also reads its own install config from the platform.

## 7. Limits

| Limit | Value |
|---|---|
| Notification body | 4096 bytes |
| Attempts per device | 3 |
| Wait between attempts | 1 second, or Apple's `retry-after` up to 10 seconds for a 429 |
| Retried outcomes | 429, and a transport failure the platform reports as not sent |
| Settings read timeout | 5 seconds, redirects refused |
| Bundle id entries | 50 |

## 8. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `settings_unavailable` | The install setting could not be read, or the install needs review. | Open the install settings, review and save them. |
| `app_not_configured` | The frame's app has no entry, or the frame names no app and the list does not hold exactly one entry. | Add `<app>:<bundle id>` for that app. |
| `token_invalid` for every device | Rare; check first for a wrong bundle id (that draws `DeviceTokenNotForTopic`, not `token_invalid`) or the wrong environment. | Check the bundle id and the key's environment role. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `InvalidProviderToken` or `TopicDisallowed` | Apple rejected the key, team id or topic. | Check the key, key id, team id and bundle id. |
| `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` with reason `payload_too_large` | The title, text and reference together exceed 4096 bytes. | Shorten them. |

## 9. Run the tests

From the repository root run `bun test`. The tests in `test/` cover the manifest, the send logic and its retries, the platform wiring and the function boot.
