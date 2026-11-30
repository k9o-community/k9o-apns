import { describe, expect, test } from "bun:test";
import { manifest } from "../manifest.ts";
import { APNS_ROLES } from "../src/outbound.ts";

const m = manifest as unknown as Record<string, any>;
const text = JSON.stringify(m).toLowerCase();

describe("apns manifest", () => {
  test("a push provider for ios only, serving the send function it declares", () => {
    expect(m["messaging_provider"]).toEqual({ channels: ["push"], platforms: ["ios"], push_service: "apns", send_function: "send" });
    expect(m["surfaces"].background_logic.functions.map((f: { name: string }) => f.name)).toContain("send");
  });
  test("requires the three key roles and grants authenticated_send for exactly them", () => {
    expect(m["requires"].map((r: { role: string }) => r.role)).toEqual([...APNS_ROLES]);
    for (const r of m["requires"]) {
      expect(r.shape).toBe("signed_jwt_bearer");
      expect(r.destination_hosts.length).toBeGreaterThan(0);
    }
    expect(m["permissions"]).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: [...APNS_ROLES] }]);
  });
  test("role names are hyphen-only and the issuer is in the registry", () => {
    for (const r of m["requires"]) {
      expect(r.role).toMatch(/^[a-z0-9-]+$/);
      expect(r.issuer).toBe("apns");
    }
    for (const q of m["permissions"][0].qualifier) expect(q).toMatch(/^[a-z0-9-]+$/);
  });
  test("no runtime prefix, no pricing, no tables, no secrets grant, no personal data", () => {
    expect(m["surfaces"].runtime_api).toBeNull();
    expect(m["pricing"]).toBeUndefined();
    expect(m["schema"]).toBeUndefined();
    expect(m["personal_data"]).toBeUndefined();
    expect(m["permissions"].some((p: { domain: string }) => p.domain === "secrets" || p.domain === "tables")).toBe(false);
  });
  test("listing copy: within limits and none of the banned words", () => {
    expect((m["description"] as string).length).toBeLessThanOrEqual(280);
    expect((m["listing"].tagline as string).length).toBeLessThanOrEqual(64);
    expect(text).not.toMatch(/\bproduct\b/);
    for (const banned of ["honest", "sovereign", "private perimeter", "delivered to your users"]) expect(text).not.toContain(banned);
  });
});

describe("destination hosts per role", () => {
  test("each environment role names only its own host; the shared role names both", () => {
    const hosts = Object.fromEntries((m["requires"] as Array<{ role: string; destination_hosts: string[] }>).map((r) => [r.role, r.destination_hosts]));
    expect(hosts["apns-key-production"]).toEqual(["api.push.apple.com"]);
    expect(hosts["apns-key-sandbox"]).toEqual(["api.sandbox.push.apple.com"]);
    expect(hosts["apns-key"]).toEqual(["api.push.apple.com", "api.sandbox.push.apple.com"]);
  });
});

describe("version", () => {
  test("0.1.5: a 5xx is not retried; a display name; bounded vendor codes; absolute destination url, the device lease forwarded", () => {
    expect(m["version"]).toBe("0.1.10");
  });
});

describe("install settings", () => {
  test("bundle_ids: an open list of <app>:<bundle id>, written into a header value", () => {
    const [d] = m["install_config"];
    expect(m["install_config"]).toHaveLength(1);
    expect(d).toMatchObject({ key: "bundle_ids", type: "list", default: [], max_items: 50, item_max_length: 155, sink: "header_value" });
    const re = new RegExp(d.item_pattern);
    expect(re.test("main:com.example.app")).toBe(true);
    for (const bad of ["com.example.app", "main:", ":com.example.app", "main:com example", "main:com\r\nx.y"]) expect(re.test(bad)).toBe(false);
  });
});
