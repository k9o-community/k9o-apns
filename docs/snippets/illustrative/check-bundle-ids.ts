// Shows which bundle_ids lists the extension accepts: every entry is <app>:<bundle id>, and an app id may appear once.
import { parseBundleIds } from "../../../src/send-wiring.ts";

console.log(parseBundleIds(["main:com.example.app", "beta:com.example.app.beta"]));
// { main: "com.example.app", beta: "com.example.app.beta" }

console.log(parseBundleIds(["main:com.example.app", "main:com.example.other"]));
// undefined: the app id "main" is repeated, so every send is refused with settings_unavailable

console.log(parseBundleIds(["com.example.app"]));
// undefined: the entry has no <app>: prefix

export {};
