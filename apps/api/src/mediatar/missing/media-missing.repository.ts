import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** One picture the library answered not_found for (`MediaAssetMissing`). */
export interface MissingRow {
  assetId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  seenCount: number;
  cleanedAt: Date | null;
}

/** What one cleanup did, table by table. */
export interface CleanupCounts {
  facts: number;
  aiTags: number;
  runs: number;
  humanTags: number;
  rejectedAiTags: number;
  links: number;
}

/** The audit action of one cleanup: one row a cleanup, its plan hash as the entity, the pictures and the counts in the metadata. */
export const MEDIA_MISSING_CLEANUP_AUDIT_ACTION = "MEDIATAR_MISSING_CLEANUP";

/** What the OS keeps of one picture, table by table: what a cleanup would delete, orphan or keep. */
export interface MissingDetail {
  assetId: string;
  fact: boolean;
  /** The AI's tags nobody turned down: they come back with a new run. */
  aiTags: number;
  humanTags: string[];
  /** The AI's tags a person turned down (kind:key): a person's decision, kept like a person's tag (barracuda on #3329). */
  rejectedAiTags: string[];
  runs: number;
  /**
   * Of the runs, the ones a person ran as a comparison (`apply: false`: answered, recorded, not written as tags; a DONE run is
   * `applied: false` only then). Measurement data, not rebuildable: the stage's species measurement album holds 60 such runs
   * (nautilus 69671). The cleanup never deletes them (acrobot 69674): the plan shows them, and `runs` less these is what would go.
   */
  measurementRuns: number;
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
   * Every picture the OS holds a row of (a tag, a tagging run, a fact, a link) that is not among the missing ones yet, unordered (task
   * os-mediatar-arva-cimkek, acrobot 69651): the dry run asks the ones no album showed, so a picture that went before any album was ever
   * read gets its first sighting. One read; a few thousand ids at most (a fact is written only for a picture a search touched).
   */
  async withRowsNotMissing(): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ assetId: string }[]>`
      SELECT "assetId" FROM "MediaAssetTag"
      UNION SELECT "assetId" FROM "MediaTaggingRun"
      UNION SELECT "assetId" FROM "MediaAssetFact"
      UNION SELECT "assetId" FROM "MediaLink"
      EXCEPT SELECT "assetId" FROM "MediaAssetMissing"`;
    return rows.map((row) => row.assetId);
  }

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
        cleanedAt: true,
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
        cleanedAt: true,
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

  /**
   * THE CLEANUP OF REVIEWED CANDIDATES (PR 2b), in one transaction: what comes back on its own is deleted (the facts, the AI's tags nobody
   * turned down, the tagging runs); a person's tags, the AI's tags a person turned down, and the links are only marked orphaned (`orphanedAt`), to be restored when the picture returns; the
   * missing row stays, marked cleaned, so the picture keeps being asked. One audit row names the plan, the pictures and the counts.
   */
  async clean(
    assetIds: readonly string[],
    at: Date,
    audit: { userId: string; planHash: string },
  ): Promise<CleanupCounts> {
    const ids = [...new Set(assetIds)].sort();
    // one transaction with the audit row: a cleanup is never done without its record, nor recorded without being done
    return prisma.$transaction(async (tx) => {
      const facts = await tx.mediaAssetFact.deleteMany({
        where: { assetId: { in: ids } },
      });
      // only the AI's tags nobody turned down: a turned-down one is a person's "this is not it", and it keeps a rerun from saying it again
      const aiTags = await tx.mediaAssetTag.deleteMany({
        where: { assetId: { in: ids }, source: "AI", rejectedAt: null },
      });
      // a measurement run (DONE, applied: false: a person's comparison, paid for and not rebuildable) stays, on either path
      const runs = await tx.mediaTaggingRun.deleteMany({
        where: {
          assetId: { in: ids },
          NOT: { status: "DONE", applied: false },
        },
      });
      const humanTags = await tx.mediaAssetTag.updateMany({
        where: { assetId: { in: ids }, source: "HUMAN", orphanedAt: null },
        data: { orphanedAt: at },
      });
      const rejectedAiTags = await tx.mediaAssetTag.updateMany({
        where: {
          assetId: { in: ids },
          source: "AI",
          rejectedAt: { not: null },
          orphanedAt: null,
        },
        data: { orphanedAt: at },
      });
      const links = await tx.mediaLink.updateMany({
        where: { assetId: { in: ids }, orphanedAt: null },
        data: { orphanedAt: at },
      });
      await tx.mediaAssetMissing.updateMany({
        where: { assetId: { in: ids }, cleanedAt: null },
        data: { cleanedAt: at },
      });
      const counts: CleanupCounts = {
        facts: facts.count,
        aiTags: aiTags.count,
        runs: runs.count,
        humanTags: humanTags.count,
        rejectedAiTags: rejectedAiTags.count,
        links: links.count,
      };
      await tx.auditLog.create({
        data: {
          userId: audit.userId,
          action: MEDIA_MISSING_CLEANUP_AUDIT_ACTION,
          entityType: "MediaAssetMissing",
          entityId: audit.planHash,
          metadata: { assetIds: ids, ...counts },
        },
      });
      return counts;
    });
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
        select: {
          assetId: true,
          kind: true,
          key: true,
          source: true,
          rejectedAt: true,
        },
      }),
      prisma.mediaTaggingRun.findMany({
        where: { assetId: { in: ids } },
        select: { assetId: true, status: true, applied: true },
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
      aiTags: tags.filter(
        (t) =>
          t.assetId === assetId && t.source === "AI" && t.rejectedAt === null,
      ).length,
      humanTags: tags
        .filter((t) => t.assetId === assetId && t.source === "HUMAN")
        .map((t) => `${t.kind}:${t.key}`),
      rejectedAiTags: tags
        .filter(
          (t) =>
            t.assetId === assetId && t.source === "AI" && t.rejectedAt !== null,
        )
        .map((t) => `${t.kind}:${t.key}`),
      runs: runs.filter((r) => r.assetId === assetId).length,
      measurementRuns: runs.filter(
        (r) => r.assetId === assetId && r.status === "DONE" && !r.applied,
      ).length,
      links: links
        .filter((l) => l.assetId === assetId)
        .map(({ subjectType, subjectId }) => ({ subjectType, subjectId })),
    }));
  }
}
