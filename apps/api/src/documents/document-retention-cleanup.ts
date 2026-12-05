import type { Prisma, prisma } from "@acropora/database";

import { storageKeyFor } from "../service-assets/document-store/document-storage-key.js";
import type {
  DocumentKey,
  DocumentStore,
} from "../service-assets/document-store/document-store.js";

import {
  retentionDryRun,
  retentionVerdict,
  type RetentionReport,
  type RetentionRow,
} from "./document-retention.js";

/**
 * THE RETENTION CLEANUP THAT REMOVES (task t-20261205-dokumodell-torlo; barracuda's check of 2026-12-05, point 3).
 *
 * The dry run (`document-retention.ts`) decides and lists. This file takes ONE listed document at a time and removes it, and
 * it does so only after asking the same question again, under a lock. Four rules, each from barracuda's report:
 *
 *   1. THE DECISION IS MADE AGAIN UNDER A ROW LOCK. The list is a snapshot: a hold set after it, or a class or date moved, must
 *      win. The `Document` row is locked FOR UPDATE, its class, date, hold and links are read again, and `retentionVerdict` must
 *      say "would-remove" once more. Anything else keeps the row, and the report says why.
 *   2. A MIRROR IS REMOVED FROM ITS ORIGINAL TABLE. A mirrored `Document` copies a row of `ServiceJobDocument`,
 *      `WorksheetDocument`, `AssetDocument` or `PartnerOrderDocument`, and its bytes live on THAT row. Deleting the copy would leave
 *      the original row and its file behind (the old screens would go on showing it). So the original row is deleted, and its
 *      mirror trigger takes the `Document` with it; the transaction checks that it did. An own document (`mirrored` false) is
 *      deleted itself, its links go by cascade.
 *   3. THE FILE GOES AFTER THE COMMIT. If the commit fails, nothing was lost; if the file delete fails, the row is already gone and
 *      the file stays as an orphan that the store reconciliation lists. The report names it, and the exit code says so.
 *   4. EVERY REMOVAL WRITES AN AUDIT ROW, in the same transaction as the delete: no removal without its row, no row without its
 *      removal.
 *
 * WHAT IT REFUSES, besides a changed verdict: a row whose volume key does not have today's shape (the file would be somewhere we
 * do not know, and the row is the only pointer to it), a row with a volume key when the volume is off (the delete would reach an
 * in-memory stand-in and leave the real file), and a `PartnerOrderDocument` mirror with a volume key (no writer sets one, and the
 * store has no owner directory for it).
 *
 * THE LOCK ORDER is the host deletions' order: for a mirror the ORIGINAL row first, then the `Document` (a job or worksheet
 * deletion deletes the original, and its trigger reaches the `Document`). An own document has no original: its `Document` row is
 * locked first, as `owned-documents.repository.ts` does. Two removers in opposite orders could deadlock; Postgres would then fail
 * one of them, and the report says HIBA for that document, nothing half-done.
 *
 * Billing tables (`ExternalBillingDocument`, `IncomingBillingDocument`, `BillingDocumentMailDelivery`, `CashRegisterFile`) are not
 * in the shared store and are not reached here.
 */

/** The four tables a mirror can copy, and where each keeps its file on the volume. */
type MirrorTable =
  | "ServiceJobDocument"
  | "WorksheetDocument"
  | "AssetDocument"
  | "PartnerOrderDocument";

interface OriginalRow {
  table: MirrorTable;
  ownerId: string;
  storageKey: string | null;
}

type Tx = Prisma.TransactionClient;
type Db = Pick<typeof prisma, "$transaction">;

/**
 * The original row of a mirror, LOCKED. One explicit query per table (a table name cannot be a query parameter). `null` when none
 * of them holds the id: the original went in the meantime, and its trigger took the copy with it.
 */
async function lockOriginal(
  tx: Tx,
  documentId: string,
): Promise<OriginalRow | null> {
  const job = await tx.$queryRaw<
    { ownerId: string; storageKey: string | null }[]
  >`SELECT "serviceJobId" AS "ownerId", "storageKey" FROM "ServiceJobDocument" WHERE "id" = ${documentId} FOR UPDATE`;
  if (job[0]) return { table: "ServiceJobDocument", ...job[0] };
  const sheet = await tx.$queryRaw<
    { ownerId: string; storageKey: string | null }[]
  >`SELECT "worksheetId" AS "ownerId", "storageKey" FROM "WorksheetDocument" WHERE "id" = ${documentId} FOR UPDATE`;
  if (sheet[0]) return { table: "WorksheetDocument", ...sheet[0] };
  const asset = await tx.$queryRaw<
    { ownerId: string; storageKey: string | null }[]
  >`SELECT "assetId" AS "ownerId", "storageKey" FROM "AssetDocument" WHERE "id" = ${documentId} FOR UPDATE`;
  if (asset[0]) return { table: "AssetDocument", ...asset[0] };
  const order = await tx.$queryRaw<
    { ownerId: string; storageKey: string | null }[]
  >`SELECT "orderId" AS "ownerId", "storageKey" FROM "PartnerOrderDocument" WHERE "id" = ${documentId} FOR UPDATE`;
  if (order[0]) return { table: "PartnerOrderDocument", ...order[0] };
  return null;
}

async function deleteOriginal(
  tx: Tx,
  table: MirrorTable,
  documentId: string,
): Promise<void> {
  switch (table) {
    case "ServiceJobDocument":
      await tx.serviceJobDocument.delete({
        where: { id: documentId },
        select: { id: true },
      });
      return;
    case "WorksheetDocument":
      await tx.worksheetDocument.delete({
        where: { id: documentId },
        select: { id: true },
      });
      return;
    case "AssetDocument":
      await tx.assetDocument.delete({
        where: { id: documentId },
        select: { id: true },
      });
      return;
    case "PartnerOrderDocument":
      await tx.partnerOrderDocument.delete({
        where: { id: documentId },
        select: { id: true },
      });
      return;
  }
}

/** The volume key a removed document's file sits under, or `null` when the table has no owner directory on the volume. */
function volumeKeyOf(
  documentId: string,
  original: OriginalRow | null,
): DocumentKey | null {
  if (original === null)
    return { owner: "document", ownerId: documentId, documentId };
  switch (original.table) {
    case "ServiceJobDocument":
      return { owner: "service-job", ownerId: original.ownerId, documentId };
    case "WorksheetDocument":
      return { owner: "worksheet", ownerId: original.ownerId, documentId };
    case "AssetDocument":
      return { owner: "asset", ownerId: original.ownerId, documentId };
    case "PartnerOrderDocument":
      return null;
  }
}

export type RemovalOutcome =
  | {
      outcome: "removed";
      documentId: string;
      /** The original table the mirror was removed from; `null` for an own document. */
      removedFrom: MirrorTable | null;
      /** The file to delete AFTER the commit; `null` when the bytes were in the row. */
      fileKey: DocumentKey | null;
      reason: string;
    }
  | { outcome: "kept"; documentId: string; reason: string };

/** Whether the volume is on: a removal never deletes a row whose file it could not delete. */
export interface RemovalContext {
  now: Date;
  volumeEnabled: boolean;
}

const AUDIT_ACTION = "document.retention_removed";

/**
 * ONE DOCUMENT, IN ONE TRANSACTION: lock, decide again, delete, audit. The file is NOT touched here: the caller deletes it after
 * this returns (the commit). Throws only on a database error, and then nothing was written.
 */
export async function removeExpiredDocument(
  db: Db,
  documentId: string,
  context: RemovalContext,
): Promise<RemovalOutcome> {
  const kept = (reason: string): RemovalOutcome => ({
    outcome: "kept",
    documentId,
    reason,
  });
  return db.$transaction(async (tx) => {
    // `mirrored` is set by the database and never changes after the insert (`document_set_mirrored`), so reading it before
    // the lock is safe; it only decides the lock order.
    const head = await tx.document.findUnique({
      where: { id: documentId },
      select: { mirrored: true },
    });
    if (!head) return kept("a sor azota eltunt");
    const original = head.mirrored ? await lockOriginal(tx, documentId) : null;
    if (head.mirrored && original === null)
      return kept("tukor, de az eredeti sora azota eltunt");

    const locked = await tx.$queryRaw<
      {
        retentionClass: string | null;
        retentionUntil: Date | null;
        retentionHoldAt: Date | null;
        retentionHoldReason: string | null;
        storageKey: string | null;
        sizeBytes: number;
        kind: string;
      }[]
    >`SELECT "retentionClass", "retentionUntil", "retentionHoldAt", "retentionHoldReason", "storageKey", "sizeBytes", "kind"::text AS "kind" FROM "Document" WHERE "id" = ${documentId} FOR UPDATE`;
    const row = locked[0];
    if (!row) return kept("a sor azota eltunt");
    const links = await tx.documentLink.findMany({
      where: { documentId },
      select: { ownerType: true, ownerId: true, role: true },
      orderBy: [{ ownerType: "asc" }, { ownerId: "asc" }],
    });
    const verdict = retentionVerdict(
      { id: documentId, ...row, links },
      context.now,
    );
    if (verdict.decision !== "would-remove")
      return kept(
        `zar alatt ujraellenorizve mar nem jart le: ${verdict.reason}`,
      );

    // the file pointer: on the original row for a mirror, on the Document for an own one
    const storageKey = original ? original.storageKey : row.storageKey;
    let fileKey: DocumentKey | null = null;
    if (storageKey !== null) {
      const key = volumeKeyOf(documentId, original);
      if (key === null)
        return kept(
          `${original!.table} sor taroloi kulccsal (${storageKey}): ennek a tablanak nincs konyvtara a taroloban, a fajlt nem tudnank torolni`,
        );
      if (storageKeyFor(key) !== storageKey)
        return kept(
          `a taroloi kulcs (${storageKey}) nem a mai elrendezes szerint all (${storageKeyFor(key)}): a fajl helye ismeretlen, a sor az egyetlen mutato ra`,
        );
      if (!context.volumeEnabled)
        return kept(
          "a fajl a taroloban van, de a tarolo nincs bekapcsolva (DOCUMENT_STORE_ROOT): a sort nem visszuk el a fajl nelkul",
        );
      fileKey = key;
    }

    if (original) {
      await deleteOriginal(tx, original.table, documentId);
      // the mirror trigger must have taken the copy; if it did not, the store is out of step and nothing may be committed
      const left = await tx.document.count({ where: { id: documentId } });
      if (left !== 0)
        throw new Error(
          `${documentId}: az eredeti ${original.table} sor torlese utan a Document sor megmaradt (a tukor-trigger nem futott)`,
        );
    } else {
      await tx.document.delete({
        where: { id: documentId },
        select: { id: true },
      });
    }

    await tx.auditLog.create({
      data: {
        userId: null,
        action: AUDIT_ACTION,
        entityType: "Document",
        entityId: documentId,
        metadata: {
          retentionClass: row.retentionClass,
          retentionUntil: row.retentionUntil?.toISOString() ?? null,
          kind: row.kind,
          sizeBytes: row.sizeBytes,
          removedFrom: original?.table ?? null,
          storageKey,
          links: links.map((l) => `${l.ownerType}:${l.ownerId}:${l.role}`),
          decidedAt: context.now.toISOString(),
        },
      },
      select: { id: true },
    });

    return {
      outcome: "removed",
      documentId,
      removedFrom: original?.table ?? null,
      fileKey,
      reason: verdict.reason,
    } as const;
  });
}

export interface CleanupResult {
  report: RetentionReport;
  removed: number;
  kept: number;
  failed: number;
  /** Files whose row is gone but whose delete on the volume failed: orphans the reconciliation lists. */
  orphaned: number;
  lines: string[];
}

/**
 * THE APPLY RUN over a dry-run list: each listed document in its own transaction, its file after that transaction. One document's
 * failure is that document's: the run goes on, and the line names it.
 */
export async function applyRetentionCleanup(
  rows: readonly RetentionRow[],
  deps: {
    db: Db;
    store: DocumentStore;
    volumeEnabled: boolean;
    now: Date;
  },
): Promise<CleanupResult> {
  const report = retentionDryRun(rows, deps.now);
  const result: CleanupResult = {
    report,
    removed: 0,
    kept: 0,
    failed: 0,
    orphaned: 0,
    lines: [],
  };
  for (const { row } of report.wouldRemove) {
    let outcome: RemovalOutcome;
    try {
      outcome = await removeExpiredDocument(deps.db, row.id, {
        now: deps.now,
        volumeEnabled: deps.volumeEnabled,
      });
    } catch (cause) {
      result.failed += 1;
      result.lines.push(`  HIBA      ${row.id}: ${String(cause)}`);
      continue;
    }
    if (outcome.outcome === "kept") {
      result.kept += 1;
      result.lines.push(`  MARAD     ${row.id}: ${outcome.reason}`);
      continue;
    }
    result.removed += 1;
    const from = outcome.removedFrom ?? "sajat dokumentum";
    if (outcome.fileKey === null) {
      result.lines.push(
        `  TOROLVE   ${row.id} (${from}, bajtok a sorban): ${outcome.reason}`,
      );
      continue;
    }
    const gone = await deps.store.delete(outcome.fileKey).catch(() => false);
    if (gone)
      result.lines.push(
        `  TOROLVE   ${row.id} (${from}, fajl ${storageKeyFor(outcome.fileKey)}): ${outcome.reason}`,
      );
    else {
      result.orphaned += 1;
      result.lines.push(
        `  ARVA      ${row.id} (${from}): a sor torolve, a fajl (${storageKeyFor(outcome.fileKey)}) torlese nem sikerult vagy mar nem volt meg; a tarolo-egyezteto mutatja`,
      );
    }
  }
  return result;
}

/** The environment variable that, together with `--apply`, lets the command remove. Its only accepted value is "1". */
export const APPLY_ENV = "DOCUMENT_RETENTION_APPLY";

export type CleanupMode =
  { mode: "dry" } | { mode: "apply" } | { mode: "refused"; reason: string };

/**
 * THE SWITCH: removal needs BOTH the `--apply` flag and `DOCUMENT_RETENTION_APPLY=1`. The flag alone is refused (a copied command
 * line must not remove on a machine that was not opened for it); the variable alone changes nothing (a variable left in an
 * environment must not turn a dry run into a removal).
 */
export function cleanupMode(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): CleanupMode {
  if (!argv.includes("--apply")) return { mode: "dry" };
  if (env[APPLY_ENV] !== "1")
    return {
      mode: "refused",
      reason: `--apply mellett a ${APPLY_ENV}=1 kornyezeti engedely is kell (most: ${env[APPLY_ENV] === undefined ? "nincs beallitva" : "mas ertek"}); semmi nem torlodott`,
    };
  return { mode: "apply" };
}
