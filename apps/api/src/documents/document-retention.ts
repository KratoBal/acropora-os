/**
 * THE RETENTION DECISION, AS A PURE FUNCTION, AND THE DRY RUN THAT USES IT (task t-20261204-dokumodell-leltar, plan step 3).
 *
 * A cleanup of stored documents must never remove a row it cannot justify. This file holds the one place that decides, and the
 * list a dry run prints. There is NO removal anywhere in it: it reads rows and says what it WOULD do and why. The actual
 * removal is a separate step that waits for the owner's decisions (the dated classes) and for a hook in the three host deletions.
 *
 * === THE ORDER OF THE QUESTIONS IS THE POINT ===
 *
 *   1. a HOLD is set          keep. Always first, whatever the class and the date. If the row would otherwise have expired,
 *                             the verdict says so, so that a hold nobody remembers is visible instead of silent.
 *   2. no class (null)        keep. A missing class is not an expired one.
 *   3. a class we do not know keep, and name it. The database CHECK refuses one, so this is a row from a newer vocabulary or a
 *                             check that was dropped: the reader must not guess what it meant.
 *   4. PERMANENT, HOST_LIFETIME  keep. They have no timer, even if a date is stored on the row.
 *   5. a dated class with no date  keep. "No expiry date" is not "expired".
 *   6. a dated class, date in the future  keep.
 *   7. a dated class, date reached  WOULD REMOVE.
 *
 * Only step 7 names a row for removal, and it needs a dated class AND a date AND no hold. Today nothing fills a dated class or a
 * date (the owner's decisions are open), so a dry run on the real data lists nothing: the test says so in so many words.
 *
 * === A DOCUMENT IS JUDGED AS A WHOLE, NOT BY ONE LINK ===
 *
 * The class and the hold sit on the `Document`. A document may have several links once the later steps bind it to more than one
 * owner, so no verdict looks at a single link: a row that would be removed lists ALL its links, and says how many there are.
 */

export const RETENTION_CLASSES = [
  "PERMANENT",
  "HOST_LIFETIME",
  "ACCOUNTING_8Y",
  "CLAIM_5Y",
  "TRANSIENT",
] as const;
export type RetentionClass = (typeof RETENTION_CLASSES)[number];

/** The classes that expire, and so are the only ones a date means anything for. */
export const DATED_RETENTION_CLASSES = [
  "ACCOUNTING_8Y",
  "CLAIM_5Y",
  "TRANSIENT",
] as const;

export interface RetentionRow {
  id: string;
  kind: string;
  sizeBytes: number;
  retentionClass: string | null;
  retentionUntil: Date | null;
  retentionHoldAt: Date | null;
  retentionHoldReason: string | null;
  links: readonly { ownerType: string; ownerId: string; role: string }[];
}

export type RetentionDecision =
  | "keep-held"
  | "keep-no-class"
  | "keep-unknown-class"
  | "keep-no-timer"
  | "keep-no-date"
  | "keep-not-expired"
  | "would-remove";

export interface RetentionVerdict {
  decision: RetentionDecision;
  /** One sentence, the reason a person can check against the row. */
  reason: string;
  /** Set on a held row whose class and date would otherwise have named it for removal. */
  heldButExpired: boolean;
}

const isKnown = (value: string): value is RetentionClass =>
  (RETENTION_CLASSES as readonly string[]).includes(value);
const isDated = (value: string): boolean =>
  (DATED_RETENTION_CLASSES as readonly string[]).includes(value);

export function retentionVerdict(
  row: RetentionRow,
  now: Date,
): RetentionVerdict {
  const verdict = (
    decision: RetentionDecision,
    reason: string,
    heldButExpired = false,
  ): RetentionVerdict => ({ decision, reason, heldButExpired });

  const expired =
    row.retentionClass !== null &&
    isDated(row.retentionClass) &&
    row.retentionUntil !== null &&
    row.retentionUntil.getTime() <= now.getTime();

  if (row.retentionHoldAt !== null)
    return verdict(
      "keep-held",
      `hold since ${row.retentionHoldAt.toISOString()}: ${row.retentionHoldReason ?? "(no reason stored)"}`,
      expired,
    );
  if (row.retentionClass === null)
    return verdict("keep-no-class", "no class: not decided means keep");
  if (!isKnown(row.retentionClass))
    return verdict(
      "keep-unknown-class",
      `class ${row.retentionClass} is not in the vocabulary: kept, not guessed`,
    );
  if (!isDated(row.retentionClass))
    return verdict(
      "keep-no-timer",
      `${row.retentionClass} has no timer, whatever date is stored`,
    );
  if (row.retentionUntil === null)
    return verdict(
      "keep-no-date",
      `${row.retentionClass} with no expiry date: no date is not expired`,
    );
  if (!expired)
    return verdict(
      "keep-not-expired",
      `${row.retentionClass} expires ${row.retentionUntil.toISOString()}`,
    );
  return verdict(
    "would-remove",
    `${row.retentionClass} expired ${row.retentionUntil.toISOString()}, no hold`,
  );
}

export interface RetentionReport {
  total: number;
  /** Rows per class; the key `(none)` is the rows with no class. */
  byClass: Record<string, number>;
  byDecision: Record<RetentionDecision, number>;
  wouldRemove: { row: RetentionRow; verdict: RetentionVerdict }[];
  /** Held rows that would otherwise have been named: a hold worth a second look. */
  heldButExpired: { row: RetentionRow; verdict: RetentionVerdict }[];
  /** Rows whose class is outside the vocabulary: listed, never touched. */
  unknownClass: { row: RetentionRow; verdict: RetentionVerdict }[];
}

const DECISIONS: readonly RetentionDecision[] = [
  "keep-held",
  "keep-no-class",
  "keep-unknown-class",
  "keep-no-timer",
  "keep-no-date",
  "keep-not-expired",
  "would-remove",
];

export function retentionDryRun(
  rows: readonly RetentionRow[],
  now: Date,
): RetentionReport {
  const report: RetentionReport = {
    total: 0,
    byClass: {},
    byDecision: Object.fromEntries(DECISIONS.map((d) => [d, 0])) as Record<
      RetentionDecision,
      number
    >,
    wouldRemove: [],
    heldButExpired: [],
    unknownClass: [],
  };
  for (const row of rows) {
    const verdict = retentionVerdict(row, now);
    report.total += 1;
    const key = row.retentionClass ?? "(none)";
    report.byClass[key] = (report.byClass[key] ?? 0) + 1;
    report.byDecision[verdict.decision] += 1;
    if (verdict.decision === "would-remove")
      report.wouldRemove.push({ row, verdict });
    if (verdict.heldButExpired) report.heldButExpired.push({ row, verdict });
    if (
      row.retentionClass !== null &&
      !isKnown(row.retentionClass) &&
      verdict.decision !== "keep-held"
    )
      report.unknownClass.push({ row, verdict });
  }
  return report;
}

const describeLinks = (row: RetentionRow): string =>
  row.links.length === 0
    ? "no link"
    : row.links.map((l) => `${l.ownerType}:${l.ownerId}:${l.role}`).join(", ");

/** The lines a dry run prints. Nothing here names a file name (it is free text and may hold a person's name): ids and links only. */
export function describeRetention(report: RetentionReport): string[] {
  const lines = [
    `dokumentumok: ${report.total}`,
    ...Object.entries(report.byClass)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, count]) => `  osztaly ${name}: ${count}`),
    ...DECISIONS.map((d) => `  dontes ${d}: ${report.byDecision[d]}`),
    `elvinne (szaraz futas, torles NINCS): ${report.wouldRemove.length}`,
  ];
  for (const { row, verdict } of report.wouldRemove)
    lines.push(
      `  ELVINNE ${row.id} (${row.sizeBytes} bajt, ${row.links.length} link: ${describeLinks(row)}): ${verdict.reason}`,
    );
  if (report.heldButExpired.length > 0) {
    lines.push(
      `visszatartott, de a lejarata megvolna: ${report.heldButExpired.length}`,
    );
    for (const { row, verdict } of report.heldButExpired)
      lines.push(`  VISSZATARTVA ${row.id}: ${verdict.reason}`);
  }
  if (report.unknownClass.length > 0) {
    lines.push(
      `ismeretlen osztaly (nem nyulunk hozza): ${report.unknownClass.length}`,
    );
    for (const { row, verdict } of report.unknownClass)
      lines.push(`  ISMERETLEN ${row.id}: ${verdict.reason}`);
  }
  return lines;
}
