import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  MEDIA_TAXA_V1,
  isMediaTagKey,
  mediaTagVocabulary,
  mediaTaxonWithDescendants,
  type MediaTagAddInput,
  type MediaTagKind,
  type MediaTagVocabulary,
  type MediaTagView,
  type MediaTaggingRunInput,
  type MediaTaggingRunItem,
  type MediaTaggingRunResult,
} from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient } from "../immich.client.js";
import {
  MediaTagRepository,
  type MediaTagRow,
  type MediaTaggingRunRow,
} from "./media-tag.repository.js";
import {
  MEDIA_TAGGER,
  TAGGABLE_IMAGE_TYPES,
  type MediaTagger,
  type MediaTaggerInput,
} from "./media-tagger.js";

/** At most this many pictures in one run request: each is a paid model call of up to the AI wait. */
export const MAX_RUN_ASSETS = 5;

const LEVEL_OF = new Map(MEDIA_TAXA_V1.map((t) => [t.key, t.level]));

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
  ) {}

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
   * THE SEARCH'S SIDE (murena's `MediatarService.search` calls it): the pictures with a tag, a page of ids and the exact total. A taxon
   * finds everything under it (a genus its species). A key not on the list finds nothing.
   */
  assetIdsByTag(
    kind: MediaTagKind,
    key: string,
    page: number,
    size: number,
  ): Promise<{ ids: string[]; total: number }> {
    const keys =
      kind === "TAXON"
        ? mediaTaxonWithDescendants(key)
        : isMediaTagKey(kind, key)
          ? [key]
          : [];
    return this.tags.assetIdsWithTag(kind, keys, page, size);
  }

  runsOf(assetId: string): Promise<MediaTaggingRunRow[]> {
    return this.tags.runsOf(assetId);
  }

  /**
   * A TAGGING RUN on chosen pictures, one after the other. Each picture's Immich thumbnail or preview goes to the AI service; its
   * answer's tags are written (`apply`, the default) or only recorded on the run row (to compare two sizes of one picture). A failure
   * is that picture's row, never the whole run's.
   */
  async run(
    input: MediaTaggingRunInput & { apply?: boolean; force?: boolean },
    userId: string,
  ): Promise<MediaTaggingRunResult> {
    if (this.tagger === null)
      throw new ServiceUnavailableException({
        message: "the AI service is not configured",
        code: "not_configured",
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
    userId: string,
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
        inputTokens: null,
        outputTokens: null,
        ms: null,
      },
      model: null,
      promptVersion: null,
    });
    if (
      !force &&
      (await this.tags.hasDoneRun(assetId, input.imageSize, input.detail))
    )
      return skipped("ALREADY_TAGGED");
    let image: { bytes: Buffer; contentType: string };
    try {
      image = await this.client.thumbnail(assetId, input.imageSize);
    } catch (error) {
      if (error instanceof ImmichApiError)
        return skipped(`IMMICH_${error.code.toUpperCase()}`);
      throw error;
    }
    const contentType = image.contentType.split(";")[0]!.trim().toLowerCase();
    if (!(TAGGABLE_IMAGE_TYPES as readonly string[]).includes(contentType))
      return skipped("UNSUPPORTED_IMAGE");

    const started = Date.now();
    const answer = await tagger.tag({
      contentType: contentType as MediaTaggerInput["contentType"],
      bytes: image.bytes,
      detail: input.detail,
    });
    const ms = Date.now() - started;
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
        applied: false,
      });
      return {
        item: {
          assetId,
          status: "FAILED",
          errorCode,
          tags: 0,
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
    if (answer.kind === "REFUSED") {
      await this.tags.saveRun({
        ...base,
        ...usage,
        model: answer.model,
        promptVersion: answer.promptVersion,
        status: "REFUSED",
        errorCode: answer.refusal,
        answerKeys: [],
        applied: false,
      });
      return {
        item: {
          assetId,
          status: "REFUSED",
          errorCode: answer.refusal,
          tags: 0,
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
      applied: apply,
    });
    return {
      item: {
        assetId,
        status: "DONE",
        errorCode: null,
        tags: answer.tags.length,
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
