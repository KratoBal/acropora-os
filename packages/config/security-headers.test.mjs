import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  FRAME_ANCESTORS,
  HSTS,
  nextSecurityHeaders,
  reportOnlyPolicy,
  securityHeaderList,
} from "./security-headers.mjs";

/**
 * MI PIROSÍT: ha egy fejléc kimarad a listából (HSTS, nosniff, Referrer-Policy, frame-ancestors); ha az érvényesített
 * CSP a frame-ancestors-nél TÖBBET hordoz (a teljes szabály csak Report-Only mehet, különben egy működő app törik);
 * ha a Report-Only szabály elveszti a frame-ancestors, az object-src none vagy a base-uri sort; ha a HSTS preload-ot
 * kap (egy évig nem vonható vissza); ha a noindex szabály nem a megadott útvonalra megy.
 */
const byKey = (list) => Object.fromEntries(list.map((h) => [h.key, h.value]));

describe("securityHeaderList", () => {
  const headers = byKey(securityHeaderList());

  it("carries the five headers the baseline asks for", () => {
    assert.equal(headers["Strict-Transport-Security"], HSTS);
    assert.equal(headers["X-Content-Type-Options"], "nosniff");
    assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
    assert.ok(headers["Content-Security-Policy"]);
    assert.ok(headers["Content-Security-Policy-Report-Only"]);
  });

  it("HSTS is a year, includes subdomains and has no preload", () => {
    assert.match(HSTS, /^max-age=31536000; includeSubDomains$/);
    assert.doesNotMatch(HSTS, /preload/);
  });

  it("the enforced policy is the frame-ancestors directive and nothing more", () => {
    assert.equal(headers["Content-Security-Policy"], FRAME_ANCESTORS);
    assert.equal(FRAME_ANCESTORS, "frame-ancestors 'self'");
  });

  it("the full policy is report only and keeps its guards", () => {
    const policy = headers["Content-Security-Policy-Report-Only"];
    for (const directive of [
      "default-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ])
      assert.ok(
        policy.split("; ").includes(directive),
        `report-only policy lacks: ${directive}`,
      );
  });

  it("does not set the headers it leaves out on purpose", () => {
    for (const key of [
      "X-Frame-Options",
      "Permissions-Policy",
      "Cross-Origin-Opener-Policy",
      "Cross-Origin-Resource-Policy",
    ])
      assert.equal(headers[key], undefined, `${key} must not be set here`);
  });
});

describe("reportOnlyPolicy sources", () => {
  it("adds script and style sources after 'self' 'unsafe-inline', and nothing by default", () => {
    const policy = reportOnlyPolicy({
      scriptSrc: ["https://p.example/s.js"],
      styleSrc: ["https://p.example/s.css"],
    });
    assert.match(
      policy,
      /script-src 'self' 'unsafe-inline' https:\/\/p\.example\/s\.js(;|$)/,
    );
    assert.match(
      policy,
      /style-src 'self' 'unsafe-inline' https:\/\/p\.example\/s\.css(;|$)/,
    );
    assert.match(reportOnlyPolicy(), /script-src 'self' 'unsafe-inline'; /);
  });
});

describe("reportOnlyPolicy", () => {
  it("takes the sources of one app without touching the guards", () => {
    const policy = reportOnlyPolicy({
      connectSrc: ["'self'", "https://x.test"],
    });
    assert.match(policy, /connect-src 'self' https:\/\/x\.test/);
    assert.match(policy, /object-src 'none'/);
  });
});

describe("nextSecurityHeaders", () => {
  it("puts the list on every path", () => {
    const rules = nextSecurityHeaders();
    assert.equal(rules[0].source, "/:path*");
    assert.ok(rules[0].headers.length >= 5);
  });

  it("adds X-Robots-Tag only on the paths asked for", () => {
    const rules = nextSecurityHeaders({ noindexSources: ["/ajanlat/:token*"] });
    const noindex = rules.filter((r) =>
      r.headers.some((h) => h.key === "X-Robots-Tag"),
    );
    assert.equal(noindex.length, 1);
    assert.equal(noindex[0].source, "/ajanlat/:token*");
    assert.equal(
      noindex[0].headers.find((h) => h.key === "X-Robots-Tag").value,
      "noindex, nofollow",
    );
    assert.equal(
      rules[0].headers.find((h) => h.key === "X-Robots-Tag"),
      undefined,
    );
  });
});
