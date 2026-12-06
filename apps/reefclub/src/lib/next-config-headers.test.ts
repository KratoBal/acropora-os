import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A REEFCLUB `next.config.ts` FEJLECEI (B22, 2026-12-06). MI PIROSIT: ha a konfiguracio nem adja a biztonsagi fejleceket
 * (HSTS, nosniff, Referrer-Policy, frame-ancestors); ha az ervenyesitett CSP a frame-ancestors-nel tobbet hordoz; ha az
 * `X-Powered-By` visszajon; ha a Report-Only szabaly elveszti a ket bejelentkezesi szolgaltato forrasat (akkor a Google- es
 * az Apple-gomb szkriptje minden oldalbetoltesnel jelentett szabalysertes lenne). A konfiguraciot ERTEKELI.
 */
afterEach(() => vi.unstubAllEnvs());

const load = async () => {
  vi.stubEnv("REEFCLUB_API_URL", "http://reefclub-api.test");
  vi.resetModules();
  return (await import("../../next.config")).default;
};

describe("next.config headers (reefclub)", () => {
  it("drops X-Powered-By", async () => {
    expect((await load()).poweredByHeader).toBe(false);
  });

  it("sends the security headers on every path, the full CSP only as report only", async () => {
    const rules = (await (await load()).headers?.()) ?? [];
    expect(rules.map((r) => r.source)).toEqual(["/:path*"]);
    const byKey = Object.fromEntries(
      rules[0]!.headers.map((h) => [h.key, h.value]),
    );
    expect(byKey["Strict-Transport-Security"]).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(byKey["X-Content-Type-Options"]).toBe("nosniff");
    expect(byKey["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(byKey["Content-Security-Policy"]).toBe("frame-ancestors 'self'");
    expect(byKey["Content-Security-Policy-Report-Only"]).toContain(
      "default-src 'self'",
    );
  });

  it("the report-only policy names the two sign-in providers the app loads from", async () => {
    const rules = (await (await load()).headers?.()) ?? [];
    const policy = rules[0]!.headers.find(
      (h) => h.key === "Content-Security-Policy-Report-Only",
    )!.value;
    const directive = (name: string) =>
      policy.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";
    expect(directive("script-src")).toContain(
      "https://accounts.google.com/gsi/client",
    );
    expect(directive("script-src")).toContain("https://appleid.cdn-apple.com");
    expect(directive("connect-src")).toContain("https://appleid.apple.com");
    expect(directive("frame-src")).toContain(
      "https://accounts.google.com/gsi/",
    );
    expect(directive("style-src")).toContain(
      "https://accounts.google.com/gsi/style",
    );
  });
});
