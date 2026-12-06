import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A WEB `next.config.ts` FEJLECEI (B22 + B56, 2026-12-06). MI PIROSIT: ha a konfiguracio nem adja a biztonsagi fejleceket (HSTS,
 * nosniff, Referrer-Policy, frame-ancestors) vagy a Report-Only szabalyt; ha az ervenyesitett CSP a frame-ancestors-nel tobbet
 * hordoz (az egy mukodo apot torne); ha az `X-Powered-By` visszajon; ha az ajanlat-link utvonalarol lemarad az `X-Robots-Tag`, vagy
 * mas utvonalra is rakodik. A konfiguraciot ERTEKELI (nem a szoveget olvassa): ugyanazt kapja, amit a Next a build-kor.
 */
afterEach(() => vi.unstubAllEnvs());

const load = async () => {
  vi.stubEnv("API_URL", "http://api.test");
  vi.resetModules();
  return (await import("../../../next.config")).default;
};

const keysOf = (rule: { headers: { key: string }[] }) =>
  rule.headers.map((h) => h.key);

describe("next.config headers (web)", () => {
  it("drops X-Powered-By", async () => {
    expect((await load()).poweredByHeader).toBe(false);
  });

  it("sends the security headers on every path, the full CSP only as report only", async () => {
    const rules = (await (await load()).headers?.()) ?? [];
    const all = rules.find((r) => r.source === "/:path*");
    expect(all).toBeDefined();
    const byKey = Object.fromEntries(all!.headers.map((h) => [h.key, h.value]));
    expect(byKey["Strict-Transport-Security"]).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(byKey["X-Content-Type-Options"]).toBe("nosniff");
    expect(byKey["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(byKey["Content-Security-Policy"]).toBe("frame-ancestors 'self'");
    expect(byKey["Content-Security-Policy-Report-Only"]).toContain(
      "default-src 'self'",
    );
    expect(keysOf(all!)).not.toContain("X-Robots-Tag");
  });

  it("marks only the quote link path noindex", async () => {
    const rules = (await (await load()).headers?.()) ?? [];
    const noindex = rules.filter((r) => keysOf(r).includes("X-Robots-Tag"));
    expect(noindex.map((r) => r.source)).toEqual(["/ajanlat/:token*"]);
    expect(noindex[0]!.headers[0]!.value).toBe("noindex, nofollow");
  });
});
