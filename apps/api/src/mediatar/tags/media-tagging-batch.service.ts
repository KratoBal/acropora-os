import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient } from "../immich.client.js";
import {
  MediaTagRepository,
  type MediaTaggingBatchRow,
} from "./media-tag.repository.js";
import { MediaTagService, budapestDay } from "./media-tag.service.js";

/**
 * The kinds a round takes (task os-mediatar-video-cimkezes, slice 1; acrobot 69583): a picture, and a VIDEO by its Immich preview, which
 * is ONE frame from the video's first seconds (Immich v3.4.2 `ThumbnailConfig`: `thumbnail=12` over the first frames). The screen says
 * so beside a video's AI tags. A video is one call from the same daily budget as a picture. Anything else (audio, other) is not sent.
 */
export const TAGGED_ASSET_TYPES: readonly string[] = ["IMAGE", "VIDEO"];

/**
 * A PREVIEW THAT IS NOT MADE YET (task os-mediatar-elonezet-oregedes; barracuda 69699, acrobot 69711): a picture skipped as
 * PREVIEW_NOT_READY gets no run row, so every round asks it again (two library calls, no AI call, no budget). A fresh video's preview
 * comes in seconds (5 s on the live NAS, acrobot 69676), but one whose thumbnail job fails, or a 2 GB video behind a long queue, would be
 * asked every round for good. So after NOT_READY_AGE_MS of not-ready it is asked only every NOT_READY_RETRY_MS, and the log names it
 * once. Kept in this process only: a restart forgets it, which only puts the slowing off by a day.
 */
export const NOT_READY_AGE_MS = 24 * 60 * 60_000;
export const NOT_READY_RETRY_MS = 6 * 60 * 60_000;

/** The size and detail of a scheduled call: measured on the stage (2026-12-07), preview + low costs what thumbnail + low does. */
export const BATCH_IMAGE_SIZE = "preview" as const;
export const BATCH_DETAIL = "low" as const;
/** At most this many calls a round: under the AI service's 20 a minute on one route, whatever the day's budget. */
export const MAX_CALLS_PER_ROUND = 15;
export const SCAN_PAGE_SIZE = 100;
/** How far back a round looks in the library (newest first): 1 000 pictures. */
export const MAX_SCAN_PAGES = 10;

/** One line a round, counts only: the log is where it can be read without the dashboard. */
export const batchLine = (b: MediaTaggingBatchRow) =>
  `MEDIATAR-CIMKEZES day=${b.day} considered=${b.considered} alreadyDone=${b.alreadyDone} sent=${b.sent} done=${b.done} refused=${b.refused} failed=${b.failed} skipped=${b.skipped} inputTokens=${b.inputTokens} outputTokens=${b.outputTokens} stop=${b.stopReason}`;

/**
 * ONE SCHEDULED TAGGING ROUND (mediatar-ai-cimkezes, plan point 5). It walks the tagging album (`MEDIA_TAGGING_ALBUM_ID`, and only it:
 * without one it stops at once as NO_ALBUM, sending nothing) newest first and sends only the pictures that are not done yet: a picture the AI tagged or refused (any model or size), or one a person touched (a tag added or an AI tag turned
 * down), is never sent again; a failed call is retried in a later round. It stops at the day's picture budget, the round's call limit,
 * the paid call ceiling of all tagging, or the end of what it may look at, and writes one row (and one log line) with the counts.
 */
@Injectable()
export class MediaTaggingBatchService {
  private readonly logger = new Logger("MediaTaggingBatch");
  /** The pictures skipped as PREVIEW_NOT_READY: since when, when last asked, whether the log has named it (see NOT_READY_AGE_MS). */
  private readonly notReady = new Map<
    string,
    { since: number; askedAt: number; named: boolean }
  >();

  constructor(
    private readonly tags: MediaTagService,
    private readonly repository: MediaTagRepository,
    private readonly client: ImmichClient,
  ) {}

  async runRound(
    dailyImages: number,
    now: Date = new Date(),
  ): Promise<MediaTaggingBatchRow> {
    const day = budapestDay(now);
    const batch: MediaTaggingBatchRow = {
      day,
      startedAt: now,
      finishedAt: null,
      considered: 0,
      alreadyDone: 0,
      sent: 0,
      done: 0,
      refused: 0,
      failed: 0,
      skipped: 0,
      inputTokens: 0,
      outputTokens: 0,
      stopReason: null,
    };
    const allowed = Math.min(
      MAX_CALLS_PER_ROUND,
      dailyImages - (await this.repository.batchSentOn(day)),
    );
    const albumIds = await this.tags.taggingAlbumIds();
    try {
      batch.stopReason =
        albumIds.length === 0
          ? "NO_ALBUM"
          : allowed <= 0
            ? "BUDGET"
            : await this.walkAlbums(batch, allowed, albumIds, now);
    } catch (error) {
      batch.stopReason = "ERROR";
      batch.finishedAt = new Date();
      await this.repository.saveBatch(batch);
      throw error;
    }
    batch.finishedAt = new Date();
    await this.repository.saveBatch(batch);
    return batch;
  }

  /**
   * EVERY SWITCHED-ON ALBUM GETS ITS SHARE OF THE ROUND (barracuda 70400, acrobot 70402): an album may send at most the rest of the round's
   * allowance divided by the albums still to come (rounded up), so a big first album cannot take every day's allowance; what an album
   * leaves unused goes to the ones after it. The day's ceiling, the AI service's per-minute limit and a switched-off tagging stop the
   * whole round; anything else an album ends with (its end, nothing new, the scan limit, a library error) moves on to the next album.
   */
  private async walkAlbums(
    batch: MediaTaggingBatchRow,
    allowed: number,
    albumIds: readonly string[],
    now: Date,
  ): Promise<string> {
    const reasons: string[] = [];
    for (let i = 0; i < albumIds.length; i++) {
      const share = Math.ceil((allowed - batch.sent) / (albumIds.length - i));
      if (share <= 0) break;
      const reason = await this.walk(
        batch,
        batch.sent + share,
        albumIds[i]!,
        now,
      );
      if (["RATE_LIMITED", "CEILING", "NOT_CONFIGURED"].includes(reason))
        return reason;
      reasons.push(reason);
    }
    if (batch.sent >= allowed) return "BUDGET";
    if (reasons.includes("SCAN_LIMIT")) return "SCAN_LIMIT";
    const libraryError = reasons.find((r) => r.startsWith("IMMICH_"));
    if (libraryError && batch.sent === 0) return libraryError;
    return batch.sent === 0 ? "NOTHING_NEW" : "LIBRARY_END";
  }

  /** One album: fills the batch's counts up to `allowed` (the batch's running total); answers why it stopped. */
  private async walk(
    batch: MediaTaggingBatchRow,
    allowed: number,
    albumId: string,
    now: Date,
  ): Promise<string> {
    for (let page = 1; page <= MAX_SCAN_PAGES; page++) {
      let result;
      try {
        // no type: the library's search takes one type at a time, and a round takes two (filtered below)
        result = await this.client.search({
          albumIds: [albumId],
          page,
          size: SCAN_PAGE_SIZE,
        });
      } catch (error) {
        if (error instanceof ImmichApiError)
          return `IMMICH_${error.code.toUpperCase()}`;
        throw error;
      }
      const ids = result.items
        .filter((a) => TAGGED_ASSET_TYPES.includes(a.type))
        .map((a) => a.id);
      batch.considered += ids.length;
      const processed = await this.repository.processedAmong(ids);
      batch.alreadyDone += ids.filter((id) => processed.has(id)).length;
      for (const assetId of ids) {
        if (processed.has(assetId)) continue;
        // a preview not made for a day is asked only every NOT_READY_RETRY_MS (the others go first, each round)
        if (this.waitingForPreview(assetId, now)) {
          batch.skipped++;
          continue;
        }
        if (batch.sent >= allowed) return "BUDGET";
        let item;
        try {
          item = (
            await this.tags.run(
              {
                assetIds: [assetId],
                imageSize: BATCH_IMAGE_SIZE,
                detail: BATCH_DETAIL,
              },
              null,
            )
          ).items[0];
        } catch (error) {
          if (
            error instanceof HttpException &&
            error.getStatus() === HttpStatus.TOO_MANY_REQUESTS
          ) {
            // the AI service's per-minute limit is not the day's ceiling: the picture was not sent, and the next round goes on
            const code = (error.getResponse() as { code?: unknown }).code;
            return code === "ai_rate_limited" ? "RATE_LIMITED" : "CEILING";
          }
          if (error instanceof ServiceUnavailableException)
            return "NOT_CONFIGURED";
          throw error;
        }
        if (!item) continue;
        this.notePreview(assetId, item, now);
        if (item.status === "SKIPPED") {
          batch.skipped++;
          continue;
        }
        batch.sent++;
        if (item.status === "DONE") batch.done++;
        else if (item.status === "REFUSED") batch.refused++;
        else batch.failed++;
        batch.inputTokens += item.inputTokens ?? 0;
        batch.outputTokens += item.outputTokens ?? 0;
      }
      if (result.nextPage === null)
        return batch.sent === 0 ? "NOTHING_NEW" : "LIBRARY_END";
    }
    return "SCAN_LIMIT";
  }

  /** Not made for a day, and asked less than NOT_READY_RETRY_MS ago: this round leaves it alone. */
  private waitingForPreview(assetId: string, now: Date): boolean {
    const entry = this.notReady.get(assetId);
    return (
      entry !== undefined &&
      now.getTime() - entry.since >= NOT_READY_AGE_MS &&
      now.getTime() - entry.askedAt < NOT_READY_RETRY_MS
    );
  }

  /** A PREVIEW_NOT_READY answer is remembered (the first time kept); any other answer forgets the picture. */
  private notePreview(
    assetId: string,
    item: { status: string; errorCode: string | null },
    now: Date,
  ): void {
    if (item.status !== "SKIPPED" || item.errorCode !== "PREVIEW_NOT_READY") {
      this.notReady.delete(assetId);
      return;
    }
    const at = now.getTime();
    const entry = this.notReady.get(assetId) ?? {
      since: at,
      askedAt: at,
      named: false,
    };
    entry.askedAt = at;
    if (!entry.named && at - entry.since >= NOT_READY_AGE_MS) {
      entry.named = true;
      this.logger.warn(
        `the preview of ${assetId} has not been made for ${Math.round((at - entry.since) / 3_600_000)} hours: it is asked only every ${NOT_READY_RETRY_MS / 3_600_000} hours from now`,
      );
    }
    this.notReady.set(assetId, entry);
  }
}
