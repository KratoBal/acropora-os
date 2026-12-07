import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";

/** One link row with the two names the screen shows (who made it, who revoked it). */
export interface MediaShareRow {
  id: string;
  immichLinkId: string;
  immichKey: string;
  assetIds: string[];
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

  /** The links OS made, newest first; with `assetId` only those that name that picture. */
  async list(assetId?: string): Promise<MediaShareRow[]> {
    const rows = await prisma.mediaShareLink.findMany({
      where: assetId ? { assetIds: { has: assetId } } : {},
      orderBy: { createdAt: "desc" },
      take: LIST_LIMIT,
      include: INCLUDE,
    });
    return rows.map(toRow);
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
