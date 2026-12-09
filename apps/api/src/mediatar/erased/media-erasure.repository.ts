import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** The audit action of one erasure request: its id as the entity, the reference, the pictures and the counts in the metadata. */
export const MEDIA_ERASURE_AUDIT_ACTION = "MEDIATAR_ERASURE_REQUEST";
/** The audit action of an erasure request's Immich step marked done (the library showed none of its pictures). */
export const MEDIA_ERASURE_DONE_AUDIT_ACTION = "MEDIATAR_ERASURE_DONE";

/** One erasure request, as it is read back. */
export interface ErasureRequestRow {
  id: string;
  reference: string;
  assetIds: string[];
  requestedById: string;
  requestedAt: Date;
  linksPending: string[];
  linksRevoked: string[];
  linksFailed: string[];
  immichDoneAt: Date | null;
  immichDoneById: string | null;
}

/** The task source of an erasure request's tasks (the person's step in Immich, a revoked link told to its maker). */
export const ERASURE_TASK_SOURCE = "MEDIATAR_ERASURE";

/** What one erasure removed or emptied in the OS, table by table. */
export interface ErasureCounts {
  facts: number;
  tags: number;
  runs: number;
  links: number;
  albumSightings: number;
  missing: number;
  shareLinksScrubbed: number;
  shareEventsScrubbed: number;
}

/**
 * What the OS still keeps of a picture, table by table (card e3c2977b, barracuda on #3349): the same tables the erasure empties. A picture
 * the library no longer shows can still be here (a file name, a person's tag, a link to a service record): exactly what a person's
 * request asks to be gone, so the preview shows it and the request erases it. An id with none of these is not a picture the OS knows.
 */
export interface ErasureTraces {
  /** The last file name the OS saw, from the facts (null without a fact row or a name). */
  fileName: string | null;
  facts: number;
  tags: number;
  runs: number;
  links: number;
  albumSightings: number;
  missing: number;
  /** OS share links (live or revoked) whose picture list names it. */
  shareLinks: number;
}

/** Whether the OS keeps anything of the picture. */
export function hasTraces(traces: ErasureTraces): boolean {
  return (
    traces.facts +
      traces.tags +
      traces.runs +
      traces.links +
      traces.albumSightings +
      traces.missing +
      traces.shareLinks >
    0
  );
}

/** An OS share link that showed an erased picture and is still live: the request revokes it. */
export interface LinkToRevoke {
  id: string;
  createdById: string | null;
}

/** One task the request leaves on a person's list. */
export interface ErasureTask {
  title: string;
  description: string;
  sourceRef: string;
  assigneeId: string;
  createdById: string;
  dueAt?: Date;
}

/**
 * THE DATABASE SIDE OF AN ERASURE REQUEST (os-mediatar-eltunt-kepek PR 3b). `erase` is the request's one transaction: the request row,
 * the pictures on the erased list (`MediaAssetErased`, which the library gate reads), everything the OS keeps of them deleted for good
 * (facts, every tag, tagging runs, the links to records, the album memory, the missing rows), and the free text emptied wherever the
 * pictures were shared (a link's description, album name and collection name, and the same names on its log lines); the picture's
 * id stays in the logs (barracuda 68980). One audit row names it all.
 */
@Injectable()
export class MediaErasureRepository {
  /** What the OS keeps of each picture (card e3c2977b): read only, one query per table for all ids. */
  async tracesOf(
    assetIds: readonly string[],
  ): Promise<Map<string, ErasureTraces>> {
    const ids = [...new Set(assetIds)];
    const where = { assetId: { in: ids } };
    const [facts, tags, runs, links, sightings, missing, shares] =
      await Promise.all([
        prisma.mediaAssetFact.findMany({
          where,
          select: { assetId: true, fileName: true },
        }),
        prisma.mediaAssetTag.findMany({ where, select: { assetId: true } }),
        prisma.mediaTaggingRun.findMany({ where, select: { assetId: true } }),
        prisma.mediaLink.findMany({ where, select: { assetId: true } }),
        prisma.mediaAssetAlbumSeen.findMany({
          where,
          select: { assetId: true },
        }),
        prisma.mediaAssetMissing.findMany({ where, select: { assetId: true } }),
        prisma.mediaShareLink.findMany({
          where: { assetIds: { hasSome: ids } },
          select: { assetIds: true },
        }),
      ]);
    const count = (rows: readonly { assetId: string }[], id: string) =>
      rows.filter((row) => row.assetId === id).length;
    return new Map(
      ids.map((id) => [
        id,
        {
          fileName: facts.find((row) => row.assetId === id)?.fileName ?? null,
          facts: count(facts, id),
          tags: count(tags, id),
          runs: count(runs, id),
          links: count(links, id),
          albumSightings: count(sightings, id),
          missing: count(missing, id),
          shareLinks: shares.filter((link) => link.assetIds.includes(id))
            .length,
        },
      ]),
    );
  }

  /**
   * The albums the OS last saw these pictures in (its album memory): for a picture the library no longer shows, the library cannot say
   * its albums, and the album links that showed it are found from here.
   */
  async albumsSeenOf(assetIds: readonly string[]): Promise<string[]> {
    if (assetIds.length === 0) return [];
    const rows = await prisma.mediaAssetAlbumSeen.findMany({
      where: { assetId: { in: [...assetIds] } },
      select: { albumId: true },
    });
    return [...new Set(rows.map((row) => row.albumId))];
  }

  async erase(input: {
    reference: string;
    assetIds: readonly string[];
    albumIds: readonly string[];
    requestedById: string;
    at: Date;
  }): Promise<{
    requestId: string;
    counts: ErasureCounts;
    linksToRevoke: LinkToRevoke[];
  }> {
    const ids = [...new Set(input.assetIds)].sort();
    const albumIds = [...new Set(input.albumIds)];
    return prisma.$transaction(async (tx) => {
      const request = await tx.mediaErasureRequest.create({
        data: {
          reference: input.reference,
          assetIds: ids,
          requestedById: input.requestedById,
          requestedAt: input.at,
        },
        select: { id: true },
      });
      await tx.mediaAssetErased.createMany({
        data: ids.map((assetId) => ({
          assetId,
          reference: input.reference,
          erasedAt: input.at,
        })),
        skipDuplicates: true,
      });
      const where = { assetId: { in: ids } };
      const facts = await tx.mediaAssetFact.deleteMany({ where });
      const tags = await tx.mediaAssetTag.deleteMany({ where });
      const runs = await tx.mediaTaggingRun.deleteMany({ where });
      const links = await tx.mediaLink.deleteMany({ where });
      const albumSightings = await tx.mediaAssetAlbumSeen.deleteMany({
        where,
      });
      const missing = await tx.mediaAssetMissing.deleteMany({ where });
      // every OS share link that named a picture, or showed an album one was in
      const shared = await tx.mediaShareLink.findMany({
        where: {
          OR: [
            { assetIds: { hasSome: ids } },
            ...(albumIds.length > 0 ? [{ albumId: { in: albumIds } }] : []),
          ],
        },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          createdById: true,
          revokedAt: true,
          assetIds: true,
        },
      });
      for (const link of shared)
        await tx.mediaShareLink.update({
          where: { id: link.id },
          data: {
            description: null,
            albumName: null,
            collectionName: null,
            assetIds: link.assetIds.filter((id) => !ids.includes(id)),
          },
        });
      const events = await tx.mediaShareEvent.updateMany({
        where: {
          OR: [
            { assetIds: { hasSome: ids } },
            { linkId: { in: shared.map((link) => link.id) } },
          ],
        },
        data: { albumName: null, collectionName: null },
      });
      const counts: ErasureCounts = {
        facts: facts.count,
        tags: tags.count,
        runs: runs.count,
        links: links.count,
        albumSightings: albumSightings.count,
        missing: missing.count,
        shareLinksScrubbed: shared.length,
        shareEventsScrubbed: events.count,
      };
      await tx.auditLog.create({
        data: {
          userId: input.requestedById,
          action: MEDIA_ERASURE_AUDIT_ACTION,
          entityType: "MediaErasureRequest",
          entityId: request.id,
          metadata: { reference: input.reference, assetIds: ids, ...counts },
        },
      });
      const live = shared.filter((link) => link.revokedAt === null);
      // the links still to revoke, on the request in the same transaction: if the process stops before they are revoked, they show
      // here, and the done check refuses (barracuda on #3333)
      await tx.mediaErasureRequest.update({
        where: { id: request.id },
        data: { linksPending: live.map((link) => link.id) },
      });
      return {
        requestId: request.id,
        counts,
        linksToRevoke: live.map(({ id, createdById }) => ({ id, createdById })),
      };
    });
  }

  /** Which links the library revoked for the request, and which it would not (they wait on the requester's task); none is pending then. */
  async recordLinks(
    requestId: string,
    revoked: readonly string[],
    failed: readonly string[],
  ): Promise<void> {
    await prisma.mediaErasureRequest.update({
      where: { id: requestId },
      data: {
        linksRevoked: [...revoked],
        linksFailed: [...failed],
        linksPending: [],
      },
    });
  }

  find(id: string): Promise<ErasureRequestRow | null> {
    return prisma.mediaErasureRequest.findUnique({
      where: { id },
      select: {
        id: true,
        reference: true,
        assetIds: true,
        requestedById: true,
        requestedAt: true,
        linksPending: true,
        linksRevoked: true,
        linksFailed: true,
        immichDoneAt: true,
        immichDoneById: true,
      },
    });
  }

  /** The requests, newest first, at most `limit`. */
  list(limit: number): Promise<ErasureRequestRow[]> {
    return prisma.mediaErasureRequest.findMany({
      orderBy: [{ requestedAt: "desc" }, { id: "asc" }],
      take: limit,
      select: {
        id: true,
        reference: true,
        assetIds: true,
        requestedById: true,
        requestedAt: true,
        linksPending: true,
        linksRevoked: true,
        linksFailed: true,
        immichDoneAt: true,
        immichDoneById: true,
      },
    });
  }

  /** The OS share links still live that name one of these pictures, or are one of `linkIds` (the ones the library refused to revoke). */
  async liveLinks(
    assetIds: readonly string[],
    linkIds: readonly string[],
  ): Promise<string[]> {
    const rows = await prisma.mediaShareLink.findMany({
      where: {
        revokedAt: null,
        OR: [
          { assetIds: { hasSome: [...assetIds] } },
          { id: { in: [...linkIds] } },
        ],
      },
      orderBy: { id: "asc" },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /**
   * THE IMMICH STEP DONE (PR 3c), after the library was asked: the request marked, the requester's task closed, one audit row, in one
   * transaction. A request already marked is left as it is (false).
   */
  async markDone(id: string, userId: string, at: Date): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const marked = await tx.mediaErasureRequest.updateMany({
        where: { id, immichDoneAt: null },
        data: { immichDoneAt: at, immichDoneById: userId },
      });
      if (marked.count === 0) return false;
      await tx.task.updateMany({
        where: {
          source: ERASURE_TASK_SOURCE,
          sourceRef: `erasure:${id}`,
          status: "OPEN",
        },
        data: { status: "DONE", closedAt: at, closedById: userId },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: MEDIA_ERASURE_DONE_AUDIT_ACTION,
          entityType: "MediaErasureRequest",
          entityId: id,
        },
      });
      return true;
    });
  }

  /** The request's tasks; one already there (the same reference) is not made twice. */
  async createTasks(tasks: readonly ErasureTask[]): Promise<number> {
    if (tasks.length === 0) return 0;
    const result = await prisma.task.createMany({
      data: tasks.map((task) => ({
        title: task.title,
        description: task.description,
        source: ERASURE_TASK_SOURCE,
        sourceRef: task.sourceRef,
        assigneeId: task.assigneeId,
        createdById: task.createdById,
        dueAt: task.dueAt ?? null,
      })),
      skipDuplicates: true,
    });
    return result.count;
  }
}
