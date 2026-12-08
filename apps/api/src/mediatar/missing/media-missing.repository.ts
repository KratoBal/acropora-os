import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** One picture the library answered not_found for (`MediaAssetMissing`). */
export interface MissingRow {
  assetId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  seenCount: number;
}

/** What the OS keeps of one picture, table by table: what a cleanup would delete, orphan or keep. */
export interface MissingDetail {
  assetId: string;
  fact: boolean;
  aiTags: number;
  humanTags: string[];
  runs: number;
  links: { subjectType: string; subjectId: string }[];
}

/** How many album rows are written in one call. */
const ALBUM_SEEN_CHUNK = 1000;

/**
 * THE DATABASE SIDE OF THE MISSING-PICTURE CLEANUP (task os-mediatar-eltunt-kepek, PR 2). It reads `MediaAssetMissing` and what the OS keeps
 * of a picture, and writes only `MediaAssetAlbumSeen` (where a picture was last seen). Nothing here deletes.
 */
@Injectable()
export class MediaMissingRepository {
  /**
   * The pictures an album's list named in this dry run: a new pair is added, a known one gets this moment. Written through the Prisma
   * client, so the moment is stored in UTC like every Prisma date.
   */
  async recordAlbumSeen(
    albumId: string,
    assetIds: readonly string[],
    at: Date,
  ): Promise<void> {
    const ids = [...new Set(assetIds)];
    for (let i = 0; i < ids.length; i += ALBUM_SEEN_CHUNK) {
      const chunk = ids.slice(i, i + ALBUM_SEEN_CHUNK);
      await prisma.$transaction([
        prisma.mediaAssetAlbumSeen.createMany({
          data: chunk.map((assetId) => ({ assetId, albumId, seenAt: at })),
          skipDuplicates: true,
        }),
        prisma.mediaAssetAlbumSeen.updateMany({
          where: { albumId, assetId: { in: chunk } },
          data: { seenAt: at },
        }),
      ]);
    }
  }

  /** The missing pictures last asked before `before`, oldest first, at most `limit`: the dry run asks the library of them again. */
  missingToReprobe(before: Date, limit: number): Promise<MissingRow[]> {
    return prisma.mediaAssetMissing.findMany({
      where: { lastSeenAt: { lt: before } },
      orderBy: [{ lastSeenAt: "asc" }, { assetId: "asc" }],
      take: limit,
      select: {
        assetId: true,
        firstSeenAt: true,
        lastSeenAt: true,
        seenCount: true,
      },
    });
  }

  /** Every missing picture, oldest first sighting first, at most `limit`. */
  missing(limit: number): Promise<MissingRow[]> {
    return prisma.mediaAssetMissing.findMany({
      orderBy: [{ firstSeenAt: "asc" }, { assetId: "asc" }],
      take: limit,
      select: {
        assetId: true,
        firstSeenAt: true,
        lastSeenAt: true,
        seenCount: true,
      },
    });
  }

  /** Each picture's album of its latest sighting (a tie: the smaller album id), by picture; a picture never seen in an album is absent. */
  async lastAlbums(assetIds: readonly string[]): Promise<Map<string, string>> {
    if (assetIds.length === 0) return new Map();
    const rows = await prisma.mediaAssetAlbumSeen.findMany({
      where: { assetId: { in: [...assetIds] } },
      orderBy: [{ seenAt: "desc" }, { albumId: "asc" }],
      select: { assetId: true, albumId: true },
    });
    const last = new Map<string, string>();
    for (const row of rows)
      if (!last.has(row.assetId)) last.set(row.assetId, row.albumId);
    return last;
  }

  /** What the OS keeps of these pictures, table by table, in the order asked. */
  async details(assetIds: readonly string[]): Promise<MissingDetail[]> {
    const ids = [...assetIds];
    if (ids.length === 0) return [];
    const [facts, tags, runs, links] = await Promise.all([
      prisma.mediaAssetFact.findMany({
        where: { assetId: { in: ids } },
        select: { assetId: true },
      }),
      prisma.mediaAssetTag.findMany({
        where: { assetId: { in: ids } },
        orderBy: [{ kind: "asc" }, { key: "asc" }],
        select: { assetId: true, kind: true, key: true, source: true },
      }),
      prisma.mediaTaggingRun.findMany({
        where: { assetId: { in: ids } },
        select: { assetId: true },
      }),
      prisma.mediaLink.findMany({
        where: { assetId: { in: ids } },
        orderBy: [{ subjectType: "asc" }, { subjectId: "asc" }],
        select: { assetId: true, subjectType: true, subjectId: true },
      }),
    ]);
    return ids.map((assetId) => ({
      assetId,
      fact: facts.some((f) => f.assetId === assetId),
      aiTags: tags.filter((t) => t.assetId === assetId && t.source === "AI")
        .length,
      humanTags: tags
        .filter((t) => t.assetId === assetId && t.source === "HUMAN")
        .map((t) => `${t.kind}:${t.key}`),
      runs: runs.filter((r) => r.assetId === assetId).length,
      links: links
        .filter((l) => l.assetId === assetId)
        .map(({ subjectType, subjectId }) => ({ subjectType, subjectId })),
    }));
  }
}
