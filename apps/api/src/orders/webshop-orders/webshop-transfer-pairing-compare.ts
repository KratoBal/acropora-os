import type { TransferPairingOutcome } from "./webshop-transfer-pairing.service.js";

/**
 * THE OBSERVE LOG AGAINST THE MANUAL RECORDINGS (card d31a66a3, S5; acrobot 64122). The live bank pairing runs in `observe` first: it logs what
 * it would pair (`WEBSHOP-PAROSITAS mode=observe {...}`, `outcomeLine`) and writes nothing, and the people keep recording the receipts by hand.
 * Before `write` is switched on, the two are put side by side, so the decision rests on a measurement and not on a reading of the log.
 *
 * PURE: no database, no network. The CLI (`webshop-transfer-pairing-compare.cli.ts`) reads the log and the manual rows and prints this.
 *
 * One target is one order's whole-or-advance receipt (`proforma`) or its balance after an advance (`balance`); the key is the pair. The
 * categories:
 *   EGYEZIK        the pairing found a credit with the same amount, on the day the person recorded;
 *   MAS_NAP        same amount, another day (the person may have typed the statement day or the entry day: worth a look, not a fault);
 *   ELTERO_OSSZEG  the pairing and the person recorded different amounts for the same target;
 *   CSAK_A_GEP     the pairing would record a receipt nobody recorded by hand (not yet done, or a wrong pairing: the write would make it);
 *   CSAK_KEZI      a person recorded it, and the pairing did not pair it (it left it for review, with its reason, or never saw it).
 * Only the MANUAL rows count: a BANK_PAIRING row is the write mode's own, never the person's.
 */
export type CompareCategory =
  "EGYEZIK" | "MAS_NAP" | "ELTERO_OSSZEG" | "CSAK_A_GEP" | "CSAK_KEZI";

export interface ManualReceipt {
  target: "proforma" | "balance";
  orderId: string;
  /** `YYYY-MM-DD` */
  receivedOn: string;
  /** Decimal string, as stored. */
  amount: string;
  currency: string;
}

export interface CompareRow {
  category: CompareCategory;
  target: "proforma" | "balance";
  orderId: string;
  /** The proforma number the pairing looked for; null when the pairing never saw the target. */
  number: string | null;
  /** The paired credit's amount and day; null when the pairing did not pair. */
  machineAmount: string | null;
  machineDay: string | null;
  manualAmount: string | null;
  manualDay: string | null;
  currency: string;
  /** The pairing's reason when it left the target for review. */
  reviewReason: string | null;
}

export interface CompareResult {
  rows: CompareRow[];
  counts: Record<CompareCategory, number>;
  /** Log lines with the prefix that could not be read as an outcome (a cut line, another version): counted, never guessed. */
  unreadLines: number;
  /** Outcome lines read (after removing the repeats of a restarted process). */
  outcomeLines: number;
}

const PREFIX = /WEBSHOP-PAROSITAS mode=(observe|write) (\{.*\})\s*$/;

/** Cents of a decimal string, so `9500`, `9500.0` and `9500.0000` are the same amount. */
const cents = (amount: string): number => Math.round(Number(amount) * 100);

/**
 * THE OUTCOMES OF A LOG: every `WEBSHOP-PAROSITAS mode=observe {...}` line, whatever the log framework put in front of it (a timestamp, the
 * Nest context). A line from a write-mode run is not an observation and is skipped; the round summary (`kor:`) has no JSON and is not an
 * outcome. A restarted process logs the same outcome again: the same JSON is read once.
 */
export function readObserveLog(text: string): {
  outcomes: TransferPairingOutcome[];
  unreadLines: number;
} {
  const seen = new Set<string>();
  const outcomes: TransferPairingOutcome[] = [];
  let unreadLines = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes("WEBSHOP-PAROSITAS")) continue;
    if (/WEBSHOP-PAROSITAS mode=\w+ kor:/.test(line)) continue;
    const match = PREFIX.exec(line);
    if (!match) {
      unreadLines++;
      continue;
    }
    if (match[1] !== "observe") continue;
    if (seen.has(match[2]!)) continue;
    seen.add(match[2]!);
    try {
      const outcome = JSON.parse(match[2]!) as TransferPairingOutcome;
      if (
        (outcome.target !== "proforma" && outcome.target !== "balance") ||
        typeof outcome.orderId !== "string" ||
        (outcome.decision !== "paired" && outcome.decision !== "review") ||
        !Array.isArray(outcome.transactions)
      ) {
        unreadLines++;
        continue;
      }
      outcomes.push(outcome);
    } catch {
      unreadLines++;
    }
  }
  return { outcomes, unreadLines };
}

/**
 * THE COMPARISON. One row per target that either side names. For a target the log names more than once (a review in one round, a pairing in a
 * later one, once a statement came in), the PAIRING wins: that is what the write mode would have done by the end of the window.
 */
export function compareObserveWithManual(
  outcomes: readonly TransferPairingOutcome[],
  manual: readonly ManualReceipt[],
): Omit<CompareResult, "unreadLines" | "outcomeLines"> {
  const key = (target: string, orderId: string) => `${target}:${orderId}`;
  const machine = new Map<string, TransferPairingOutcome>();
  for (const outcome of outcomes) {
    const k = key(outcome.target, outcome.orderId);
    const before = machine.get(k);
    if (
      !before ||
      (before.decision !== "paired" && outcome.decision === "paired")
    )
      machine.set(k, outcome);
  }
  const byHand = new Map(
    manual.map((row) => [key(row.target, row.orderId), row]),
  );
  const rows: CompareRow[] = [];
  for (const k of [...new Set([...machine.keys(), ...byHand.keys()])].sort()) {
    const outcome = machine.get(k);
    const person = byHand.get(k);
    const paired =
      outcome?.decision === "paired" ? (outcome.transactions[0] ?? null) : null;
    const target = (outcome?.target ?? person!.target) as CompareRow["target"];
    const orderId = outcome?.orderId ?? person!.orderId;
    let category: CompareCategory;
    if (paired && person)
      category =
        cents(paired.amount) !== cents(person.amount)
          ? "ELTERO_OSSZEG"
          : paired.bookingDate === person.receivedOn
            ? "EGYEZIK"
            : "MAS_NAP";
    else if (paired) category = "CSAK_A_GEP";
    else if (person) category = "CSAK_KEZI";
    else continue; // a review the person did not record either: nothing happened on either side
    rows.push({
      category,
      target,
      orderId,
      number: outcome?.number ?? null,
      machineAmount: paired?.amount ?? null,
      machineDay: paired?.bookingDate ?? null,
      manualAmount: person?.amount ?? null,
      manualDay: person?.receivedOn ?? null,
      currency: outcome?.currency ?? person!.currency,
      reviewReason:
        outcome?.decision === "review" ? (outcome.reason ?? null) : null,
    });
  }
  const counts: Record<CompareCategory, number> = {
    EGYEZIK: 0,
    MAS_NAP: 0,
    ELTERO_OSSZEG: 0,
    CSAK_A_GEP: 0,
    CSAK_KEZI: 0,
  };
  for (const row of rows) counts[row.category]++;
  return { rows, counts };
}

/**
 * ONE PRINTED LINE PER ROW: ids, numbers, amounts and days only. The review reason is the pairing's own sentence (amounts and numbers, never
 * the narrative, which carries the customer's name: see `outcomeLine`).
 */
export function compareLine(row: CompareRow): string {
  const field = (name: string, value: string | null) =>
    value === null ? "" : ` ${name}=${value}`;
  return (
    `PAROSITAS-OSSZEVETES ${row.category} cel=${row.target} rendeles=${row.orderId}` +
    field("szam", row.number) +
    field("gep", row.machineAmount) +
    field("gep_nap", row.machineDay) +
    field("kezi", row.manualAmount) +
    field("kezi_nap", row.manualDay) +
    ` ${row.currency}` +
    (row.reviewReason ? ` atnezes="${row.reviewReason}"` : "")
  );
}

export function summaryLine(result: CompareResult): string {
  const c = result.counts;
  return (
    `PAROSITAS-OSSZEVETES-OSSZESITO naplo_kimenetek=${result.outcomeLines} olvashatatlan_sor=${result.unreadLines} ` +
    `egyezik=${c.EGYEZIK} mas_nap=${c.MAS_NAP} eltero_osszeg=${c.ELTERO_OSSZEG} csak_a_gep=${c.CSAK_A_GEP} csak_kezi=${c.CSAK_KEZI}`
  );
}
