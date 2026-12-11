import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  MEDIA_TAXA,
  isMediaTagKey,
  mediaTagTermKeys,
  mediaTagVocabulary,
  type MediaLibrarySort,
  type MediaTagAddInput,
  type MediaTagExpression,
  type MediaTagVocabulary,
  type MediaTagView,
  type MediaTaggingProgress,
  type MediaTaggingRunInput,
  type MediaTaggingRunItem,
  type MediaTaggingRunResult,
} from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient } from "../immich.client.js";
import {
  MediaTagRepository,
  type MediaAssetFactRow,
  type MediaTagRow,
  type MediaTaggingRunRow,
  type TagExpressionKeys,
  type TagExpressionScope,
} from "./media-tag.repository.js";

/**
 * A page of an expression's pictures (card 5fe0bd74), and for a collection (b4058c7e) its pictures put in and taken out by hand: the
 * set is (the expression's pictures OR alsoInclude) MINUS except, within an album when `within` is given.
 */
export interface MediaTagMatchOptions extends TagExpressionScope {
  page: number;
  size: number;
  sort?: MediaLibrarySort;
}
import {
  MEDIA_TAGGER,
  TAGGABLE_IMAGE_TYPES,
  type MediaTagger,
  type MediaTaggerInput,
} from "./media-tagger.js";
import {
  MEDIA_TAGGING_ALBUM,
  mediaTaggingSchedule,
} from "./media-tagging.config.js";
import { MediaTaggingAlbums } from "./media-tagging-albums.js";

/**
 * ONE picture a run request (barracuda on #3274): a call waits for the AI service up to `AI_CHAT_TIMEOUT_MS` (47 s), and the web's
 * rewrite proxy cuts at 50 s (`apps/web/src/lib/proxy-timeout.ts`). With five a request, the person would see an error while the run
 * went on and was paid for in the background; with one, the answer always arrives before the proxy gives up.
 */
export const MAX_RUN_ASSETS = 1;

/**
 * THE DAILY CEILING OF PAID TAGGING CALLS, all users together (barracuda on #3274, before the live library): a call is counted when it
 * is about to be made, so a failed call counts too, and the 201st of a Budapest day is refused with 429 `daily_limit` right before the
 * AI call: after the picture is fetched and checked, so a picture skipped as already tagged, missing or of an unread kind costs nothing
 * of the ceiling. Raising it is a code change with a review, on purpose.
 */
export const MEDIA_TAGGING_DAILY_CALL_LIMIT = 200;

/** The Budapest calendar day of a moment, as YYYY-MM-DD: the ceiling turns over at local midnight. */
export function budapestDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

const LEVEL_OF = new Map(MEDIA_TAXA.map((t) => [t.key, t.level]));

function toView(row: MediaTagRow): MediaTagView {
  return {
    id: row.id,
    kind: row.kind,
    key: row.key,
    level: row.level,
    confidence: row.confidence,
    source: row.source,
    rejected: row.rejectedAt !== null,
  };
}

/**
 * THE MEDIATAR'S TAGS (mediatar-ai-cimkezes). Four promises. Every tag is a key of the closed lists (`@acropora/types` media-tags.ts),
 * checked here whoever wrote it. A person's tag always counts and is never touched by a run. An AI tag a person turned down keeps its
 * row, so a rerun does not bring it back, and it can be restored. A run is spent only on what was asked: chosen pictures, at most
 * five a request, a picture already tagged in the same size and detail skipped unless forced; its cost is written per picture.
 */
@Injectable()
export class MediaTagService {
  constructor(
    private readonly tags: MediaTagRepository,
    private readonly client: ImmichClient,
    @Optional()
    @Inject(MEDIA_TAGGER)
    private readonly tagger: MediaTagger | null,
    /** The default album (`MEDIA_TAGGING_ALBUM_ID`): the only one when no switch service is given (the tests' shape). */
    @Optional()
    @Inject(MEDIA_TAGGING_ALBUM)
    private readonly albumId?: string | null,
    /** The per-album switches (task os-mediatar-cimkezes-albumok); the module always gives it. */
    @Optional()
    @Inject(MediaTaggingAlbums)
    private readonly albums?: MediaTaggingAlbums | null,
  ) {}

  /**
   * The albums the tagging may take pictures from RIGHT NOW: the switched-on ones (`MediaTaggingAlbums`), else the default album alone.
   * Asked at every send, so an album switched off stops its queued pictures from the next one on. Empty: nothing is sent.
   */
  async taggingAlbumIds(): Promise<string[]> {
    if (this.albums) return this.albums.enabledAlbumIds();
    return this.albumId ? [this.albumId.toLowerCase()] : [];
  }

  vocabulary(): MediaTagVocabulary {
    return mediaTagVocabulary();
  }

  async forAsset(assetId: string): Promise<MediaTagView[]> {
    return (await this.tags.listByAsset(assetId)).map(toView);
  }

  /** A person's tag. The same key twice is one tag; an AI tag of the same key that was turned down stays turned down. */
  async add(
    assetId: string,
    input: MediaTagAddInput,
    userId: string,
  ): Promise<{ tag: MediaTagView; created: boolean }> {
    if (!isMediaTagKey(input.kind, input.key))
      throw new BadRequestException({
        message: "the key is not on the kind's list",
        code: "unknown_tag_key",
      });
    const { row, created } = await this.tags.addHuman({
      assetId,
      kind: input.kind,
      key: input.key,
      level: input.kind === "TAXON" ? (LEVEL_OF.get(input.key) ?? null) : null,
      createdById: userId,
    });
    return { tag: toView(row), created };
  }

  /** Turns an AI tag down (`reject`) or takes that back (`restore`). A person's tag is removed instead, not turned down. */
  async setRejected(
    assetId: string,
    tagId: string,
    rejected: boolean,
    userId: string,
  ): Promise<MediaTagView> {
    const row = await this.own(assetId, tagId);
    if (row.source !== "AI")
      throw new BadRequestException({
        message: "only an AI tag is turned down; a person's tag is removed",
        code: "not_an_ai_tag",
      });
    return toView(
      await this.tags.setRejected(
        tagId,
        rejected ? { at: new Date(), byId: userId } : null,
      ),
    );
  }

  async remove(assetId: string, tagId: string): Promise<void> {
    const row = await this.own(assetId, tagId);
    if (row.source !== "HUMAN")
      throw new BadRequestException({
        message: "an AI tag is turned down, not removed",
        code: "not_a_human_tag",
      });
    if (!(await this.tags.removeHuman(tagId)))
      throw new NotFoundException({
        message: "there is no such tag",
        code: "not_found",
      });
  }

  /**
   * THE SEARCH OF A TAG EXPRESSION (card 5fe0bd74): ALL or ANY of several tags, each term found the way one tag is (a taxon with
   * everything under it), a page of ids and the exact total, in the asked order. See the repository for how ALL is measured.
   */
  assetIdsMatching(
    expression: MediaTagExpression,
    options: MediaTagMatchOptions,
  ): Promise<{ ids: string[]; total: number }> {
    const { page, size, sort, ...scope } = options;
    return this.tags.assetIdsMatching(
      expressionKeys(expression),
      page,
      size,
      scope,
      sort,
    );
  }

  /** The set's pictures whose date and name the OS does not know yet (see `MediaAssetFact`), at most `limit`. */
  assetIdsWithoutFacts(
    expression: MediaTagExpression,
    limit: number,
    scope: TagExpressionScope = {},
  ): Promise<string[]> {
    return this.tags.assetIdsWithoutFacts(
      expressionKeys(expression),
      limit,
      scope,
    );
  }

  /** The set's pictures whose facts are older than `olderThanMs`, oldest first, at most `limit` (the refresh of the ordered search). */
  assetIdsWithStaleFacts(
    expression: MediaTagExpression,
    limit: number,
    olderThanMs: number,
    scope: TagExpressionScope = {},
  ): Promise<string[]> {
    return this.tags.assetIdsWithStaleFacts(
      expressionKeys(expression),
      limit,
      olderThanMs,
      scope,
    );
  }

  factsOf(
    assetIds: readonly string[],
  ): Promise<Map<string, MediaAssetFactRow>> {
    return this.tags.factsOf(assetIds);
  }

  touchFacts(assetIds: readonly string[]): Promise<void> {
    return this.tags.touchFacts(assetIds);
  }

  saveFacts(facts: readonly MediaAssetFactRow[]): Promise<void> {
    return this.tags.saveFacts(facts);
  }

  /** The library answered not_found for these pictures (see `MediaAssetMissing`). */
  recordMissing(assetIds: readonly string[]): Promise<void> {
    return this.tags.recordMissing(assetIds);
  }

  /** The library showed these pictures again. */
  clearMissing(assetIds: readonly string[]): Promise<void> {
    return this.tags.clearMissing(assetIds);
  }

  runsOf(assetId: string): Promise<MediaTaggingRunRow[]> {
    return this.tags.runsOf(assetId);
  }

  latestBatches() {
    return this.tags.latestBatches();
  }

  /**
   * HOW FAR THE ALBUM IS (task mediatar-cimkezes-allapot): the album's picture count from the library, the pictures the AI finished
   * with, and the difference as an estimate (`MediaTaggingProgress`). A library that cannot answer gives its code and no count.
   */
  async progress(): Promise<MediaTaggingProgress> {
    const processed = await this.tags.processedCount();
    const albumIds = await this.taggingAlbumIds();
    if (albumIds.length === 0) return { albumSet: false, processed };
    const albums: {
      albumId: string;
      name: string | null;
      assetCount: number | null;
    }[] = [];
    let libraryError: string | null = null;
    for (const albumId of albumIds) {
      try {
        const album = await this.client.album(albumId);
        albums.push({
          albumId,
          name: album.name,
          assetCount: album.assetCount,
        });
      } catch (error) {
        if (!(error instanceof ImmichApiError)) throw error;
        libraryError ??= error.code;
        albums.push({ albumId, name: null, assetCount: null });
      }
    }
    const total = albums.every((a) => a.assetCount !== null)
      ? albums.reduce((sum, a) => sum + (a.assetCount ?? 0), 0)
      : null;
    return {
      albumSet: true,
      albumName: albums.every((a) => a.name !== null)
        ? albums.map((a) => a.name).join(", ")
        : null,
      albumAssetCount: total,
      processed,
      // an estimate: the processed pictures are counted over every album, a picture of an album switched off since included
      remaining: total === null ? null : Math.max(0, total - processed),
      libraryError,
      albums,
    };
  }

  /** Today's paid calls and tokens against the ceiling, and the scheduled rounds' own share of the day (null: the schedule is off). */
  async usageToday(
    now: Date = new Date(),
    environment: NodeJS.ProcessEnv = process.env,
  ) {
    const day = budapestDay(now);
    const schedule = mediaTaggingSchedule(environment);
    return {
      ...(await this.tags.usageOf(day)),
      day,
      limit: MEDIA_TAGGING_DAILY_CALL_LIMIT,
      scheduledDaily: schedule.mode === "on" ? schedule.dailyImages : null,
    };
  }

  /**
   * A TAGGING RUN on chosen pictures, one after the other. Each picture's Immich thumbnail or preview goes to the AI service; its
   * answer's tags are written (`apply`, the default) or only recorded on the run row (to compare two sizes of one picture). A failure
   * is that picture's row, never the whole run's.
   *
   * A VIDEO in the tagging album goes the same way, on purpose (task os-mediatar-video-cimkezes, slice 1): its Immich thumbnail is ONE
   * frame from its first seconds, and that frame is what is tagged. Not silently any more: the scheduled round takes videos as such
   * (`TAGGED_ASSET_TYPES`), and the screen says beside a video's AI tags that they come from one frame of its start.
   */
  async run(
    input: MediaTaggingRunInput & { apply?: boolean; force?: boolean },
    /** null: the scheduled run (no person started it). */
    userId: string | null,
  ): Promise<MediaTaggingRunResult> {
    if (this.tagger === null)
      throw new ServiceUnavailableException({
        message:
          "the tagging is not switched on, or the AI service is not configured",
        code: "not_configured",
      });
    if ((await this.taggingAlbumIds()).length === 0)
      throw new ServiceUnavailableException({
        message:
          "no tagging album is switched on (the Mediatar settings, or MEDIA_TAGGING_ALBUM_ID): no picture is sent",
        code: "no_tagging_album",
      });
    const ids = [...new Set(input.assetIds)];
    if (ids.length === 0 || ids.length > MAX_RUN_ASSETS)
      throw new BadRequestException({
        message: `1 to ${MAX_RUN_ASSETS} pictures a run`,
        code: "invalid_query",
      });
    const apply = input.apply ?? true;
    const items: MediaTaggingRunItem[] = [];
    let model: string | null = null;
    let promptVersion: string | null = null;
    for (const assetId of ids) {
      const item = await this.runOne(
        this.tagger,
        assetId,
        input,
        apply,
        input.force === true,
        userId,
      );
      items.push(item.item);
      model ??= item.model;
      promptVersion ??= item.promptVersion;
    }
    return {
      model,
      promptVersion,
      imageSize: input.imageSize,
      detail: input.detail,
      items,
    };
  }

  private async runOne(
    tagger: MediaTagger,
    assetId: string,
    input: MediaTaggingRunInput,
    apply: boolean,
    force: boolean,
    userId: string | null,
  ): Promise<{
    item: MediaTaggingRunItem;
    model: string | null;
    promptVersion: string | null;
  }> {
    const skipped = (errorCode: string) => ({
      item: {
        assetId,
        status: "SKIPPED" as const,
        errorCode,
        tags: 0,
        droppedKeys: [],
        taxa: [],
        inputTokens: null,
        outputTokens: null,
        ms: null,
      },
      model: null,
      promptVersion: null,
    });
    // THE ALBUM GATE FIRST, and `force` does not pass it: a picture in no switched-on album is never sent, and a library that cannot say
    // which albums the picture is in sends nothing either (fail-closed). Nothing is written for it, so a later run asks again. The
    // switched-on albums are read HERE, at the send (task os-mediatar-cimkezes-albumok): an album switched off mid-run stops at once.
    let albums: string[];
    try {
      albums = (await this.client.albumsOfAsset(assetId)).map((a) =>
        a.toLowerCase(),
      );
    } catch (error) {
      if (error instanceof ImmichApiError)
        return skipped(`IMMICH_${error.code.toUpperCase()}`);
      throw error;
    }
    const enabled = await this.taggingAlbumIds();
    if (!albums.some((a) => enabled.includes(a))) {
      const off = this.albums
        ? await this.albums.switchedOffAlbumIds()
        : new Set<string>();
      return skipped(
        albums.some((a) => off.has(a))
          ? "TAGGING_ALBUM_OFF"
          : "NOT_IN_TAGGING_ALBUM",
      );
    }
    if (
      !force &&
      (await this.tags.hasDoneRun(assetId, input.imageSize, input.detail))
    )
      return skipped("ALREADY_TAGGED");
    let image: { bytes: Buffer; contentType: string };
    try {
      image = await this.client.thumbnail(assetId, input.imageSize);
    } catch (error) {
      // the picture is in the tagging album (just checked), and the library answers its thumbnail with 404: the file is not made yet
      // (a fresh video on the live NAS, for seconds: acrobot 69676). No run row is written, so the next round sends it again.
      if (
        error instanceof ImmichApiError &&
        error.code === "not_found" &&
        error.httpStatus === 404
      )
        return skipped("PREVIEW_NOT_READY");
      if (error instanceof ImmichApiError)
        return skipped(`IMMICH_${error.code.toUpperCase()}`);
      throw error;
    }
    const contentType = image.contentType.split(";")[0]!.trim().toLowerCase();
    if (!(TAGGABLE_IMAGE_TYPES as readonly string[]).includes(contentType))
      return skipped("UNSUPPORTED_IMAGE");

    const day = budapestDay(new Date());
    if (!(await this.tags.reserveCall(day, MEDIA_TAGGING_DAILY_CALL_LIMIT)))
      throw new HttpException(
        {
          message: `the daily ceiling of ${MEDIA_TAGGING_DAILY_CALL_LIMIT} tagging calls is reached`,
          code: "daily_limit",
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const started = Date.now();
    const answer = await tagger.tag({
      contentType: contentType as MediaTaggerInput["contentType"],
      bytes: image.bytes,
      detail: input.detail,
      ...(input.promptVariant ? { promptVariant: input.promptVariant } : {}),
    });
    const ms = Date.now() - started;
    if (answer.kind === "RATE_LIMITED") {
      // the AI service's per-minute limit (card 9fdd6c73): no model was asked, so the day's call is given back, and no run row is
      // written, so the picture's failures do not grow (three park it from the scheduled rounds). The caller is told to wait.
      await this.tags.releaseCall(day);
      throw new HttpException(
        {
          message:
            "the AI service's per-minute limit is reached: try again in a minute",
          code: "ai_rate_limited",
          retryAfterSeconds: answer.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const base = {
      assetId,
      imageSize: input.imageSize,
      detail: input.detail,
      ms,
      createdById: userId,
    };
    if (answer.kind === "UNAVAILABLE") {
      const errorCode = answer.reason.slice(0, 120);
      // no model answered: the run row keeps the call under "unknown", and a retry updates it
      await this.tags.saveRun({
        ...base,
        model: "unknown",
        promptVersion: "unknown",
        status: "FAILED",
        errorCode,
        inputTokens: null,
        outputTokens: null,
        answerKeys: [],
        droppedKeys: [],
        applied: false,
      });
      return {
        item: {
          assetId,
          status: "FAILED",
          errorCode,
          tags: 0,
          droppedKeys: [],
          taxa: [],
          inputTokens: null,
          outputTokens: null,
          ms,
        },
        model: null,
        promptVersion: null,
      };
    }
    const usage = {
      inputTokens: answer.usage?.inputTokens ?? null,
      outputTokens: answer.usage?.outputTokens ?? null,
    };
    await this.tags.addUsage(
      day,
      usage.inputTokens ?? 0,
      usage.outputTokens ?? 0,
    );
    if (answer.kind === "REFUSED") {
      await this.tags.saveRun({
        ...base,
        ...usage,
        model: answer.model,
        promptVersion: answer.promptVersion,
        status: "REFUSED",
        errorCode: answer.refusal,
        answerKeys: [],
        droppedKeys: [],
        applied: false,
      });
      return {
        item: {
          assetId,
          status: "REFUSED",
          errorCode: answer.refusal,
          tags: 0,
          droppedKeys: [],
          taxa: [],
          ...usage,
          ms,
        },
        model: answer.model,
        promptVersion: answer.promptVersion,
      };
    }
    if (apply)
      await this.tags.applyAiTags(
        assetId,
        answer.tags,
        answer.model,
        answer.promptVersion,
      );
    await this.tags.saveRun({
      ...base,
      ...usage,
      model: answer.model,
      promptVersion: answer.promptVersion,
      status: "DONE",
      errorCode: answer.dropped > 0 ? `DROPPED_${answer.dropped}` : null,
      answerKeys: answer.tags.map((t) => `${t.kind}:${t.key}`),
      droppedKeys: answer.droppedKeys,
      applied: apply,
    });
    return {
      item: {
        assetId,
        status: "DONE",
        errorCode: null,
        tags: answer.tags.length,
        droppedKeys: answer.droppedKeys,
        taxa: answer.tags
          .filter((t) => t.kind === "TAXON")
          .map((t) => ({
            key: t.key,
            level: t.level,
            confidence: t.confidence,
          })),
        ...usage,
        ms,
      },
      model: answer.model,
      promptVersion: answer.promptVersion,
    };
  }

  /** The tag, when it belongs to this picture: a tag id from another picture is a 404 here, not a change there. */
  private async own(assetId: string, tagId: string): Promise<MediaTagRow> {
    const row = await this.tags.findById(tagId);
    if (row === null || row.assetId !== assetId)
      throw new NotFoundException({
        message: "there is no such tag",
        code: "not_found",
      });
    return row;
  }
}

function expressionKeys(expression: MediaTagExpression): TagExpressionKeys {
  return {
    match: expression.match,
    terms: expression.terms.map((term) => ({
      kind: term.kind,
      keys: mediaTagTermKeys(term),
    })),
  };
}
