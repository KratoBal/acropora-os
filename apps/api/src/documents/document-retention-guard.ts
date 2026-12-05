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
  /** A hold cannot be overridden by anyone; every other reason can, on a document-row deletion, by an administrator with a reason. */
  held: boolean;
  retentionClass: string | null;
  retentionUntil: Date | null;
}

type HostOwnerType = "SERVICE_JOB" | "WORKSHEET" | "ASSET" | "ORDER";
type Db = Pick<Prisma.TransactionClient, "document">;

const formatDay = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * THE SENTENCE IS FOR A PERSON (acrobot 66517, t-20261205-dokumodell-kepek): no class code (PERMANENT, ACCOUNTING_8Y) and no raw id in
 * it, the Hungarian name of the class, the file name and the expiry instead. The code and the id stay where a machine reads them: the
 * `RetainedDocument` fields (`retentionClass`, `retentionUntil`, `id`) and the audit row.
 */
const CLASS_LABEL: Record<string, string> = {
  PERMANENT: "örök megőrzésű",
  ACCOUNTING_8Y: "számviteli (8 éves) megőrzésű",
  CLAIM_5Y: "igény-elévülési (5 éves) megőrzésű",
  TRANSIENT: "ideiglenes megőrzésű",
};

/** A day as a Hungarian reads it: 2034. 12. 05. */
const hungarianDay = (date: Date): string =>
  `${formatDay(date).replaceAll("-", ". ")}.`;

/** The reason a deletion must NOT take this document with it, or `null` when it may go. Pure. */
export function hostDeletionBlock(
  row: RetentionGuardRow,
  now: Date,
): string | null {
  if (row.retentionHoldAt !== null)
    return `visszatartva ${hungarianDay(row.retentionHoldAt)} óta: ${row.retentionHoldReason ?? "indok nélkül"}`;
  if (row.retentionClass === null) return null;
  if (row.retentionClass === "HOST_LIFETIME") return null;
  if (!(RETENTION_CLASSES as readonly string[]).includes(row.retentionClass))
    return "ismeretlen megőrzési osztályú, ezért nem találgatjuk";
  if (row.retentionClass === "PERMANENT") return "örök megőrzésű, nem jár le";
  if (
    !(DATED_RETENTION_CLASSES as readonly string[]).includes(row.retentionClass)
  )
    return "megőrzés alatt áll";
  const label = CLASS_LABEL[row.retentionClass] ?? "megőrzés alatt álló";
  if (row.retentionUntil === null)
    return `${label}, lejárati dátum nélkül (a dátum hiánya nem lejárt)`;
  if (row.retentionUntil.getTime() > now.getTime())
    return `${label}, lejár: ${hungarianDay(row.retentionUntil)}`;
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
      retained.push({
        id: row.id,
        fileName: row.fileName,
        reason,
        held: row.retentionHoldAt !== null,
        retentionClass: row.retentionClass,
        retentionUntil: row.retentionUntil,
      });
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
    .map((doc) => `„${doc.fileName}” (${doc.reason})`);
  const rest = retained.length - named.length;
  return rest > 0
    ? `${named.join("; ")}; és még ${rest} dokumentum`
    : named.join("; ");
}

/**
 * Thrown by a refused deletion, from inside its transaction (nothing was written). A `ConflictException`, so the endpoint answers 409 with
 * the sentence, and the caller of the repository needs no mapping of its own. A document-ROW deletion names what unblocks it (a hold must be
 * lifted first; any other reason can be overridden by an administrator with a reason); a HOST deletion names nothing, because it cannot be
 * overridden: a host must not take a document with a claim along as a side effect.
 */
/**
 * THE MACHINE-READABLE KIND OF A REFUSAL (t-20261205-dokumodell-torlo, agreed with murena 66400). The sentence is for a person and may
 * be reworded; a screen decides on the code whether to ask an administrator for a reason:
 *
 *   DOCUMENT_RETAINED_OVERRIDABLE   a document-row deletion, no hold: an OWNER or ADMIN may repeat it with a reason
 *   DOCUMENT_RETAINED_HELD          a document-row deletion of a held document: nobody may, the hold must be lifted first
 *   DOCUMENT_RETAINED               a host deletion: no override exists
 */
export type DocumentRetainedCode =
  | "DOCUMENT_RETAINED_OVERRIDABLE"
  | "DOCUMENT_RETAINED_HELD"
  | "DOCUMENT_RETAINED";

export class DocumentRetainedException extends ConflictException {
  readonly code: DocumentRetainedCode;

  constructor(
    readonly retained: readonly RetainedDocument[],
    subject = "A dokumentum",
    options: { rowDeletion?: boolean } = {},
  ) {
    const held = retained.some((doc) => doc.held);
    const hint = !options.rowDeletion
      ? ""
      : held
        ? " A visszatartást előbb fel kell oldani."
        : " Tulajdonos vagy adminisztrátor indok megadásával törölheti.";
    const code: DocumentRetainedCode = !options.rowDeletion
      ? "DOCUMENT_RETAINED"
      : held
        ? "DOCUMENT_RETAINED_HELD"
        : "DOCUMENT_RETAINED_OVERRIDABLE";
    // an object body: Nest sends it as it stands, and `message` stays the sentence (the web's `apiErrorOf` reads both fields)
    super({
      statusCode: 409,
      message: `${subject} megőrzés alatt áll, ezért nem törölhető: ${describeRetainedDocuments(retained)}.${hint}`,
      code,
    });
    this.code = code;
  }
}

/**
 * THE ONE WAY A DOCUMENT WITH A CLAIM CAN BE DELETED (acrobot 66351, 2026-12-05): the ROW of a PERMANENT or not-yet-expired document goes
 * when an OWNER or ADMIN gives a reason, and the audit log records who, when, which document, which class and why. Everything else stays a
 * 409: a non-administrator, an administrator without a reason, and ANY document under a hold (a hold is stronger and has to be lifted first).
 * A HOST deletion has no such way: an invoice must not leave with its asset as a side effect.
 */
export const RETENTION_OVERRIDE_ACTION = "document.retention_overridden";

export interface RetentionOverride {
  /** The administrator's reason, trimmed; the endpoint already refused a reason shorter than the DTO allows. */
  reason: string;
  actorRole: string;
}

/**
 * The override this caller may use, or `undefined`. Only an internal OWNER or ADMIN (no partner or supplier binding) with a non-empty reason
 * has one; the same test the other administrator-only paths use.
 */
export function retentionOverrideFor(
  user: {
    role: string;
    customerId?: string | null;
    supplierId?: string | null;
  },
  reason: string | undefined,
): RetentionOverride | undefined {
  const text = reason?.trim();
  if (!text) return undefined;
  if (!["OWNER", "ADMIN"].includes(user.role)) return undefined;
  if (user.customerId || user.supplierId) return undefined;
  return { reason: text, actorRole: user.role };
}

/**
 * The guard a document-ROW deletion runs INSIDE its transaction, before it removes the row. It locks the `Document` row first (`FOR UPDATE`) and
 * only then reads the class and the hold: a concurrent hold either waits for the deletion (and then has nothing to hold) or commits first and
 * is seen after the lock. Without the lock, READ COMMITTED lets the deletion pass a hold set in between.
 *
 * Returns when the row may go. When it goes ONLY because of an override, the audit entry is written here, in the same transaction, so the
 * deletion and its record stand or fall together.
 */
export async function guardDocumentRowDeletion(
  tx: Pick<Prisma.TransactionClient, "document" | "auditLog" | "$queryRaw">,
  input: {
    documentId: string;
    host: { type: HostOwnerType; id: string };
    actorUserId: string | null;
    override?: RetentionOverride;
  },
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ${input.documentId} FOR UPDATE`;
  const retained = await retainedDocumentsAmong(tx, [input.documentId]);
  const [document] = retained;
  if (!document) return;
  if (document.held || !input.override)
    throw new DocumentRetainedException(retained, "A dokumentum", {
      rowDeletion: true,
    });
  await tx.auditLog.create({
    data: {
      userId: input.actorUserId,
      action: RETENTION_OVERRIDE_ACTION,
      entityType: "Document",
      entityId: document.id,
      metadata: {
        hostType: input.host.type,
        hostId: input.host.id,
        fileName: document.fileName,
        retentionClass: document.retentionClass,
        retentionUntil: document.retentionUntil?.toISOString() ?? null,
        reason: input.override.reason,
        actorRole: input.override.actorRole,
      } satisfies Prisma.JsonObject,
    },
  });
}
