import { paymentStateOf } from "@acropora/types";

/**
 * A KIFIZETETT DÍJBEKÉRŐ AUTOMATIKUS ELŐLEGSZÁMLÁJA (kártya ac1ac9b8, Balázs döntése 2026-12-16 12:13 UTC; terv:
 * agents/nautilus/atadas/auto-eloleg/terv.md). A díjbekérő kifizetettségét az OS-ben egyetlen közös pont mondja meg: a Számlázz.hu
 * feedje (a banki párosítás a díjbekérőt nem jelöli, a kézi rögzítés és a SimplePay a Számlázz.hu-n át látszik), ezért a kiváltó egy
 * pásztázó. Ez a fájl a tiszta döntés: a kapcsoló, az ablak és az, hogy egy díjbekérő jelölt-e.
 */

/** off: semmi; observe: csak naplózza, mit állítana ki; on: kiállít. Az alapértelmezés off: az élesítés Balázs szava. */
export type AutoAdvanceMode = "off" | "observe" | "on";

export function autoAdvanceMode(
  env: NodeJS.ProcessEnv = process.env,
): AutoAdvanceMode {
  const value = env.BILLING_AUTO_ADVANCE?.trim().toLowerCase();
  return value === "on" || value === "observe" ? value : "off";
}

/** Csak az ennyi napon belül kifizetett díjbekérő: a régi, kézzel elintézett díjbekérőkből ne legyen utólag tömeges kiállítás. */
export const AUTO_ADVANCE_LOOKBACK_DAYS = 30;

/** Az automatikus számlázás szereplője (a migráció seedeli, jelszó nélkül). */
export const AUTO_ADVANCE_ACTOR_ID = "system-auto-billing";

/** Egy díjbekérő, ahogy a pásztázó látja: az OS sora és a Számlázz.hu feedjének fizetési adata. */
export interface AutoAdvanceCandidate {
  proformaId: string;
  invoiceNumber: string;
  currency: string;
  grossAmount: string;
  /** a feed sora a díjbekérő számán, ha van */
  feed: {
    paymentsKnown: boolean;
    paidAmount: string;
    grossAmount: string;
    currency: string;
    cancelled: boolean;
    /** a legutolsó kifizetés napja (ÉÉÉÉ-HH-NN) */
    lastPaymentDate: string | null;
  } | null;
}

export type AutoAdvanceDecision =
  | { kind: "issue"; paidOn: string }
  | {
      kind: "skip";
      reason:
        | "NO_FEED"
        | "NOT_PAID"
        | "CANCELLED"
        | "OTHER_CURRENCY"
        | "AMOUNT_DIFFERS"
        | "TOO_OLD";
    };

/**
 * Kiállítható-e az előleg: a feed szerint a díjbekérő a bruttójáig kifizetve (a fizetési állapot közös szabálya, tűréssel), nem
 * sztornózott, ugyanabban a pénznemben, ugyanarra a bruttóra, és a fizetés az ablakon belül van. A teljesítés a fizetés napja.
 */
export function autoAdvanceDecision(
  candidate: AutoAdvanceCandidate,
  today: string,
): AutoAdvanceDecision {
  const feed = candidate.feed;
  if (!feed) return { kind: "skip", reason: "NO_FEED" };
  if (feed.cancelled) return { kind: "skip", reason: "CANCELLED" };
  if (feed.currency.toUpperCase() !== candidate.currency.toUpperCase())
    return { kind: "skip", reason: "OTHER_CURRENCY" };
  if (Number(feed.grossAmount) !== Number(candidate.grossAmount))
    return { kind: "skip", reason: "AMOUNT_DIFFERS" };
  if (
    paymentStateOf({
      paymentsKnown: feed.paymentsKnown,
      paidAmount: feed.paidAmount,
      grossAmount: feed.grossAmount,
      currency: feed.currency,
    }) !== "PAID" ||
    !feed.lastPaymentDate
  )
    return { kind: "skip", reason: "NOT_PAID" };
  const oldest = new Date(`${today}T00:00:00Z`);
  oldest.setUTCDate(oldest.getUTCDate() - AUTO_ADVANCE_LOOKBACK_DAYS);
  if (feed.lastPaymentDate < oldest.toISOString().slice(0, 10))
    return { kind: "skip", reason: "TOO_OLD" };
  return { kind: "issue", paidOn: feed.lastPaymentDate };
}

/*
  A NAPLÓ, AMIBŐL AZ OBSERVE ELLENŐRIZHETŐ (acrobot 75343, élesen 2026-12-16: az observe bekapcsolása után a naplóban semmi nem
  látszott, és nem lehetett eldönteni, hogy a kör le sem futott, vagy a díjbekérő kimaradt). Ezért: az indulás egy sora (a kapcsoló
  értékével, a fel nem ismert értéket is kimondva), díjbekérőnként egy sor (a kihagyotté az okával), és körönként egy összesítő.
  Ügyféladat nincs bennük: az OS-azonosító, a kimenet és az ok.
*/

/** Az ütemező indulásának sora; `null`, ha a kapcsoló üres (ki, és nincs mit mondani). */
export function autoAdvanceStartText(
  env: NodeJS.ProcessEnv,
  startDelayMs: number,
  tickMs: number,
): string | null {
  const raw = env.BILLING_AUTO_ADVANCE?.trim() ?? "";
  const mode = autoAdvanceMode(env);
  if (mode === "off")
    return raw
      ? `auto-advance off: BILLING_AUTO_ADVANCE="${raw.slice(0, 20)}" is not off, observe or on`
      : null;
  return `auto-advance scheduler started, mode=${mode}, first round in ${Math.round(startDelayMs / 60_000)} min, then every ${Math.round(tickMs / 60_000)} min`;
}

/** Egy díjbekérő sora egy körben. */
export function autoAdvanceLineText(
  mode: "observe" | "on",
  line: { proformaId: string; outcome: string } & Record<string, unknown>,
): string {
  const detail =
    typeof line.reason === "string"
      ? ` ${line.reason}`
      : typeof line.paidOn === "string"
        ? ` paidOn=${line.paidOn}`
        : "";
  const error = typeof line.error === "string" ? `: ${line.error}` : "";
  const mail =
    typeof line.mailError === "string" ? ` (mail: ${line.mailError})` : "";
  return `auto-advance ${mode} ${line.proformaId} ${line.outcome}${detail}${error}${mail}`;
}

/** A kör összesítője: a jelöltek száma, a kimenetek és a kihagyások okai darabszámmal. */
export function autoAdvanceRoundText(
  mode: "observe" | "on",
  lines: readonly ({ outcome: string } & Record<string, unknown>)[],
): string {
  const count = (pick: (line: (typeof lines)[number]) => string | null) => {
    const counts = new Map<string, number>();
    for (const line of lines) {
      const key = pick(line);
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, n]) => `${key} ${n}`)
      .join(", ");
  };
  const outcomes = count((line) =>
    line.outcome === "SKIPPED" ? null : line.outcome,
  );
  const skipped = count((line) =>
    line.outcome === "SKIPPED" && typeof line.reason === "string"
      ? line.reason
      : null,
  );
  return `auto-advance ${mode} round: ${lines.length} candidates${outcomes ? `; ${outcomes}` : ""}${skipped ? `; skipped: ${skipped}` : ""}`;
}
