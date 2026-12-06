/**
 * THE SECURITY HEADERS OF THE OS FRONT APPS (B22, baseline P2; apps/web, apps/partner, apps/jatek). One source, three
 * `next.config.ts` files: the same list on every app, so a header cannot be present on one and forgotten on another.
 * The commerce storefront has its own builder (`biztonsagi-fejlecek.js` in acropora-commerce); this file follows its shape.
 *
 * MEASURED 2026-12-06 on the live hosts (app, staging, ticket): none of HSTS, CSP, X-Content-Type-Options,
 * frame-ancestors or Referrer-Policy was present, and `x-powered-by: Next.js` was.
 *
 * WHAT IS ENFORCED, AND WHAT IS NOT. Enforced: HSTS (one year, includeSubDomains, no preload: preload cannot be taken
 * back within a year), nosniff, Referrer-Policy, and a Content-Security-Policy that carries ONE directive,
 * `frame-ancestors 'self'` (the app cannot be put inside another site's frame). The FULL policy is sent only as
 * `Content-Security-Policy-Report-Only`: Next inlines scripts and styles (`'unsafe-inline'` is needed), and the real
 * sources of images and frames only show in a browser, so enforcing it first would break a working app. The report
 * shows in the browser console; there is no collecting endpoint yet. Enforcing the full policy comes after that
 * collection, as in the commerce storefront.
 *
 * NOT SET ON PURPOSE: `X-Frame-Options` (`frame-ancestors` supersedes it), `Permissions-Policy` (the apps ask for the
 * camera, for the QR scan, and a blanket denial would end that silently), COOP and CORP (nothing here needs them).
 */

/** One year, the value of the commerce storefront. No `preload`. */
export const HSTS = "max-age=31536000; includeSubDomains";

export const REFERRER_POLICY = "strict-origin-when-cross-origin";

/** The only directive that is enforced. */
export const FRAME_ANCESTORS = "frame-ancestors 'self'";

/**
 * The full policy, report only. `img-src` and `frame-src` allow any https origin: the apps show product and customer
 * pictures from several hosts, and the live preview frames the storefront; narrowing them is what the report is for.
 * `scriptSrc` and `styleSrc` ADD sources to the two `'self' 'unsafe-inline'` lists (an app that loads a provider's script
 * names the provider here, so the report does not count it as a violation).
 */
export function reportOnlyPolicy({
  imgSrc = ["'self'", "data:", "blob:", "https:"],
  frameSrc = ["'self'", "blob:", "data:", "https:"],
  connectSrc = ["'self'"],
  scriptSrc = [],
  styleSrc = [],
} = {}) {
  return [
    "default-src 'self'",
    `script-src ${["'self'", "'unsafe-inline'", ...scriptSrc].join(" ")}`,
    `style-src ${["'self'", "'unsafe-inline'", ...styleSrc].join(" ")}`,
    `img-src ${imgSrc.join(" ")}`,
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    `frame-src ${frameSrc.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    FRAME_ANCESTORS,
  ].join("; ");
}

/** The header list every response carries. */
export function securityHeaderList(options) {
  return [
    { key: "Strict-Transport-Security", value: HSTS },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: REFERRER_POLICY },
    { key: "Content-Security-Policy", value: FRAME_ANCESTORS },
    {
      key: "Content-Security-Policy-Report-Only",
      value: reportOnlyPolicy(options),
    },
  ];
}

/**
 * The value of a `next.config` `headers()`: the list on every path, plus `extra` rules (a `{ source, headers }` each).
 * `noindexSources` (path patterns) add `X-Robots-Tag: noindex, nofollow`, for the pages a customer opens from a
 * private link: the `<meta robots>` of the page is not enough for a crawler that reads the headers first.
 */
export function nextSecurityHeaders({
  policy,
  noindexSources = [],
  extra = [],
} = {}) {
  return [
    { source: "/:path*", headers: securityHeaderList(policy) },
    ...noindexSources.map((source) => ({
      source,
      headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
    })),
    ...extra,
  ];
}
