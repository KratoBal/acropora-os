import { ConflictException } from "@nestjs/common";

import type { Prisma } from "@acropora/database";

import {
  DATED_RETENTION_CLASSES,
  RETENTION_CLASSES,
} from "./document-retention.js";

/**
 * THE GUARD A HOST DELETION AND A DOCUMENT-ROW DELETION ASK, BEFORE THEY REMOVE ANYTHING (task t-20261204-dokumodell-leltar, the
 * retention guard; barracuda's check of 2026-12-05, finding 2, and acrobot 66332).
 *
 * WHY IT EXISTS. The retention class and the hold sit on the shared `Document` row, and until now only the dry-run cleanup read them. A
 * host deletion (a job, a worksheet, an asset) removes its documents by cascade, and a document-row endpoint removes one directly:
 * neither asked. The day the dated classes are filled (an `ACCOUNTING_8Y` signed sheet, a 90-day quote attachment), a document that is
 * held or has years left would have gone with its host on one click, and the cleanup would never have seen it, because there was
 * nothing left to clean.
 *
 * THE RULE, which is NOT the cleanup's rule (`retentionVerdict`): the cleanup removes what has EXPIRED, a host deletion removes what
 * has NO CLAIM ON THE FILE beyond its host. So here:
 *
 *   hold set                         refuse, whatever the class (a hold wins over everything, even an expired date)
 *   no class (null)                  allow: not decided, and today every existing row is HOST_LIFETIME or null
 *   HOST_LIFETIME                    allow: it lives and dies with its host, that is what the class says
 *   PERMANENT                        refuse: it never expires
 *   a dated class, no date           refuse: "no date" is not "expired"
 *   a dated class, date in future    refuse
 *   a dated class, date reached      allow: the timer has run out
 *   a class outside the vocabulary   refuse, and name it: the reader must not guess what a newer class meant
 *
 * `null` and `HOST_LIFETIME` behave exactly as a deletion did before this file existed.
 *
 * THE LOOKUP GOES THROUGH THE LINKS, not through the three original tables: a document is judged on the `Document` row, and the link
 * says which host it belongs to. It also keeps working when a later step binds a document to a second host.
 */

export interface RetentionGuardRow {
  retentionClass: string | null;
  retentionUntil: Date | null;
  retentionHoldAt: Date | null;
  retentionHoldReason: string | null;
}

export interface RetainedDocument {
  id: string;
  fileName: string;
  /** One sentence in Hungarian, the reason a person can check against the row. */
  reason: string;
}

type HostOwnerType = "SERVICE_JOB" | "WORKSHEET" | "ASSET";
type Db = Pick<Prisma.TransactionClient, "document">;

const formatDay = (date: Date): string => date.toISOString().slice(0, 10);

/** The reason a deletion must NOT take this document with it, or `null` when it may go. Pure. */
export function hostDeletionBlock(
  row: RetentionGuardRow,
  now: Date,
): string | null {
  if (row.retentionHoldAt !== null)
    return `visszatartva ${formatDay(row.retentionHoldAt)} óta: ${row.retentionHoldReason ?? "(indok nélkül)"}`;
  if (row.retentionClass === null) return null;
  if (row.retentionClass === "HOST_LIFETIME") return null;
  if (!(RETENTION_CLASSES as readonly string[]).includes(row.retentionClass))
    return `ismeretlen megőrzési osztály (${row.retentionClass}), nem találgatjuk`;
  if (row.retentionClass === "PERMANENT")
    return "örök megőrzésű (PERMANENT), nem jár le";
  if (
    !(DATED_RETENTION_CLASSES as readonly string[]).includes(row.retentionClass)
  )
    return `megőrzési osztály: ${row.retentionClass}`;
  if (row.retentionUntil === null)
    return `${row.retentionClass} osztályú, lejárati dátum nélkül (a dátum hiánya nem lejárt)`;
  if (row.retentionUntil.getTime() > now.getTime())
    return `${row.retentionClass} osztályú, lejár: ${formatDay(row.retentionUntil)}`;
  return null;
}

/**
 * A row that COULD be blocked, and nothing else: a hold, or a class that is not null and not `HOST_LIFETIME`. The filter only narrows
 * what the database returns; the decision is `hostDeletionBlock`, so the two cannot drift apart on a row the filter let through.
 */
const MAY_BLOCK: Prisma.DocumentWhereInput = {
  OR: [
    { retentionHoldAt: { not: null } },
    {
      AND: [
        { retentionClass: { not: null } },
        { retentionClass: { not: "HOST_LIFETIME" } },
      ],
    },
  ],
};

const SELECT = {
  id: true,
  fileName: true,
  retentionClass: true,
  retentionUntil: true,
  retentionHoldAt: true,
  retentionHoldReason: true,
} as const;

function decide(
  rows: readonly (RetentionGuardRow & { id: string; fileName: string })[],
  now: Date,
): RetainedDocument[] {
  const retained: RetainedDocument[] = [];
  for (const row of rows) {
    const reason = hostDeletionBlock(row, now);
    if (reason !== null)
      retained.push({ id: row.id, fileName: row.fileName, reason });
  }
  return retained;
}

/**
 * The documents of these hosts that a deletion of the hosts must keep. Run it INSIDE the deleting transaction: the read is then part
 * of the same Serializable unit as the delete, so a hold set in between makes the delete fail instead of passing the stale read.
 */
export async function retainedDocumentsOfHosts(
  db: Db,
  ownerType: HostOwnerType,
  ownerIds: readonly string[],
  now: Date = new Date(),
): Promise<RetainedDocument[]> {
  if (ownerIds.length === 0) return [];
  const rows = await db.document.findMany({
    where: {
      AND: [
        { links: { some: { ownerType, ownerId: { in: [...ownerIds] } } } },
        MAY_BLOCK,
      ],
    },
    select: SELECT,
    orderBy: { id: "asc" },
  });
  return decide(rows, now);
}

/** The same question for named documents, for an endpoint that deletes one row. */
export async function retainedDocumentsAmong(
  db: Db,
  documentIds: readonly string[],
  now: Date = new Date(),
): Promise<RetainedDocument[]> {
  if (documentIds.length === 0) return [];
  const rows = await db.document.findMany({
    where: { AND: [{ id: { in: [...documentIds] } }, MAY_BLOCK] },
    select: SELECT,
    orderBy: { id: "asc" },
  });
  return decide(rows, now);
}

const NAMED = 3;

/**
 * The part of a refusal sentence that names the documents and the reasons: up to three, then a count. A file name is free text the
 * internal user uploaded; it is shown to the person who is deleting the host and who can see the document anyway, and it is the way
 * they find the document to lift the hold or to wait it out.
 */
export function describeRetainedDocuments(
  retained: readonly RetainedDocument[],
): string {
  const named = retained
    .slice(0, NAMED)
    .map((doc) => `„${doc.fileName}” (${doc.id}): ${doc.reason}`);
  const rest = retained.length - named.length;
  return rest > 0
    ? `${named.join("; ")}; és még ${rest} dokumentum`
    : named.join("; ");
}

/**
 * Thrown by a document-row deletion that was refused, from inside its transaction (nothing was written). A `ConflictException`, so the
 * endpoint answers 409 with the sentence, and the caller of the repository needs no mapping of its own.
 */
export class DocumentRetainedException extends ConflictException {
  constructor(
    readonly retained: readonly RetainedDocument[],
    subject = "A dokumentum",
  ) {
    super(
      `${subject} megőrzés alatt áll, ezért nem törölhető: ${describeRetainedDocuments(retained)}.`,
    );
  }
}
