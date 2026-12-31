import { Injectable } from "@nestjs/common";

import { prisma, type Prisma } from "@acropora/database";
import type {
  OwnedDocumentOwnerType,
  OwnedDocumentSummary,
} from "@acropora/types";

import { documentedContentType } from "../service-assets/service-assets.repository.js";

/**
 * THE STORE'S OWN DOCUMENTS IN THE DATABASE (task t-20261204-dokumodell-tar, step 2, the shared layer).
 *
 * One `Document` row with its bytes (inline `content`, or a volume `storageKey`), and one `DocumentLink` per owner. The owner's
 * module checks that the owner exists and that the caller may see it; this layer only makes sure that a document is reached
 * THROUGH a link of that owner, so an id from another owner answers "not found".
 *
 * NO BYTES ON THE LIST PATHS (murena 66314): every read here names its columns, so a list or a count never pulls `content` or
 * `thumbnail` off the disk.
 */

export interface OwnedDocumentOwner {
  ownerType: OwnedDocumentOwnerType;
  ownerId: string;
}

export interface NewOwnedDocument {
  id: string;
  role: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  caption: string | null;
  thumbnail: Buffer | null;
  content: Buffer | null;
  storageKey: string | null;
  actorUserId: string;
}

/** What `unlink` did, and what the caller still has to do outside the transaction. */
export type UnlinkResult =
  | { found: false }
  | {
      found: true;
      /** The document went with its last link; its volume file (if any) is the caller's to delete AFTER the commit. */
      documentDeleted: boolean;
      storageKey: string | null;
    };

/**
 * A TEST SEAM, AND ONLY THAT: called inside the unlink transaction after the remaining links are counted and before anything is
 * deleted on that count. The race suite holds one unlink there to let a second operation run into it; with the row lock in place
 * the second one waits (barracuda 66312). Production code never passes it.
 */
export interface UnlinkSeam {
  afterCount?: () => Promise<void>;
}

const SUMMARY_SELECT = {
  role: true,
  createdAt: true,
  document: {
    select: {
      id: true,
      fileName: true,
      contentType: true,
      sizeBytes: true,
      sha256: true,
      caption: true,
    },
  },
} as const;

function toSummary(link: {
  role: string;
  createdAt: Date;
  document: {
    id: string;
    fileName: string;
    contentType: string;
    sizeBytes: number;
    sha256: string | null;
    caption: string | null;
  };
}): OwnedDocumentSummary {
  // an own document always has a hash (CHECK Document_own_has_hash); NULL is possible only on a mirror, which is never listed here
  if (link.document.sha256 === null)
    throw new Error(
      `Document ${link.document.id} has no hash, but it is not a mirror`,
    );
  return {
    id: link.document.id,
    role: link.role,
    fileName: link.document.fileName,
    contentType: documentedContentType(link.document.contentType),
    sizeBytes: link.document.sizeBytes,
    sha256: link.document.sha256,
    caption: link.document.caption,
    createdAt: link.createdAt.toISOString(),
  };
}

/** The document a link names, locked for the rest of the transaction; `null` when it is gone. */
async function lockDocument(
  tx: Prisma.TransactionClient,
  documentId: string,
): Promise<{
  retentionClass: string | null;
  retentionHoldAt: Date | null;
  storageKey: string | null;
} | null> {
  /*
    THE ROW LOCK COMES FIRST, BEFORE ANY LINK IS READ OR WRITTEN (barracuda 66312, murena 66314). Under READ COMMITTED two
    unlinks of the same document do not see each other's uncommitted link delete: each would count the other's link, keep the
    document, and leave it with no link at all. An unlink and a new link would race the same way, and the document could be
    deleted from under the new link (the cascade would take it silently). Every writer of an own document's links takes this
    lock, so they run one after the other, and the second one counts what the first committed.
  */
  const rows = await tx.$queryRaw<
    {
      retentionClass: string | null;
      retentionHoldAt: Date | null;
      storageKey: string | null;
    }[]
  >`SELECT "retentionClass", "retentionHoldAt", "storageKey" FROM "Document" WHERE "id" = ${documentId} AND NOT "mirrored" FOR UPDATE`;
  return rows[0] ?? null;
}

@Injectable()
export class OwnedDocumentsRepository {
  private readonly database = prisma;

  async create(
    owner: OwnedDocumentOwner,
    input: NewOwnedDocument,
  ): Promise<OwnedDocumentSummary> {
    return this.database.$transaction(async (tx) => {
      /*
        THE CLASS COMES FROM THE SAME FUNCTION THE MIRRORS USE (murena's step 3, `document_retention_class_for`), keyed on the
        first owner and role. A pair it does not know gives NULL, which means "not decided, keep": never a silent PERMANENT and
        never a silent expiry.
      */
      const [klass] = await tx.$queryRaw<{ retentionClass: string | null }[]>`
        SELECT "document_retention_class_for"(${owner.ownerType}, ${input.role}) AS "retentionClass"`;
      await tx.document.create({
        data: {
          id: input.id,
          kind: input.contentType.startsWith("image/") ? "PHOTO" : "OTHER",
          fileName: input.fileName,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          caption: input.caption,
          content: input.content ? Uint8Array.from(input.content) : null,
          thumbnail: input.thumbnail ? Uint8Array.from(input.thumbnail) : null,
          storageKey: input.storageKey,
          retentionClass: klass?.retentionClass ?? null,
          createdById: input.actorUserId,
        },
        select: { id: true },
      });
      return toSummary(
        await tx.documentLink.create({
          data: {
            documentId: input.id,
            ownerType: owner.ownerType,
            ownerId: owner.ownerId,
            role: input.role,
          },
          select: SUMMARY_SELECT,
        }),
      );
    });
  }

  async list(owner: OwnedDocumentOwner): Promise<OwnedDocumentSummary[]> {
    const links = await this.database.documentLink.findMany({
      where: { ownerType: owner.ownerType, ownerId: owner.ownerId },
      orderBy: { createdAt: "asc" },
      select: SUMMARY_SELECT,
    });
    return links.map(toSummary);
  }

  /**
   * THE DOCUMENTS OF SEVERAL OWNERS OF ONE TYPE IN ONE READ (a sourcing request's items, beszerzes-kep): each summary says whose it is.
   * A document linked to two of them appears once for each.
   */
  async listMany(
    ownerType: OwnedDocumentOwnerType,
    ownerIds: readonly string[],
  ): Promise<(OwnedDocumentSummary & { ownerId: string })[]> {
    if (!ownerIds.length) return [];
    const links = await this.database.documentLink.findMany({
      where: { ownerType, ownerId: { in: [...ownerIds] } },
      orderBy: [{ createdAt: "asc" }, { documentId: "asc" }],
      select: { ...SUMMARY_SELECT, ownerId: true },
    });
    return links.map((link) => ({ ...toSummary(link), ownerId: link.ownerId }));
  }

  /** The bytes of a document reached through this owner's link, or `null` (no such link: "not found", not "forbidden"). */
  async content(owner: OwnedDocumentOwner, documentId: string) {
    return this.database.document.findFirst({
      where: {
        id: documentId,
        mirrored: false,
        links: { some: { ownerType: owner.ownerType, ownerId: owner.ownerId } },
      },
      select: {
        id: true,
        fileName: true,
        contentType: true,
        content: true,
        storageKey: true,
      },
    });
  }

  async thumbnail(owner: OwnedDocumentOwner, documentId: string) {
    const row = await this.database.document.findFirst({
      where: {
        id: documentId,
        mirrored: false,
        links: { some: { ownerType: owner.ownerType, ownerId: owner.ownerId } },
      },
      select: { fileName: true, thumbnail: true },
    });
    return row?.thumbnail
      ? { fileName: row.fileName, thumbnail: row.thumbnail }
      : null;
  }

  /** Returns how many documents changed: 0 when this owner has no such document. */
  async setCaption(
    owner: OwnedDocumentOwner,
    documentId: string,
    caption: string | null,
  ): Promise<number> {
    const result = await this.database.document.updateMany({
      where: {
        id: documentId,
        mirrored: false,
        links: { some: { ownerType: owner.ownerType, ownerId: owner.ownerId } },
      },
      data: { caption },
    });
    return result.count;
  }

  /**
   * ANOTHER OWNER FOR AN EXISTING OWN DOCUMENT (an ICP result for the aquarium and the partner). `false` when the document is
   * gone or is a mirror (a mirror takes no other owner: its bytes die with its original row). Linking twice to the same owner is
   * a no-op, not an error.
   */
  async link(
    owner: OwnedDocumentOwner,
    documentId: string,
    role: string,
  ): Promise<boolean> {
    return this.database.$transaction(async (tx) => {
      if (!(await lockDocument(tx, documentId))) return false;
      await tx.documentLink.upsert({
        where: {
          documentId_ownerType_ownerId: {
            documentId,
            ownerType: owner.ownerType,
            ownerId: owner.ownerId,
          },
        },
        create: {
          documentId,
          ownerType: owner.ownerType,
          ownerId: owner.ownerId,
          role,
        },
        update: {},
        select: { documentId: true },
      });
      return true;
    });
  }

  /**
   * THIS OWNER LETS GO OF THE DOCUMENT. The link always goes. The DOCUMENT goes with its last link only when its class lives
   * with its owner (`HOST_LIFETIME`) and no hold is on it (barracuda 66312). With any other class, NULL ("not decided") included,
   * or with a hold, the document stays without an owner, and murena's cleanup decides about it later: a last unlink must not be
   * a way around the retention class.
   */
  async unlink(
    owner: OwnedDocumentOwner,
    documentId: string,
    seam: UnlinkSeam = {},
    /**
     * WORK THAT MUST HAPPEN IN THE SAME TRANSACTION as the unlink (the owner's own rows that hang on this link, e.g. an aquarium's ICP
     * values read from the document): they go with the link, never later, and a failure here rolls the unlink back.
     */
    inTransaction?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<UnlinkResult> {
    return this.database.$transaction(async (tx) => {
      const document = await lockDocument(tx, documentId);
      if (!document) return { found: false } as const;
      const removed = await tx.documentLink.deleteMany({
        where: {
          documentId,
          ownerType: owner.ownerType,
          ownerId: owner.ownerId,
        },
      });
      if (removed.count === 0) return { found: false } as const;
      await inTransaction?.(tx);
      const remaining = await tx.documentLink.count({ where: { documentId } });
      await seam.afterCount?.();
      const goes =
        remaining === 0 &&
        document.retentionClass === "HOST_LIFETIME" &&
        document.retentionHoldAt === null;
      if (goes)
        await tx.document.delete({
          where: { id: documentId },
          select: { id: true },
        });
      return {
        found: true,
        documentDeleted: goes,
        storageKey: document.storageKey,
      } as const;
    });
  }
}
