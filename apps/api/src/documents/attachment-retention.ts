import type { Prisma, prisma } from "@acropora/database";

import { thumbnailDocumentId } from "../messages/messages.rules.js";
import { storageKeyFor } from "../service-assets/document-store/document-storage-key.js";
import type {
  DocumentKey,
  DocumentStore,
} from "../service-assets/document-store/document-store.js";

/**
 * THE TWO ATTACHMENT KINDS OUTSIDE THE SHARED STORE, AND THEIR EXPIRY (task t-20261205-dokumodell-torlo, the "c2" slice B; Balázs's
 * decision of 2026-12-05 07:20:54 UTC, Eldöntendő thread, msg 1578672499582050316, memory 3007):
 *
 *   a decided service draft's attachment   90 days from the decision (`ServiceTicketDraft.decidedAt`; only ACCEPTED or REJECTED:
 *                                          a pending draft is still being looked at). An accepted draft's attachments were copied
 *                                          onto the ticket when it was accepted, so the ticket keeps its own copy.
 *   an internal chat attachment            180 days from the upload (`createdAt`); only a SENT one (an unsent upload is the orphan
 *                                          sweep's, after 24 hours) and only in an INTERNAL conversation (a partner conversation's
 *                                          attachment is not "internal chat").
 *
 * They are not `Document` rows, so the shared store's cleanup (`document-retention-cleanup.ts`) does not see them; the same command
 * runs these two sources, behind the same switch. The rules are the same as there:
 *
 *   - the decision is taken again UNDER A ROW LOCK (the attachment and its draft or conversation), so a draft reopened or a row
 *     already expired in between is left alone;
 *   - THE ROW STAYS, with `expiredAt`: a message whose only content was the file would otherwise be an empty bubble, and a draft would
 *     not show that it had one. The draft attachment's bytes (in the row) go in the same update; the chat file (on the volume) goes
 *     after the commit, its thumbnail with it;
 *   - an AuditLog row in the same transaction;
 *   - a chat attachment is not expired when the volume is off: its file would stay behind on a volume the run cannot reach.
 *
 * Business rules checked (barracuda on #3218): a forwarded message got its own copy of the bytes (`messages.service.ts`, forward),
 * so expiring the original leaves the forward whole; forwarding an expired attachment answers 410. The shared-files gallery leaves
 * expired rows out. The draft acceptance only takes pending drafts, whose attachments never expire.
 */

export const DRAFT_ATTACHMENT_DAYS = 90;
export const CHAT_ATTACHMENT_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

type Db = Pick<typeof prisma, "$transaction"> & {
  serviceDraftAttachment: Pick<
    typeof prisma.serviceDraftAttachment,
    "findMany"
  >;
  messageAttachment: Pick<typeof prisma.messageAttachment, "findMany">;
};
type Tx = Prisma.TransactionClient;

export interface AttachmentCandidate {
  source: "draft" | "chat";
  id: string;
  sizeBytes: number;
  /** The day the clock started (the draft's decision, the chat upload). */
  since: Date;
}

const cutoff = (now: Date, days: number) =>
  new Date(now.getTime() - days * DAY_MS);

/** Every attachment whose clock has run out and that is not marked yet. Reads only. */
export async function expiredAttachmentCandidates(
  db: Db,
  now: Date,
): Promise<AttachmentCandidate[]> {
  const drafts = await db.serviceDraftAttachment.findMany({
    where: {
      expiredAt: null,
      draft: {
        status: { in: ["ACCEPTED", "REJECTED"] },
        decidedAt: { lte: cutoff(now, DRAFT_ATTACHMENT_DAYS) },
      },
    },
    select: {
      id: true,
      sizeBytes: true,
      draft: { select: { decidedAt: true } },
    },
    orderBy: { id: "asc" },
  });
  const chats = await db.messageAttachment.findMany({
    where: {
      expiredAt: null,
      messageId: { not: null },
      createdAt: { lte: cutoff(now, CHAT_ATTACHMENT_DAYS) },
      conversation: { audience: "INTERNAL" },
    },
    select: { id: true, sizeBytes: true, createdAt: true },
    orderBy: { id: "asc" },
  });
  return [
    ...drafts.map((row) => ({
      source: "draft" as const,
      id: row.id,
      sizeBytes: row.sizeBytes,
      since: row.draft.decidedAt!,
    })),
    ...chats.map((row) => ({
      source: "chat" as const,
      id: row.id,
      sizeBytes: row.sizeBytes,
      since: row.createdAt,
    })),
  ];
}

export type ExpiryOutcome =
  | { outcome: "expired"; files: DocumentKey[] }
  | { outcome: "kept"; reason: string };

/** ONE DRAFT ATTACHMENT, IN ONE TRANSACTION: lock it and its draft, decide again, drop the bytes, mark, audit. */
async function expireDraftAttachment(
  tx: Tx,
  id: string,
  now: Date,
): Promise<ExpiryOutcome> {
  const rows = await tx.$queryRaw<
    {
      expiredAt: Date | null;
      status: string;
      decidedAt: Date | null;
      draftId: string;
      sizeBytes: number;
    }[]
  >`SELECT a."expiredAt", d."status"::text AS "status", d."decidedAt", d."id" AS "draftId", a."sizeBytes"
    FROM "ServiceDraftAttachment" a JOIN "ServiceTicketDraft" d ON d."id" = a."draftId"
    WHERE a."id" = ${id} FOR UPDATE OF a, d`;
  const row = rows[0];
  if (!row) return { outcome: "kept", reason: "a sor azota eltunt" };
  if (row.expiredAt)
    return { outcome: "kept", reason: "mar lejartnak jelolve" };
  if (row.status !== "ACCEPTED" && row.status !== "REJECTED")
    return {
      outcome: "kept",
      reason: `a piszkozat allapota azota ${row.status}`,
    };
  if (!row.decidedAt || row.decidedAt > cutoff(now, DRAFT_ATTACHMENT_DAYS))
    return {
      outcome: "kept",
      reason: "a dontes ota meg nem telt el 90 nap",
    };
  await tx.serviceDraftAttachment.update({
    where: { id },
    data: { content: null, expiredAt: now },
    select: { id: true },
  });
  await tx.auditLog.create({
    data: {
      userId: null,
      action: "service-draft.attachment-expired",
      entityType: "ServiceDraftAttachment",
      entityId: id,
      metadata: {
        draftId: row.draftId,
        draftStatus: row.status,
        decidedAt: row.decidedAt.toISOString(),
        days: DRAFT_ATTACHMENT_DAYS,
        sizeBytes: row.sizeBytes,
      },
    },
    select: { id: true },
  });
  return { outcome: "expired", files: [] };
}

/** ONE CHAT ATTACHMENT, IN ONE TRANSACTION: lock it, decide again, mark, audit. The files are the caller's, after the commit. */
async function expireChatAttachment(
  tx: Tx,
  id: string,
  now: Date,
  volumeEnabled: boolean,
): Promise<ExpiryOutcome> {
  const rows = await tx.$queryRaw<
    {
      expiredAt: Date | null;
      messageId: string | null;
      createdAt: Date;
      conversationId: string;
      thumbnailKey: string | null;
      storageKey: string;
      audience: string;
      sizeBytes: number;
    }[]
  >`SELECT a."expiredAt", a."messageId", a."createdAt", a."conversationId", a."thumbnailKey", a."storageKey", a."sizeBytes",
      c."audience"::text AS "audience"
    FROM "MessageAttachment" a JOIN "Conversation" c ON c."id" = a."conversationId"
    WHERE a."id" = ${id} FOR UPDATE OF a`;
  const row = rows[0];
  if (!row) return { outcome: "kept", reason: "a sor azota eltunt" };
  if (row.expiredAt)
    return { outcome: "kept", reason: "mar lejartnak jelolve" };
  if (row.messageId === null)
    return {
      outcome: "kept",
      reason: "nincs elkuldve (a 24 oras takarito dolga)",
    };
  if (row.audience !== "INTERNAL")
    return { outcome: "kept", reason: "partneres beszelgetes, nem belso chat" };
  if (row.createdAt > cutoff(now, CHAT_ATTACHMENT_DAYS))
    return {
      outcome: "kept",
      reason: "a feltoltes ota meg nem telt el 180 nap",
    };
  const file: DocumentKey = {
    owner: "message",
    ownerId: row.conversationId,
    documentId: id,
  };
  if (storageKeyFor(file) !== row.storageKey)
    return {
      outcome: "kept",
      reason: `a taroloi kulcs (${row.storageKey}) nem a mai elrendezes szerint all: a fajl helye ismeretlen`,
    };
  if (!volumeEnabled)
    return {
      outcome: "kept",
      reason:
        "a fajl a taroloban van, de a tarolo nincs bekapcsolva (DOCUMENT_STORE_ROOT): nem jeloljuk lejartnak a fajl nelkul",
    };
  await tx.messageAttachment.update({
    where: { id },
    data: { expiredAt: now },
    select: { id: true },
  });
  await tx.auditLog.create({
    data: {
      userId: null,
      action: "message.attachment-expired",
      entityType: "MessageAttachment",
      entityId: id,
      metadata: {
        conversationId: row.conversationId,
        uploadedAt: row.createdAt.toISOString(),
        days: CHAT_ATTACHMENT_DAYS,
        sizeBytes: row.sizeBytes,
      },
    },
    select: { id: true },
  });
  const files = [file];
  if (row.thumbnailKey)
    files.push({ ...file, documentId: thumbnailDocumentId(id) });
  return { outcome: "expired", files };
}

export interface AttachmentRunResult {
  candidates: AttachmentCandidate[];
  expired: number;
  kept: number;
  failed: number;
  orphaned: number;
  lines: string[];
}

/** The lines a dry run prints for these two sources: counts and ids, never a file name (it may hold a person's name). */
export function describeAttachmentCandidates(
  candidates: readonly AttachmentCandidate[],
): string[] {
  const drafts = candidates.filter((c) => c.source === "draft");
  const chats = candidates.filter((c) => c.source === "chat");
  return [
    `piszkozat-melleklet, ${DRAFT_ATTACHMENT_DAYS} napnal regebben lezart piszkozat: ${drafts.length}`,
    `belso chat-csatolmany, ${CHAT_ATTACHMENT_DAYS} napnal regebbi: ${chats.length}`,
    ...candidates.map(
      (c) =>
        `  LEJARNA ${c.source === "draft" ? "piszkozat" : "chat"} ${c.id} (${c.sizeBytes} bajt, ota: ${c.since.toISOString()})`,
    ),
  ];
}

/**
 * THE APPLY RUN over these two sources: each candidate in its own transaction, the chat files after it. One attachment's failure
 * is that attachment's: the run goes on, and the line names it.
 */
export async function applyAttachmentRetention(
  candidates: readonly AttachmentCandidate[],
  deps: {
    db: Pick<typeof prisma, "$transaction">;
    store: DocumentStore;
    volumeEnabled: boolean;
    now: Date;
  },
): Promise<AttachmentRunResult> {
  const result: AttachmentRunResult = {
    candidates: [...candidates],
    expired: 0,
    kept: 0,
    failed: 0,
    orphaned: 0,
    lines: [],
  };
  for (const candidate of candidates) {
    const label = candidate.source === "draft" ? "piszkozat" : "chat";
    let outcome: ExpiryOutcome;
    try {
      outcome = await deps.db.$transaction((tx) =>
        candidate.source === "draft"
          ? expireDraftAttachment(tx, candidate.id, deps.now)
          : expireChatAttachment(
              tx,
              candidate.id,
              deps.now,
              deps.volumeEnabled,
            ),
      );
    } catch (cause) {
      result.failed += 1;
      result.lines.push(
        `  HIBA      ${label} ${candidate.id}: ${String(cause)}`,
      );
      continue;
    }
    if (outcome.outcome === "kept") {
      result.kept += 1;
      result.lines.push(
        `  MARAD     ${label} ${candidate.id}: ${outcome.reason}`,
      );
      continue;
    }
    result.expired += 1;
    let lost = false;
    for (const file of outcome.files)
      if (!(await deps.store.delete(file).catch(() => false))) lost = true;
    if (lost) {
      result.orphaned += 1;
      result.lines.push(
        `  ARVA      ${label} ${candidate.id}: lejartnak jelolve, de a fajl torlese nem sikerult vagy mar nem volt meg; a tarolo-egyezteto mutatja`,
      );
    } else
      result.lines.push(
        `  LEJART    ${label} ${candidate.id}${outcome.files.length ? `, fajl ${outcome.files.map(storageKeyFor).join(", ")}` : ", bajtok a sorbol"}`,
      );
  }
  return result;
}
