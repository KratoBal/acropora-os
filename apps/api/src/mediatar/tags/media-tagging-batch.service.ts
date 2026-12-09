import {
  HttpException,
  HttpStatus,
  Injectable,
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
    const albumId = this.tags.taggingAlbumId();
    try {
      batch.stopReason =
        albumId === null
          ? "NO_ALBUM"
          : allowed <= 0
            ? "BUDGET"
            : await this.walk(batch, allowed, albumId);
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

  /** Fills the batch's counts; answers why it stopped. */
  private async walk(
    batch: MediaTaggingBatchRow,
    allowed: number,
    albumId: string,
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
}
