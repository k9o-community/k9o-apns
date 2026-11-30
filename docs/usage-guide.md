# Apple Push Notifications usage guide

For integrators and operators. Each task starts from a project and ends in a result you can check. The extension has no route and no Console page: the platform calls its `send` function, one frame per device. The [README](README.md) has the reference for settings, limits and results. The code files are in [snippets](snippets/), under `snippets/illustrative/`; they import from the extension's own source.

## Contents

1. [Set it up](#1-set-it-up)
2. [What the platform sends to the extension](#2-what-the-platform-sends-to-the-extension)
3. [What goes to Apple](#3-what-goes-to-apple)
4. [What comes back](#4-what-comes-back)
5. [Try a send without calling Apple](#5-try-a-send-without-calling-apple)
6. [Limits](#6-limits)
7. [Troubleshooting](#7-troubleshooting)

## 1. Set it up

**Goal:** Let your project send push notifications to iOS devices with your own Apple key.

**Before you start**

- An APNs authentication key from your Apple developer account, with its key id and team id.
- The bundle id of each iOS app that registers devices with your project.
- A project admin, and permission to install an extension in the project.

**Steps**

1. Install Apple Push Notifications (`apns`) from the catalogue.
2. Enter your Apple key for the role `apns-key`. It is used for both the production and the sandbox host. If you want one key per environment, enter `apns-key-production` (production host only) and `apns-key-sandbox` (sandbox host only) as well. Each role has shape `signed_jwt_bearer` with issuer `apns`. The key is held by the platform's credential custody and never shown again; the extension never receives it.
3. In the install settings, fill `bundle_ids` with one entry per app, written `<app>:<bundle id>`, for example `main:com.example.app`. The app is the id your project registers its devices under. At most 50 entries, each up to 155 characters. Two entries for one app are refused.
4. If your deployment restricts outbound traffic, allow `api.push.apple.com` and `api.sandbox.push.apple.com`.

**Check**

- A send to a device of the app is answered `accepted` (task 4). Until `bundle_ids` is set, every send is answered `failed` with reason `app_not_configured`.

**When it goes wrong**

- `settings_unavailable`: the setting could not be read, an entry is malformed or repeats an app id, or the install needs review. Open the install settings, review and save them. [`check-bundle-ids.ts`](snippets/illustrative/check-bundle-ids.ts) shows which lists are accepted.
- `app_not_configured`: the frame's app has no entry, or the frame names no app and the list does not hold exactly one entry.

## 2. What the platform sends to the extension

**Goal:** Know what a frame holds, so you can tell why a send was refused.

The platform hands the `send` function one frame per device. A call that is not a platform dispatch of `messaging.send` is answered `failed` with reason `not_a_platform_dispatch`; nothing is read or sent.

| Field | Type | Meaning |
|---|---|---|
| `kind` | `"messaging.send"` | Fixed. |
| `channel` | `"push"` | Fixed. |
| `platform` | `"ios"` | Fixed. |
| `service` | `"apns"` | Fixed. |
| `sendId` | string | 1 to 128 characters from `A-Z a-z 0-9 . _ : ~ / -`. |
| `recipientIndex` | integer | The recipient's index within the send. |
| `deviceId` | string | The platform's id for the device. Not the device token. |
| `environment` | `"sandbox"` or `"production"` | Picks the Apple host. |
| `app` | string, optional | The project's app id; looks up the bundle id. |
| `title`, `text` | string, optional | At least one of the two must be non-empty. |
| `reference` | string, optional | Sent at the top level of the body. |
| `ttlSeconds` | integer, 1 or more | Sets `apns-expiration`: how long Apple holds the notification for an offline device. |
| `deviceLease` | string | The one-send lease. The platform uses it to insert the device token. |

There is no device token in the frame. A frame that does not match this table is answered `failed` with reason `frame_malformed`.

[`push-frame.ts`](snippets/illustrative/push-frame.ts) holds a typed frame and the two result shapes.

**Check**

- A frame of this shape for a configured app reaches Apple (task 3).

**When it goes wrong**

- `frame_malformed`: a field is missing or has the wrong type, or the send id has a character outside the list. This is a defect in whatever built the frame, not in the device.

## 3. What goes to Apple

**Goal:** Know what Apple receives for one frame.

**Steps**

1. The extension looks up the bundle id: the entry for `app`, or the only entry when the frame names no app.
2. It builds the body `{"aps":{"alert":{"title","body"},"sound":"default"}}` (`title` and `body` only when given), plus `reference` at the top level when given. [`build-the-body.ts`](snippets/illustrative/build-the-body.ts) prints one.
3. It posts the body to `/3/device/:device` with these headers: `content-type: application/json`, `apns-topic` (the bundle id), `apns-push-type: alert`, `apns-priority: 10` and `apns-expiration` (the current time in seconds plus `ttlSeconds`). It sets no `Authorization` header and no `apns-id`.
4. The platform signs the request with your key, picks the host for the device's environment and inserts the device token.

The title, text and reference are sent as given. The extension does not inspect them and does not keep them.

**Check**

- Apple answers 2xx for a valid device and topic.

**When it goes wrong**

- Apple's answer is mapped in task 4.

## 4. What comes back

**Goal:** Read the result of one send.

A send ends in `accepted` or `failed`. The extension adds no error code of its own.

**Accepted.** `{ result: "accepted", providerMessageId }`. Apple answered 2xx. `providerMessageId` is the `apns-id` Apple returned, or an id derived from the send id and device id when Apple returned none. Accepted means Apple took the notification. Apple does not report delivery.

**Failed.** `{ result: "failed", code, reason }`. `code` is one of three values; `reason` says more.

| `code` | `reason` | Meaning |
|---|---|---|
| `token_invalid` | `Unregistered`, `ExpiredToken` or `BadDeviceToken` | Apple says the device token is no longer valid. The extension also makes a best-effort report so the platform can remove the device; a failed report does not change the result. `DeviceTokenNotForTopic` is never treated this way, because it comes from a wrong bundle id in the install. |
| `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` | `payload_too_large` | The body is over 4096 bytes (checked before anything is sent), or Apple answered 413 or `PayloadTooLarge`. `payload_too_large` is a reason carried with this code, not a result of its own. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` | `not_a_platform_dispatch` | The call was not a platform dispatch of `messaging.send`. |
| | `frame_malformed` | The frame does not match task 2. |
| | `settings_unavailable` | The install setting could not be read, or the install needs review. Nothing was sent. |
| | `app_not_configured` | No bundle id for the frame's app. Nothing was sent. |
| | `transport_unsent` | The platform reported it never wrote the request, on all 3 attempts. |
| | `send_unknown` | The request may have reached Apple. It is not repeated. |
| | `http_<status>` | A 5xx answer, a 429 on the third attempt, or any other answer that carries no usable reason word. |
| | an Apple reason word, for example `InvalidProviderToken`, `TopicDisallowed` or `BadTopic` | Apple rejected the key, team id, topic or request. A reason word is relayed only when it is letters and underscores, up to 64 characters. |

[`read-a-result.ts`](snippets/illustrative/read-a-result.ts) turns each code into a next step.

**Check**

- An accepted send carries a `providerMessageId`. A failed one carries a code from the table and a reason.

**When it goes wrong**

- A reason you do not find above is Apple's own word. Read it against Apple's documentation for the push service.

## 5. Try a send without calling Apple

**Goal:** See the results of task 4 on your machine, with no key and no device.

**Before you start**

- A checkout of the repository and Bun.

**Steps**

1. Open [`try-a-send-locally.ts`](snippets/illustrative/try-a-send-locally.ts). It calls `handleSend` with an in-memory sender that answers with a status and body you choose, in-memory settings and a reporter that prints.
2. Run it from the repository root: `bun docs/snippets/illustrative/try-a-send-locally.ts`.
3. Change the status and body the sender answers with to see other results, for example `400` with `{"reason":"BadTopic"}`.

**Check**

- The first send prints `accepted`; the second prints `failed` with `token_invalid`.

**When it goes wrong**

- If the imports do not resolve, run the file from the repository root.

## 6. Limits

| Limit | Value |
|---|---|
| Notification body | 4096 bytes |
| Attempts per device | 3 |
| Wait between attempts | 1 second, or Apple's `retry-after` up to 10 seconds for a 429 |
| Retried outcomes | 429, and a transport failure the platform reports as not sent |
| Not retried | 5xx, and a transport failure that may have reached Apple, because a repeat could deliver twice |
| Settings read timeout | 5 seconds, redirects refused |
| Bundle id entries | 50, each up to 155 characters |
| Notification kind | alert, priority 10, sound `default` |

## 7. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `settings_unavailable` | The install setting could not be read, an entry is malformed or repeated, or the install needs review. | Open the install settings, review and save them. |
| `app_not_configured` | The frame's app has no entry, or the frame names no app and the list does not hold exactly one entry. | Add `<app>:<bundle id>` for that app. |
| `frame_malformed` | The frame does not match the table in task 2. | Fix whatever built the frame. |
| `not_a_platform_dispatch` | The function was called directly, not by the platform's send. | Send through the platform. |
| `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` with reason `payload_too_large` | The title, text and reference together exceed 4096 bytes. | Shorten them. |
| `token_invalid` for one device | The user removed the app or turned notifications off. | None; the platform can drop the device. |
| `token_invalid` for every device | The device tokens belong to the other environment, or the wrong key role is bound. | Check the `environment` of the devices and the key's environment role. A wrong bundle id draws `DeviceTokenNotForTopic`, which is not `token_invalid`. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `DeviceTokenNotForTopic` or `BadTopic` | The bundle id in `bundle_ids` does not match the app. | Correct the entry. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `InvalidProviderToken` or `TopicDisallowed` | Apple rejected the key, key id, team id or topic. | Check the key, key id, team id and bundle id. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `http_429` | Apple rate-limited the send on all 3 attempts. | Send again later. |
| `K9O_MESSAGING_PROVIDER_UNAVAILABLE` with `http_500`, `http_503` or `send_unknown` | The outcome at Apple is unknown. The extension does not repeat it. | Send again only if a duplicate is acceptable. |
