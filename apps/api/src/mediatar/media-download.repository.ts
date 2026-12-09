import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { MediaDownloadVariant } from "@acropora/types";

export interface MediaDownloadRow {
  id: string;
  assetId: string;
  variant: MediaDownloadVariant;
  size: string;
  bytes: number;
  at: Date;
  actorId: string | null;
  actorName: string | null;
}

/** THE LOG OF THE DOWNLOADS (card 39bb3232): append-only, nothing here updates or deletes a row. */
@Injectable()
export class MediaDownloadRepository {
  async record(entry: {
    assetId: string;
    variant: MediaDownloadVariant;
    bytes: number;
    actorId: string;
  }): Promise<void> {
    await prisma.mediaDownloadEvent.create({
      data: {
        assetId: entry.assetId,
        variant: entry.variant,
        size: "original",
        bytes: entry.bytes,
        actorId: entry.actorId,
      },
    });
  }

  /**
   * The start of a video's playback (task os-mediatar-video-lejatszas): one row, unless the same person started the same video within
   * `windowMs` (a reload or a second start is not a new handing out). Answers whether it wrote. Two starts at the same moment can both
   * write: the log then says twice, which is never less than the truth.
   */
  async recordPlayback(entry: {
    assetId: string;
    actorId: string;
    bytes: number;
    at: Date;
    windowMs: number;
  }): Promise<boolean> {
    const recent = await prisma.mediaDownloadEvent.findFirst({
      where: {
        assetId: entry.assetId,
        actorId: entry.actorId,
        variant: "PLAYBACK",
        at: { gte: new Date(entry.at.getTime() - entry.windowMs) },
      },
      select: { id: true },
    });
    if (recent) return false;
    await prisma.mediaDownloadEvent.create({
      data: {
        assetId: entry.assetId,
        variant: "PLAYBACK",
        size: "playback",
        bytes: entry.bytes,
        actorId: entry.actorId,
        at: entry.at,
      },
    });
    return true;
  }

  /** Newest first; one picture's rows when `assetId` is given. */
  async list(filter: {
    assetId?: string;
    page: number;
    size: number;
  }): Promise<{ rows: MediaDownloadRow[]; total: number }> {
    const where = filter.assetId ? { assetId: filter.assetId } : {};
    const [found, total] = await Promise.all([
      prisma.mediaDownloadEvent.findMany({
        where,
        orderBy: [{ at: "desc" }, { id: "desc" }],
        skip: (filter.page - 1) * filter.size,
        take: filter.size,
        select: {
          id: true,
          assetId: true,
          variant: true,
          size: true,
          bytes: true,
          at: true,
          actorId: true,
          actor: { select: { displayName: true } },
        },
      }),
      prisma.mediaDownloadEvent.count({ where }),
    ]);
    return {
      rows: found.map((r) => ({
        id: r.id,
        assetId: r.assetId,
        variant: r.variant,
        size: r.size,
        // BIGINT in the database (a video over 2 GiB): a number here, safe far past any file the library holds
        bytes: Number(r.bytes),
        at: r.at,
        actorId: r.actorId,
        actorName: r.actor?.displayName ?? null,
      })),
      total,
    };
  }
}
