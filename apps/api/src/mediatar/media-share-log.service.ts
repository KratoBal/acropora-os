import { BadRequestException, Injectable } from "@nestjs/common";
import {
  MEDIA_SHARE_LOG_MAX_PAGE_SIZE,
  type MediaShareLogActor,
  type MediaShareLogEntry,
  type MediaShareLogPage,
  type MediaShareLogQuery,
} from "@acropora/types";

import {
  MediaShareLogRepository,
  type MediaShareLogRow,
} from "./media-share-log.repository.js";

export const MEDIA_SHARE_LOG_DEFAULT_PAGE_SIZE = 50;

/**
 * THE SHARE LINKS' LOG FOR THE SCREEN (mediatar-megosztas-naplo): the rows, newest first, filtered and paged, each with its link's state
 * NOW (a CREATED row of a link revoked since says REVOKED). The state is the share list's rule: revoked, else expired when the expiry
 * passed, else active.
 */
@Injectable()
export class MediaShareLogService {
  constructor(private readonly log: MediaShareLogRepository) {}

  /** The clock of the state; a test overrides it (the share service's pattern: not a constructor parameter, which Nest would try to inject). */
  protected now(): number {
    return Date.now();
  }

  async page(query: MediaShareLogQuery): Promise<MediaShareLogPage> {
    const page = query.page ?? 1;
    const size = Math.min(
      query.size ?? MEDIA_SHARE_LOG_DEFAULT_PAGE_SIZE,
      MEDIA_SHARE_LOG_MAX_PAGE_SIZE,
    );
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    if (from && to && from.getTime() >= to.getTime())
      throw new BadRequestException({
        message: "the period's start is not before its end",
        code: "invalid_query",
      });
    const { rows, total } = await this.log.page(
      {
        linkId: query.linkId,
        assetId: query.assetId,
        albumId: query.albumId,
        actorId: query.actorId,
        kind: query.kind,
        from,
        to,
      },
      page,
      size,
    );
    return { items: rows.map((r) => this.entry(r)), total, page, size };
  }

  actors(): Promise<MediaShareLogActor[]> {
    return this.log.actors();
  }

  private entry(row: MediaShareLogRow): MediaShareLogEntry {
    return {
      id: row.id,
      kind: row.kind,
      at: row.at.toISOString(),
      actorId: row.actorId,
      actorName: row.actorName,
      linkId: row.linkId,
      linkKind: row.albumId ? "ALBUM" : "ASSETS",
      assetIds: row.assetIds,
      albumId: row.albumId,
      albumName: row.albumName,
      collectionId: row.collectionId,
      collectionName: row.collectionName,
      liveAlbumAcknowledged: row.liveAlbumAcknowledged,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      link: {
        state:
          row.link.revokedAt !== null
            ? "REVOKED"
            : row.link.expiresAt.getTime() <= this.now()
              ? "EXPIRED"
              : "ACTIVE",
        revokedAt: row.link.revokedAt?.toISOString() ?? null,
        revokedByName: row.link.revokedByName,
        allowDownload: row.link.allowDownload,
        hasPassword: row.link.hasPassword,
        description: row.link.description,
      },
    };
  }
}
