/**
 * THE MIRROR CHECK OF THE SHARED DOCUMENT STORE (task t-20261204-dokumodell-tar).
 *
 * Step 1 of the document plan copies the rows of the three original tables (`ServiceJobDocument`, `WorksheetDocument`,
 * `AssetDocument`) into `Document` + `DocumentLink`, with the same id, and database triggers keep the copy in step. The plan's
 * yardstick is that "the number of rows is the same before and after"; this is the function that says so, or names what differs.
 *
 * It compares, per owner, the original rows with the links of that owner type:
 *
 *   missing    an original row with no link (the copy or a trigger did not run for it)
 *   orphan     a link with no original row (a delete that did not reach the copy)
 *   differing  both exist, and the owner, the type, the size, the hash or the storage key disagree
 *
 * plus the MIRRORED documents with no link at all (an own document without an owner is a valid state). Text fields (file name, caption) are NOT compared: the stage
 * anonymization rewrites both copies independently, so a difference there is not a mirror fault.
 *
 * Pure: the rows come in, a report goes out. The queries are in the command (`document-mirror-check.cli.ts`).
 */

export const MIRROR_OWNERS = [
  "SERVICE_JOB",
  "WORKSHEET",
  "ASSET",
  "ORDER",
] as const;
export type MirrorOwner = (typeof MIRROR_OWNERS)[number];

/** The fields both sides carry, under one name. */
export interface MirrorRow {
  owner: MirrorOwner;
  id: string;
  ownerId: string;
  type: string;
  sizeBytes: number;
  /** `null` where the original table keeps no hash (the partner order's documents): then it is not compared. */
  sha256: string | null;
  storageKey: string | null;
}

export interface MirrorDifference {
  owner: MirrorOwner;
  id: string;
  fields: string[];
}

export interface MirrorReport {
  counts: Record<MirrorOwner, { original: number; mirrored: number }>;
  missing: { owner: MirrorOwner; id: string }[];
  orphan: { owner: MirrorOwner; id: string }[];
  differing: MirrorDifference[];
  unlinkedDocuments: string[];
}

const COMPARED = [
  "ownerId",
  "type",
  "sizeBytes",
  "sha256",
  "storageKey",
] as const;

export function checkDocumentMirror(
  originals: readonly MirrorRow[],
  mirrored: readonly MirrorRow[],
  unlinkedDocuments: readonly string[],
): MirrorReport {
  const counts = Object.fromEntries(
    MIRROR_OWNERS.map((owner) => [owner, { original: 0, mirrored: 0 }]),
  ) as MirrorReport["counts"];
  const key = (row: MirrorRow) => `${row.owner}\u0000${row.id}`;
  const byKey = new Map<string, MirrorRow>();
  for (const row of mirrored) {
    counts[row.owner].mirrored += 1;
    byKey.set(key(row), row);
  }

  const report: MirrorReport = {
    counts,
    missing: [],
    orphan: [],
    differing: [],
    unlinkedDocuments: [...unlinkedDocuments].sort(),
  };
  for (const row of originals) {
    counts[row.owner].original += 1;
    const copy = byKey.get(key(row));
    if (!copy) {
      report.missing.push({ owner: row.owner, id: row.id });
      continue;
    }
    byKey.delete(key(row));
    const fields = COMPARED.filter((field) => row[field] !== copy[field]);
    if (fields.length > 0)
      report.differing.push({ owner: row.owner, id: row.id, fields });
  }
  for (const copy of byKey.values())
    report.orphan.push({ owner: copy.owner, id: copy.id });
  return report;
}

export function mirrorIsClean(report: MirrorReport): boolean {
  return (
    report.missing.length === 0 &&
    report.orphan.length === 0 &&
    report.differing.length === 0 &&
    report.unlinkedDocuments.length === 0
  );
}

/** The report as lines: the counts first (always), then every finding, none cut off. */
export function describeDocumentMirror(report: MirrorReport): string[] {
  const lines = MIRROR_OWNERS.map((owner) => {
    const { original, mirrored } = report.counts[owner];
    return `${owner.padEnd(12)} eredeti: ${original}  tukor: ${mirrored}${original === mirrored ? "" : "  ELTER"}`;
  });
  for (const { owner, id } of report.missing)
    lines.push(`  HIANYZIK A TUKORBOL  ${owner}/${id}`);
  for (const { owner, id } of report.orphan)
    lines.push(`  ARVA TUKOR-SOR       ${owner}/${id}`);
  for (const { owner, id, fields } of report.differing)
    lines.push(`  ELTERO MEZO          ${owner}/${id}  ${fields.join(", ")}`);
  for (const id of report.unlinkedDocuments)
    lines.push(`  GAZDA NELKULI DOKUMENTUM  ${id}`);
  return lines;
}
