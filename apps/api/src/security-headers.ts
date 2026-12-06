import type { INestApplication } from "@nestjs/common";
import helmet from "helmet";

/**
 * THE SECURITY HEADERS OF THE API (B22, baseline P2). Measured 2026-12-06 on the live API: none of HSTS, CSP,
 * X-Content-Type-Options, frame protection or Referrer-Policy, and `x-powered-by: Express`.
 *
 * The API answers JSON, files and redirects, never a page, so the policy is the strictest one: `default-src 'none'` and
 * `frame-ancestors 'none'`. Nothing in this API is meant to be framed (the web shows PDFs from a blob address it builds
 * itself, not from an API address in a frame), and the two routes that already send a CSP of their own (the public
 * article image and the webshop invoice download) keep it: a route-level header is written after this one.
 *
 * `crossOriginResourcePolicy` is `cross-origin`, NOT helmet's `same-origin`: the public article images are loaded by
 * the shop from another origin, and the default would silently stop that.
 *
 * Express hides `x-powered-by` through `app.disable`, and helmet removes it too; both stay, so one cannot undo the other.
 */
export function applySecurityHeaders(app: INestApplication): void {
  const express = app.getHttpAdapter().getInstance() as {
    disable: (setting: string) => void;
  };
  express.disable("x-powered-by");
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
      crossOriginResourcePolicy: { policy: "cross-origin" },
      frameguard: { action: "deny" },
      referrerPolicy: { policy: "strict-origin-when-cross-origin" },
      strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
    }),
  );
}
