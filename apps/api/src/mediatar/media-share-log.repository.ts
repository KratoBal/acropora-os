import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";
import type { MediaShareEventKind } from "@acropora/types";

/** One log row with the link's present state and the two names (the actor's, the revoker's). Nothing of the link's address. */
export interface MediaShareLogRow {
  id: string;
  kind: MediaShareEventKind;
  at: Date;
  actorId: string | null;
  actorName: string | null;
  linkId: string;
  assetIds: string[];
  albumId: string | null;
  albumName: string | null;
  collectionId: string | null;
  collectionName: string | null;
  liveAlbumAcknowledged: boolean;
  expiresAt: Date | null;
  link: {
    expiresAt: Date;
    revokedAt: Date | null;
    revokedByName: string | null;
    allowDownload: boolean;
    hasPassword: boolean;
    description: string | null;
  };
}

export interface MediaShareLogFilter {
  linkId?: string;
  assetId?: string;
  albumId?: string;
  actorId?: string;
  kind?: MediaShareEventKind;
  from?: Date;
  to?: Date;
}

/**
 * THE LOG, READ (mediatar-megosztas-naplo). Only reads `MediaShareEvent` (the share service writes it); the link is joined for its present
 * state. The select names the fields one by one: the link's `immichKey` (the secret part of its address) is never read here.
 */
@Injectable()
export class MediaShareLogRepository {
  async page(
    filter: MediaShareLogFilter,
    page: number,
    size: number,
  ): Promise<{ rows: MediaShareLogRow[]; total: number }> {
    const where: Prisma.MediaShareEventWhereInput = {};
    if (filter.linkId) where.linkId = filter.linkId;
    if (filter.assetId) where.assetIds = { has: filter.assetId };
    if (filter.albumId) where.albumId = filter.albumId;
    if (filter.actorId) where.actorId = filter.actorId;
    if (filter.kind) where.kind = filter.kind;
    if (filter.from || filter.to)
      where.at = {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lt: filter.to } : {}),
      };
    const [found, total] = await Promise.all([
      prisma.mediaShareEvent.findMany({
        where,
        orderBy: [{ at: "desc" }, { id: "desc" }],
        skip: (page - 1) * size,
        take: size,
        select: {
          id: true,
          kind: true,
          at: true,
          actorId: true,
          assetIds: true,
          albumId: true,
          albumName: true,
          collectionId: true,
          collectionName: true,
          liveAlbumAcknowledged: true,
          expiresAt: true,
          linkId: true,
          actor: { select: { displayName: true } },
          link: {
            select: {
              expiresAt: true,
              revokedAt: true,
              allowDownload: true,
              hasPassword: true,
              description: true,
              revokedBy: { select: { displayName: true } },
            },
          },
        },
      }),
      prisma.mediaShareEvent.count({ where }),
    ]);
    return {
      rows: found.map((r) => ({
        id: r.id,
        kind: r.kind,
        at: r.at,
        actorId: r.actorId,
        actorName: r.actor?.displayName ?? null,
        linkId: r.linkId,
        assetIds: r.assetIds,
        albumId: r.albumId,
        albumName: r.albumName,
        collectionId: r.collectionId,
        collectionName: r.collectionName,
        liveAlbumAcknowledged: r.liveAlbumAcknowledged,
        expiresAt: r.expiresAt,
        link: {
          expiresAt: r.link.expiresAt,
          revokedAt: r.link.revokedAt,
          revokedByName: r.link.revokedBy?.displayName ?? null,
          allowDownload: r.link.allowDownload,
          hasPassword: r.link.hasPassword,
          description: r.link.description,
        },
      })),
      total,
    };
  }

  /** Everyone who appears in the log as an actor, by name: the screen's filter. A removed account is not listed (its rows stay). */
  async actors(): Promise<{ id: string; name: string | null }[]> {
    const ids = await prisma.mediaShareEvent.findMany({
      where: { actorId: { not: null } },
      select: { actorId: true },
      distinct: ["actorId"],
    });
    const users = await prisma.user.findMany({
      where: { id: { in: ids.map((r) => r.actorId as string) } },
      select: { id: true, displayName: true },
      orderBy: { displayName: "asc" },
    });
    return users.map((u) => ({ id: u.id, name: u.displayName }));
  }
}
