import { nextSecurityHeaders } from "@acropora/config/security-headers.mjs";
import type { NextConfig } from "next";

/**
 * A NYEREMENYJATEK NYILVANOS OLDALA (apps/jatek). Kulon, kicsi app, sajat Coolify-alkalmazas, a bolttol es az OS
 * webjetol fuggetlenul. Az api cimet (`JATEK_API_URL`) FUTASIDOBEN olvassa, a szerver hivja: a bongeszo csak a
 * sajat `/api/*` utvonalait latja, az api cime nem kerul a lapra, es nem kell CORS. Epiteskor nem kell api-cim.
 */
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
};

export default nextConfig;
