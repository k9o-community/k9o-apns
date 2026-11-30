/** apns: package entry point (exports only). The function the platform runs is `src/background.ts`. */
export { handleSend, apnsId, buildBody, MAX_ATTEMPTS, MAX_PAYLOAD_BYTES, type SendDeps } from "./send.ts";
export { APNS_URL, APNS_ROLE, APNS_ROLES, credentialsSender, refusingSender, type AuthenticatedSender } from "./outbound.ts";
export { parseFrame, type PushFrame, type SendResult, type SettingsReader, type Reporter } from "./frame.ts";
