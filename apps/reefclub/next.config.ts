import { readFileSync } from "node:fs";
import { join } from "node:path";

import { nextSecurityHeaders } from "@acropora/config/security-headers.mjs";
import type { NextConfig } from "next";

import { resolveReefClubApiUrl } from "./src/lib/api-url";

/**
 * THE REEFCLUB API ADDRESS, BAKED IN AT BUILD TIME (Next stores rewrites in the
 * routes manifest), the way apps/partner does with API_URL. It must be the
 * ReefClub container (`REEFCLUB_PROCESS=true`, docs/REEFCLUB-DEPLOYMENT.md),
 * never the internal API: the browser only ever calls `/rc/v1/*` on THIS host,
 * and this app forwards exactly that prefix.
 *
 * WHY A REWRITE AND NOT A SECOND HOST: the ReefClub cookies carry the `__Host-`
 * prefix in production, so the CSRF double submit works only when the page and
 * the `/rc/v1` answers come from the same host
 * (apps/api/src/reefclub/reefclub-cookies.ts, barracuda #1717 point C).
 */
const apiUrl = resolveReefClubApiUrl(process.env, () => {
  try {
    return readFileSync(join(process.cwd(), "..", "..", ".env"), "utf8");
  } catch {
    // Docker and CI provide REEFCLUB_API_URL directly.
    return null;
  }
});

/**
 * B22: THE SECURITY HEADERS, from the one shared list (packages/config/security-headers.mjs; the web, partner and jatek apps
 * use it too). The only outside hosts this app loads from are the two sign-in providers, named here so the Report-Only policy
 * does not count them (`lib/external-scripts.ts`, `components/auth/external-sign-in.tsx`; the sources are the providers'
 * documented ones, not re-read today: a missing one only shows in the browser console, nothing is enforced):
 *
 *   Google Identity Services   script https://accounts.google.com/gsi/client, frame and connect https://accounts.google.com/gsi/,
 *                              style https://accounts.google.com/gsi/style
 *   Sign in with Apple (JS)    script https://appleid.cdn-apple.com, connect and frame https://appleid.apple.com
 *
 * `frame-ancestors 'self'` is the enforced part: nothing frames this app from another site.
 */
const providerSources = {
  scriptSrc: [
    "https://accounts.google.com/gsi/client",
    "https://appleid.cdn-apple.com",
  ],
  styleSrc: ["https://accounts.google.com/gsi/style"],
  connectSrc: [
    "'self'",
    "https://accounts.google.com/gsi/",
    "https://appleid.apple.com",
  ],
  frameSrc: [
    "'self'",
    "https://accounts.google.com/gsi/",
    "https://appleid.apple.com",
  ],
};

const nextConfig: NextConfig = {
  // `next dev` (16.4) writes a managed block into this app's AGENTS.md whenever it detects an AI agent, and puts it back when removed
  // (next/dist/server/lib/start-server.js: syncAgentRulesForDev); it slipped into a PR as a stray file (barracuda 69184). Off: and an
  // AGENTS.md holding only that block is deleted on the next start.
  agentRules: false,
  output: "standalone",
  poweredByHeader: false,
  async headers() {
    return nextSecurityHeaders({ policy: providerSources });
  },
  transpilePackages: ["@acropora/types", "@acropora/aquarium-calc"],
  async rewrites() {
    return [{ source: "/rc/v1/:path*", destination: `${apiUrl}/rc/v1/:path*` }];
  },
};

export default nextConfig;
