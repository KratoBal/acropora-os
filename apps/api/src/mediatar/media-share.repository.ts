import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";

/** One link row with the two names the screen shows (who made it, who revoked it). */
export interface MediaShareRow {
  id: string;
  immichLinkId: string;
  immichKey: string;
  assetIds: string[];
  albumId: string | null;
  albumName: string | null;
  /** The collection a picture link was made from (a snapshot), and its name then. */
  collectionId: string | null;
  collectionName: string | null;
  liveAlbumAcknowledged: boolean;
  expiresAt: Date;
  allowDownload: boolean;
  hasPassword: boolean;
  description: string | null;
  createdAt: Date;
  createdByName: string | null;
  revokedAt: Date | null;
  revokedByName: string | null;
}

const INCLUDE = {
  createdBy: { select: { displayName: true } },
  revokedBy: { select: { displayName: true } },
} as const;

const LIST_LIMIT = 100;

/** Which links a list wants: the ones that name a picture, and/or the picture links or the album links only. */
export interface ShareListFilter {
  assetId?: string;
  kind?: "ASSETS" | "ALBUM";
}

/**
 * THE DATABASE SIDE OF THE SHARE LINKS. Every making and every revoking writes its log row in the SAME transaction as the link row: a link
 * without its log line, or a log line for a link that was not recorded, cannot exist. The log rows are only ever added.
 */
@Injectable()
export class MediaShareRepository {
  async create(input: {
    immichLinkId: string;
    immichKey: string;
    assetIds: string[];
    albumId: string | null;
    albumName: string | null;
    /** Set when the link was made from a collection: its id and its name now (the name is copied). */
    collectionId?: string | null;
    collectionName?: string | null;
    /** True when the sender acknowledged that an album link shows the album as it is while the link lives (required for an album link). */
    liveAlbumAcknowledged: boolean;
    expiresAt: Date;
    allowDownload: boolean;
    hasPassword: boolean;
    description: string | null;
    createdById: string;
  }): Promise<MediaShareRow> {
    const made = await prisma.$transaction(async (tx) => {
      const link = await tx.mediaShareLink.create({
        data: input,
        include: INCLUDE,
      });
      await tx.mediaShareEvent.create({
        data: {
          linkId: link.id,
          kind: "CREATED",
          actorId: input.createdById,
          assetIds: input.assetIds,
          albumId: input.albumId,
          albumName: input.albumName,
          collectionId: input.collectionId ?? null,
          collectionName: input.collectionName ?? null,
          liveAlbumAcknowledged: input.liveAlbumAcknowledged,
          expiresAt: input.expiresAt,
        },
      });
      return link;
    });
    return toRow(made);
  }

  async find(id: string): Promise<MediaShareRow | null> {
    const row = await prisma.mediaShareLink.findUnique({
      where: { id },
      include: INCLUDE,
    });
    return row ? toRow(row) : null;
  }

  /**
   * The links OS made, newest first; with `assetId` only those that name that picture, with `kind` only the picture links (`ASSETS`) or
   * only the album links (`ALBUM`).
   */
  async list(filter: ShareListFilter = {}): Promise<MediaShareRow[]> {
    const where: Prisma.MediaShareLinkWhereInput = {};
    if (filter.assetId) where.assetIds = { has: filter.assetId };
    if (filter.kind === "ALBUM") where.albumId = { not: null };
    if (filter.kind === "ASSETS") where.albumId = null;
    const rows = await prisma.mediaShareLink.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: LIST_LIMIT,
      include: INCLUDE,
    });
    return rows.map(toRow);
  }

  /**
   * How many LIVE links (not revoked, not expired) made from each collection name this picture (card 93949ded): what the collection
   * section of an open picture says when the picture was taken out of a collection that was shared. A count by collection id, no address.
   */
  async liveCollectionLinkCounts(
    assetId: string,
    at: Date = new Date(),
  ): Promise<Map<string, number>> {
    const groups = await prisma.mediaShareLink.groupBy({
      by: ["collectionId"],
      where: {
        assetIds: { has: assetId },
        collectionId: { not: null },
        revokedAt: null,
        expiresAt: { gt: at },
      },
      _count: { _all: true },
    });
    return new Map(
      groups.flatMap((group) =>
        group.collectionId ? [[group.collectionId, group._count._all]] : [],
      ),
    );
  }

  /**
   * Marks the link revoked and writes the log line, once: a link that is already revoked is returned as it is, with no second line (the
   * `updateMany` condition `revokedAt: null` is the guard, so two revokes at once make one log line).
   */
  async markRevoked(
    id: string,
    actorId: string,
  ): Promise<MediaShareRow | null> {
    const at = new Date();
    await prisma.$transaction(async (tx) => {
      const done = await tx.mediaShareLink.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: at, revokedById: actorId },
      });
      if (done.count === 0) return;
      const link = await tx.mediaShareLink.findUniqueOrThrow({ where: { id } });
      await tx.mediaShareEvent.create({
        data: {
          linkId: id,
          kind: "REVOKED",
          actorId,
          at,
          assetIds: link.assetIds,
          albumId: link.albumId,
          albumName: link.albumName,
          collectionId: link.collectionId,
          collectionName: link.collectionName,
          expiresAt: link.expiresAt,
        },
      });
    });
    return this.find(id);
  }
}

function toRow(
  row: Prisma.MediaShareLinkGetPayload<{ include: typeof INCLUDE }>,
): MediaShareRow {
  return {
    id: row.id,
    immichLinkId: row.immichLinkId,
    immichKey: row.immichKey,
    assetIds: row.assetIds,
    albumId: row.albumId,
    albumName: row.albumName,
    collectionId: row.collectionId,
    collectionName: row.collectionName,
    liveAlbumAcknowledged: row.liveAlbumAcknowledged,
    expiresAt: row.expiresAt,
    allowDownload: row.allowDownload,
    hasPassword: row.hasPassword,
    description: row.description,
    createdAt: row.createdAt,
    createdByName: row.createdBy?.displayName ?? null,
    revokedAt: row.revokedAt,
    revokedByName: row.revokedBy?.displayName ?? null,
  };
}
