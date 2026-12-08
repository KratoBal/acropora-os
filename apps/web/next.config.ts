import { readFileSync } from "node:fs";
import { join } from "node:path";

import { nextSecurityHeaders } from "@acropora/config/security-headers.mjs";
import type { NextConfig } from "next";

import { API_PREFIX } from "./src/lib/api/api-prefix";
import { resolveApiUrl } from "./src/lib/api/resolve-api-url";
import { PROXY_BODY_LIMIT_BYTES } from "./src/lib/proxy-body-limit";
import { proxyTimeoutMs } from "./src/lib/proxy-timeout";

/**
 * `next build` runs with this package as its working directory, so the
 * repository root is two levels up. The read is best-effort on purpose: no
 * `.env` is the normal state in Docker and in CI, where the variable itself is
 * set, and a missing file must not be the thing that fails the build.
 */
const readRootEnvFile = () => {
  try {
    return readFileSync(join(process.cwd(), "..", "..", ".env"), "utf8");
  } catch {
    return undefined;
  }
};

const apiUrl = resolveApiUrl({ env: process.env, readRootEnvFile });

const nextConfig: NextConfig = {
  // `next dev` (16.4) writes a managed block into this app's AGENTS.md whenever it detects an AI agent, and puts it back when removed
  // (next/dist/server/lib/start-server.js: syncAgentRulesForDev); it slipped into a PR as a stray file (barracuda 69184). Off: and an
  // AGENTS.md holding only that block is deleted on the next start.
  agentRules: false,
  output: "standalone",
  // B22: no `X-Powered-By: Next.js`; the security headers come from one shared list (packages/config/security-headers.mjs).
  poweredByHeader: false,
  // Same build-time API destination as the rewrite, for the unbuffered assistant route.
  env: { ACROPORA_API_PROXY_URL: apiUrl },

  /**
   * The rewrite proxy's own timeout, raised above the limits inside the chain.
   *
   * Left at Next's default of 30 000 ms it is the shortest limit in front of
   * every `/api/*` call, and the one that fires first - with a bare 500 that
   * says nothing about what happened. See src/lib/proxy-timeout.ts for the
   * ladder and for why this is a BUILD-time value.
   */
  experimental: {
    proxyTimeout: proxyTimeoutMs(),
    // Next's default of 10 MiB cuts a larger upload short and the API waits for the rest: see src/lib/proxy-body-limit.ts.
    proxyClientMaxBodySize: PROXY_BODY_LIMIT_BYTES,
  },
  transpilePackages: ["@acropora/ui", "@acropora/types"],

  /**
   * B22 + B56. The quote page a customer opens from the mailed link (`/ajanlat/<token>`) also carries
   * `X-Robots-Tag: noindex, nofollow`: its `<meta robots>` is not enough for a crawler that reads the headers first.
   * The API answers of the same links (`/api/public/quotes/<token>`) set the header themselves.
   */
  async headers() {
    return nextSecurityHeaders({ noindexSources: ["/ajanlat/:token*"] });
  },

  async rewrites() {
    return [
      {
        // A BONGESZO ELOTAGJA EGY HELYEN. Ez a szabaly az, ami a szonak
        // jelentest ad: enelkul a kliensek /api elotagja semmire nem mutatna.
        // Ezert ugyanabbol a konstansbol epul, mint a hivo oldal -- egy
        // atnevezes igy nem tud felig sikerulni.
        source: `${API_PREFIX}/:path*`,
        destination: `${apiUrl}/:path*`,
      },
    ];
  },
};

export default nextConfig;
