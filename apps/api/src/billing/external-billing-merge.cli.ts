import "reflect-metadata";

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

import { Prisma, prisma } from "@acropora/database";

import {
  assertStorageKeyMatches,
  storageKeyFor,
} from "../service-assets/document-store/document-storage-key.js";
import type {
  DocumentKey,
  DocumentStore,
} from "../service-assets/document-store/document-store.js";
import { createDocumentStore } from "../service-assets/document-store/document-store.provider.js";

import {
  planExternalMerges,
  type ExternalMergePlan,
  type ExternalMergeRow,
} from "./billing-duplicates.js";
import {
  szamlazzFieldsOf,
  takeOverEbizRow,
} from "./external-billing-one-row.js";

/**
 * THE OUTGOING INVOICES ALREADY STORED TWICE, MERGED ONCE (acrobot 26208:
 * in October four invoices had a Számlázz.hu row and an eBIZ row).
 *
 *   node dist/billing/external-billing-merge.cli.js            (dry: lists)
 *   node dist/billing/external-billing-merge.cli.js --apply
 *
 * DRY BY DEFAULT: prints every duplicate number and what would happen to it,
 * then the totals, and writes nothing. `--apply` merges only the expected
 * shape (one Számlázz.hu row + one eBIZ row with the same issue date,
 * currency and gross), each pair in its own transaction: the eBIZ row stays
 * (its id and its stored PDF), takes over Számlázz.hu's data and identity,
 * and the Számlázz.hu row is removed. The same rule the two syncs follow from
 * now on (`external-billing-one-row.ts`). Idempotent: a merged number has one
 * row, so a second run finds nothing.
 *
 * THE PDF (card d17c5141, barracuda's report of 2026-12-05, point 1; acrobot 66367). The Számlázz.hu row goes, and its PDF file
 * would stay on the volume with no row (the reconciliation lists it as an orphan), while the merged invoice could be left with no
 * PDF at all. The volume key carries the row id (`external-invoices/<row id>/<file>`, and the download checks it), so the eBIZ row
 * cannot simply take the Számlázz.hu key over. Three cases, decided by the content:
 *   - the eBIZ row has no PDF: the file is COPIED under the eBIZ row's key before the transaction, the copy is read back and
 *     its SHA-256 compared, the row takes the new key in the transaction, and the old file goes after the commit;
 *   - both have one, and their SHA-256 is the SAME: the Számlázz.hu copy goes after the commit (nothing is lost), with a line;
 *   - both have one, and they DIFFER: two different copies of an accounting document under the 8-year retention; the Számlázz.hu
 *     file stays, with a line, and the reconciliation keeps showing it.
 * A file deleted after the commit that fails to go stays as an orphan and says so in the report; the rows are already right.
 * A pair that fails writes a HIBA line and the run goes on; the exit code is 1 when any did.
 */
const SELECT = {
  id: true,
  source: true,
  externalId: true,
  documentNumber: true,
  issueDate: true,
  currency: true,
  grossAmount: true,
  pdfStorageKey: true,
  ebizExternalId: true,
} satisfies Prisma.ExternalBillingDocumentSelect;

const day = (date: Date) => date.toISOString().slice(0, 10);
const describe = (row: ExternalMergeRow) =>
  `${row.source}:${row.externalId} kelt ${day(row.issueDate)} ${row.grossAmount.toFixed(2)} ${row.currency}${row.pdfStorageKey ? " PDF" : ""}`;

/** What the merge will do with the PDF, in the dry list too (the content decides only when both have one). */
function pdfPlan(szamlazz: ExternalMergeRow, ebiz: ExternalMergeRow): string {
  if (!szamlazz.pdfStorageKey) return "";
  return ebiz.pdfStorageKey
    ? "  (PDF: mindkettőn; azonos tartalomnál a Számlázz.hu példány törlődik, eltérőnél marad)"
    : "  (PDF: a Számlázz.hu PDF-je átkerül az eBIZ sorra)";
}

export function mergeReport(plans: readonly ExternalMergePlan[]): string {
  const lines = plans.map((plan) =>
    plan.kind === "MERGE"
      ? `  ÖSSZEVONHATÓ  ${plan.number}  ${describe(plan.szamlazz)}  +  ${describe(plan.ebiz)}${pdfPlan(plan.szamlazz, plan.ebiz)}`
      : plan.kind === "DIFFERS"
        ? `  KIHAGYVA      ${plan.number}  ${plan.reason}: ${plan.rows.map(describe).join("  +  ")}`
        : `  KIHAGYVA      ${plan.number}  nem egy Számlázz.hu + egy eBIZ sor: ${plan.rows.map(describe).join("  +  ")}`,
  );
  const count = (kind: ExternalMergePlan["kind"]) =>
    plans.filter((plan) => plan.kind === kind).length;
  return [
    `Kétszer tárolt kimenő számlaszám: ${plans.length} (összevonható ${count("MERGE")}, eltérő ${count("DIFFERS")}, más alakú ${count("OTHER")}).`,
    ...lines,
  ].join("\n");
}

/** The volume key a row's stored PDF key stands for; the same reading as the download's. */
function pdfKeyOf(rowId: string, pdfStorageKey: string): DocumentKey {
  const key = {
    owner: "external-invoice" as const,
    ownerId: rowId,
    documentId: pdfStorageKey.split("/").pop() ?? "",
  };
  assertStorageKeyMatches(pdfStorageKey, key);
  return key;
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** The database the merge writes; the spec hands in one that fails after the commit (barracuda 66370). */
export type MergeDatabase = Pick<
  typeof prisma,
  "$transaction" | "externalBillingDocument"
>;

/** A pair that did not finish cleanly: the message is the report line, the pair is counted as failed. */
class PairFailed extends Error {}

async function mergePair(
  szamlazzId: string,
  ebizId: string,
  store: DocumentStore,
  db: MergeDatabase,
): Promise<string[]> {
  const lines: string[] = [];
  const before = await db.externalBillingDocument.findMany({
    where: { id: { in: [szamlazzId, ebizId] } },
    select: { id: true, documentNumber: true, pdfStorageKey: true },
  });
  const szamlazzBefore = before.find((row) => row.id === szamlazzId);
  const ebizBefore = before.find((row) => row.id === ebizId);
  if (!szamlazzBefore || !ebizBefore)
    throw new PairFailed(`a pár közben eltűnt: ${szamlazzId} + ${ebizId}`);
  const number = szamlazzBefore.documentNumber;
  const oldKey = szamlazzBefore.pdfStorageKey
    ? pdfKeyOf(szamlazzId, szamlazzBefore.pdfStorageKey)
    : null;
  const oldBytes = oldKey ? await store.get(oldKey) : null;
  if (oldKey && !oldBytes)
    lines.push(
      `  PDF          ${number}  a Számlázz.hu sor PDF-je (${storageKeyFor(oldKey)}) nincs a tárolóban: nincs mit átvenni`,
    );

  // CASE 1, the copy, BEFORE the transaction: a failed copy stops this pair with nothing written
  let copied: DocumentKey | null = null;
  if (oldKey && oldBytes && !ebizBefore.pdfStorageKey) {
    const newKey = { ...oldKey, ownerId: ebizId };
    // a file already there (a half-finished earlier run) is not overwritten, and not deleted by this run's error path
    if (await store.get(newKey))
      throw new PairFailed(
        `${number}: az eBIZ sor kulcsán (${storageKeyFor(newKey)}) már áll egy fájl, sor nélkül: nem írom felül, a pár nem lett összevonva`,
      );
    await store.put(newKey, oldBytes);
    const readBack = await store.get(newKey);
    if (!readBack || sha256(readBack) !== sha256(oldBytes)) {
      await store.delete(newKey).catch(() => false);
      throw new PairFailed(
        `${number}: a PDF másolata nem egyezik az eredetivel, a pár nem lett összevonva`,
      );
    }
    copied = newKey;
  }

  let tookCopy = false;
  try {
    await db.$transaction(async (tx) => {
      const szamlazz = await tx.externalBillingDocument.findUniqueOrThrow({
        where: { id: szamlazzId },
      });
      const ebiz = await tx.externalBillingDocument.findUniqueOrThrow({
        where: { id: ebizId },
        select: {
          id: true,
          source: true,
          externalId: true,
          pdfStorageKey: true,
        },
      });
      if (szamlazz.source !== "SZAMLAZZ" || ebiz.source !== "EBIZ")
        throw new Error(
          `a pár közben megváltozott: ${szamlazz.documentNumber}`,
        );
      if (szamlazz.pdfStorageKey !== szamlazzBefore.pdfStorageKey)
        throw new Error(
          `a Számlázz.hu sor PDF-je közben megváltozott: ${szamlazz.documentNumber}`,
        );
      // the copy is taken only if the eBIZ row still has no PDF (a fill could have given it one meanwhile)
      tookCopy = copied !== null && ebiz.pdfStorageKey === null;
      // the Számlázz.hu row goes first: its (source, externalId) moves over
      await tx.externalBillingDocument.delete({ where: { id: szamlazz.id } });
      await tx.externalBillingDocument.update({
        where: { id: ebiz.id },
        data: {
          ...takeOverEbizRow(
            ebiz,
            szamlazzFieldsOf(szamlazz as unknown as Record<string, unknown>),
          ),
          ...(tookCopy && copied
            ? { pdfStorageKey: storageKeyFor(copied), pdfMissingReason: null }
            : {}),
        },
      });
    });
  } catch (error) {
    if (!copied) throw error;
    /*
      AN ERROR FROM THE TRANSACTION IS NOT PROOF THAT NOTHING WAS COMMITTED (barracuda 66370): the commit can go through and its
      answer be lost. Then the eBIZ row already points at the copy, and deleting it would take an accounting document's PDF from
      under its row without a word. So the row is read back first, and the copy goes only if the row is known NOT to point at it.
    */
    const copyKey = storageKeyFor(copied);
    const after = await db.externalBillingDocument
      .findUnique({ where: { id: ebizId }, select: { pdfStorageKey: true } })
      .catch(() => undefined);
    if (after !== undefined && after?.pdfStorageKey !== copyKey) {
      await store.delete(copied).catch(() => false);
      throw error;
    }
    throw new PairFailed(
      after === undefined
        ? `${number}: a tranzakció hibát adott, és az eBIZ sor sem olvasható vissza: a másolat (${copyKey}) MARAD, a Számlázz.hu fájl is; kézzel kell megnézni (${String(error)})`
        : `${number}: a tranzakció hibát adott, de az összevonás lement (az eBIZ sor a másolatra mutat): a másolat (${copyKey}) marad, a Számlázz.hu fájl (${storageKeyFor(oldKey!)}) is, árvaként (${String(error)})`,
    );
  }

  // AFTER THE COMMIT: the rows are right; what is left is the Számlázz.hu file
  if (!oldKey || !oldBytes) return lines;
  if (copied && !tookCopy) await store.delete(copied).catch(() => false);
  let drop: boolean;
  if (tookCopy) {
    drop = true;
    lines.push(
      `  PDF ÁTVÉVE   ${number}  ${storageKeyFor(oldKey)} -> ${storageKeyFor(copied!)}  ${oldBytes.length} bájt  sha256 ${sha256(oldBytes)}`,
    );
  } else {
    const ebizKey = ebizBefore.pdfStorageKey
      ? pdfKeyOf(ebizId, ebizBefore.pdfStorageKey)
      : null;
    const ebizBytes = ebizKey ? await store.get(ebizKey) : null;
    const same = ebizBytes !== null && sha256(ebizBytes) === sha256(oldBytes);
    drop = same;
    lines.push(
      same
        ? `  PDF AZONOS   ${number}  a Számlázz.hu példány törlődik: ${storageKeyFor(oldKey)} (${oldBytes.length} bájt), marad ${ebizBefore.pdfStorageKey} (${ebizBytes!.length} bájt), közös sha256 ${sha256(oldBytes)}`
        : `  PDF ELTÉR    ${number}  a Számlázz.hu példány MARAD (két különböző bizonylatpéldány): ${storageKeyFor(oldKey)} (${oldBytes.length} bájt, sha256 ${sha256(oldBytes)}), az eBIZ sajátja ${ebizBefore.pdfStorageKey ?? "-"} (${ebizBytes ? `${ebizBytes.length} bájt, sha256 ${sha256(ebizBytes)}` : "nincs a tárolóban"}); az egyeztető árvaként mutatja`,
    );
  }
  if (drop && !(await store.delete(oldKey).catch(() => false)))
    lines.push(
      `  PDF ÁRVA     ${number}  ${storageKeyFor(oldKey)} törlése nem sikerült: árvaként marad, az egyeztető mutatja`,
    );
  return lines;
}

export async function mergeExternalDuplicates(
  apply: boolean,
  /** Only for the integration spec, which must not touch other rows. */
  where: Prisma.ExternalBillingDocumentWhereInput = {},
  /** The volume the PDFs are on; the command's own when left out (the spec hands in one). */
  store: DocumentStore = createDocumentStore(),
  db: MergeDatabase = prisma,
): Promise<{ report: string; merged: number; failed: number }> {
  const rows = await db.externalBillingDocument.findMany({
    where,
    select: SELECT,
  });
  const plans = planExternalMerges(rows);
  let merged = 0;
  let failed = 0;
  const pdfLines: string[] = [];
  if (apply)
    for (const plan of plans)
      if (plan.kind === "MERGE") {
        // one pair's failure is that pair's (barracuda 66370 (a)): the run goes on, and the line names it
        try {
          pdfLines.push(
            ...(await mergePair(plan.szamlazz.id, plan.ebiz.id, store, db)),
          );
          merged++;
        } catch (error) {
          failed++;
          pdfLines.push(
            `  HIBA         ${plan.number}  ${error instanceof PairFailed ? error.message : String(error)}`,
          );
        }
      }
  return {
    report: [mergeReport(plans), ...pdfLines].join("\n"),
    merged,
    failed,
  };
}

async function main(argv: readonly string[]): Promise<number> {
  const apply = argv.includes("--apply");
  const { report, merged, failed } = await mergeExternalDuplicates(apply);
  process.stdout.write(
    `${report}\n${apply ? `ÉLES: ${merged} pár összevonva${failed ? `, ${failed} pár HIBÁVAL (a HIBA sorok)` : ""}.` : "SZÁRAZ: semmi nem íródott; --apply-jal vonja össze az összevonhatókat."}\n`,
  );
  // a failed pair is not success: the exit code says so
  return failed > 0 ? 1 : 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((cause) => {
      process.stderr.write(`${String(cause)}\n`);
      process.exitCode = 2;
    })
    .finally(() => {
      void prisma.$disconnect();
    });
}
