import { readFileSync } from "node:fs";
import { join } from "node:path";

import { nextSecurityHeaders } from "@acropora/config/security-headers.mjs";
import type { NextConfig } from "next";

const apiUrl = (() => {
  const configured = process.env.API_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");

  try {
    const rootEnv = readFileSync(
      join(process.cwd(), "..", "..", ".env"),
      "utf8",
    );
    const value = rootEnv
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("API_URL="))
      ?.slice("API_URL=".length)
      .trim();
    if (value) return value.replace(/^(["'])(.*)\1$/, "$2").replace(/\/$/, "");
  } catch {
    // Docker and CI provide API_URL directly.
  }

  throw new Error("API_URL is required when building @acropora/partner.");
})();

const nextConfig: NextConfig = {
  // `next dev` (16.4) writes a managed block into this app's AGENTS.md whenever it detects an AI agent, and puts it back when removed
  // (next/dist/server/lib/start-server.js: syncAgentRulesForDev); it slipped into a PR as a stray file (barracuda 69184). Off: and an
  // AGENTS.md holding only that block is deleted on the next start.
  agentRules: false,
  output: "standalone",
  // B22: no `X-Powered-By: Next.js`; the security headers come from one shared list (packages/config/security-headers.mjs).
  poweredByHeader: false,
  async headers() {
    return nextSecurityHeaders();
  },
  transpilePackages: ["@acropora/types"],
  /*
    Next's default passes on 10 MiB of a body and cuts the rest without a word (measured 2026-12-30), and the API takes a file of exactly that
    size, which with its envelope is over it. A larger file the portal refuses itself (`refuseTooLarge`, src/lib/api.ts).
  */
  experimental: { proxyClientMaxBodySize: 12 * 1024 * 1024 },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/:path*` }];
  },
};

export default nextConfig;
