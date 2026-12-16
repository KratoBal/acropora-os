import { szamlazzAgentStubMode } from "../integrations/szamlazz/szamlazz-agent-stub.client.js";

/**
 * THE SWITCH IN FRONT OF A REAL BILLING DOCUMENT (Számlázás v0.1), the same
 * shape as the maintenance invoice's (maintenance-invoice-issue.config.ts):
 * only "true" (any case, surrounding space ignored) turns it on; missing,
 * "false", "1" or anything else leaves it off, and the issue request is
 * refused BEFORE any Számlázz.hu call. Off by default everywhere; turning it on
 * is acrobot's step at release, on Balázs's yes.
 */
export function billingIssueEnabled(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return environment.BILLING_ISSUE_ENABLED?.trim().toLowerCase() === "true";
}

/**
 * A KIÁLLÍTÁS MÓDJA: valódi (`BILLING_ISSUE_ENABLED=true`), álszámlázó
 * (`SZAMLAZZ_AGENT_MODE=stub`, a teszt-szerverhez), vagy ki. A kettő együtt
 * ellentmondás: ilyenkor `conflict`, és a kiállítás nem indul, mert nem
 * tudható, melyiket szánták.
 */
export function billingIssueMode(
  environment: NodeJS.ProcessEnv = process.env,
): "live" | "stub" | "off" | "conflict" {
  const live = billingIssueEnabled(environment);
  const stub = szamlazzAgentStubMode(environment);
  if (live && stub) return "conflict";
  return live ? "live" : stub ? "stub" : "off";
}

/**
 * A VÉGSZÁMLA KIÁLLÍTÁSA SZÜNETEL A VALÓDI SZÁMLÁZZ.HU-N (éles hiba, Balázs 2026-12-16 08:52 UTC; acrobot 75025). Az első éles
 * végszámlán (E-CRPR-2026-37) a Számlázz.hu NEM vonta le az előleget: a `vegszamla` + `elolegSzamlaszam` csak azonosítja az
 * előleget, a levonást nem teszi a bizonylatra, pedig a végszámla útja erre épült. Valódi módban (`live`) a végszámla csak a
 * `BILLING_FINAL_INVOICE_ISSUE_ENABLED=true` kapcsolóval megy ki (a többi érték, és a hiánya: szünetel); a kapcsoló a levonás
 * javítása és a Számlázz.hu tesztfiókján mért bizonyítéka után, Balázs igenjére kapcsolható be. A vázlat menthető; az álszámlázó
 * (teszt-szerver) és a többi bizonylat változatlan. `null`: mehet.
 */
export const FINAL_INVOICE_ISSUE_PAUSED =
  "A végszámla kiállítása átmenetileg szünetel: a Számlázz.hu az előleget nem vonta le a végszámláról, és amíg a javítás nem bizonyított, az OS nem állít ki végszámlát. Ne állíts ki helyette sima számlát (a vevő az előleget kétszer fizetné): a vázlatot mentsd el, és várj.";

export function finalInvoiceIssuePaused(
  documentType: string,
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  if (documentType !== "FINAL_INVOICE") return null;
  if (billingIssueMode(environment) !== "live") return null;
  return environment.BILLING_FINAL_INVOICE_ISSUE_ENABLED?.trim().toLowerCase() ===
    "true"
    ? null
    : FINAL_INVOICE_ISSUE_PAUSED;
}
