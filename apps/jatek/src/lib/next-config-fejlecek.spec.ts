import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

/*
  A `next.config.ts` FEJLECEI (B22, 2026-12-06). MI PIROSIT: ha a konfiguracio nem adja a biztonsagi fejleceket (HSTS, nosniff,
  Referrer-Policy, frame-ancestors) vagy a Report-Only szabalyt; ha az ervenyesitett CSP a frame-ancestors-nel tobbet hordoz
  (az egy mukodo apot torne); ha az `X-Powered-By` visszajon. A konfiguraciot ERTEKELI, nem a szoveget olvassa. A `pnpm test` a
  csomag mappajabol fut; a Node (22.18-tol) a `.ts` konfigot maga olvassa, a tipusokat levagva.
*/
type Rule = { source: string; headers: { key: string; value: string }[] };

const load = async () => {
  process.env.API_URL ??= "http://api.test";
  const modul = (await import(
    pathToFileURL(join(process.cwd(), "next.config.ts")).href
  )) as {
    default: { poweredByHeader?: boolean; headers?: () => Promise<Rule[]> };
  };
  return modul.default;
};

describe("next.config headers", () => {
  it("drops X-Powered-By", async () => {
    assert.equal((await load()).poweredByHeader, false);
  });

  it("sends the security headers on every path, the full CSP only as report only", async () => {
    const rules = (await (await load()).headers?.()) ?? [];
    const all = rules.find((r) => r.source === "/:path*");
    assert.ok(all, "no rule for every path");
    const byKey = Object.fromEntries(all.headers.map((h) => [h.key, h.value]));
    assert.equal(
      byKey["Strict-Transport-Security"],
      "max-age=31536000; includeSubDomains",
    );
    assert.equal(byKey["X-Content-Type-Options"], "nosniff");
    assert.equal(byKey["Referrer-Policy"], "strict-origin-when-cross-origin");
    assert.equal(byKey["Content-Security-Policy"], "frame-ancestors 'self'");
    assert.match(
      byKey["Content-Security-Policy-Report-Only"] ?? "",
      /default-src 'self'/,
    );
  });
});
