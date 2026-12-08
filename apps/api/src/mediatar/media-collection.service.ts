import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import {
  MEDIA_COLLECTION_DESCRIPTION_MAX,
  MEDIA_COLLECTION_NAME_MAX,
  mediaTagExpressionMatches,
  mediaTagExpressionProblem,
  type MediaAssetCollectionState,
  type MediaAssetCollectionView,
  type MediaCollectionCreateInput,
  type MediaCollectionMemberMode,
  type MediaCollectionUpdateInput,
  type MediaCollectionView,
  type MediaLibrarySearchResult,
  type MediaLibrarySort,
  type MediaTagExpression,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient } from "./immich.client.js";
import {
  cleanName,
  MediaCollectionRepository,
  type MediaCollectionRow,
} from "./media-collection.repository.js";
import {
  httpFor,
  MediatarService,
  MISSING_RETRY_MS,
} from "./mediatar.service.js";
import { MediaShareRepository } from "./media-share.repository.js";
import { MediaTagService } from "./tags/media-tag.service.js";

/**
 * THE COLLECTIONS (card b4058c7e, task os-mediatar-gyujtemenyek): virtual folders made of tags, with the hand lists on top. A collection is
 * a saved tag expression; WHO IS IN IT is answered by the one tag-search engine (`MediaTagService.assetIdsMatching`, nautilus's, card
 * 5fe0bd74) handed the two hand lists as its scope, never by a second filter of this file. What this file does itself: the checks of
 * what is saved, the counts, and where ONE picture stands (`mediaTagExpressionMatches`, a test holds it equal to the engine).
 *
 * Nothing here is an access boundary: a collection only groups pictures the library's reader may see anyway.
 */
@Injectable()
export class MediaCollectionService {
  constructor(
    private readonly collections: MediaCollectionRepository,
    private readonly tags: MediaTagService,
    private readonly mediatar: MediatarService,
    private readonly client: ImmichClient,
    private readonly shares: MediaShareRepository,
  ) {}

  /** Every collection by name, each with its exact picture count. */
  async list(): Promise<MediaCollectionView[]> {
    const rows = await this.collections.list();
    return Promise.all(rows.map((row) => this.view(row)));
  }

  async get(id: string): Promise<MediaCollectionView> {
    return this.view(await this.row(id));
  }

  async create(
    input: MediaCollectionCreateInput,
    userId: string,
  ): Promise<MediaCollectionView> {
    const name = checkedName(input.name);
    const description = checkedDescription(input.description ?? null);
    const expression = checkedExpression(input.expression);
    if (await this.collections.idByName(name)) throw nameTaken();
    const id = await this.collections.create({
      name,
      description,
      expression,
      createdById: userId,
    });
    // taken between the check and the write: the database's refusal, the same answer
    if (!id) throw nameTaken();
    return this.get(id);
  }

  async update(
    id: string,
    input: MediaCollectionUpdateInput,
  ): Promise<MediaCollectionView> {
    if (
      input.name === undefined &&
      input.description === undefined &&
      input.expression === undefined
    )
      throw new BadRequestException({
        message: "nothing to change: a name, a description or an expression",
        code: "invalid_collection",
      });
    const changes = {
      ...(input.name === undefined ? {} : { name: checkedName(input.name) }),
      ...(input.description === undefined
        ? {}
        : { description: checkedDescription(input.description) }),
      ...(input.expression === undefined
        ? {}
        : { expression: checkedExpression(input.expression) }),
    };
    const done = await this.collections.update(id, changes);
    if (done === "name_taken") throw nameTaken();
    if (!done) throw notFound();
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    if (!(await this.collections.remove(id))) throw notFound();
  }

  /** One page of the collection's pictures: the rule, plus the hand-in, minus the hand-out, through the same engine as the search. */
  async assets(
    id: string,
    request: {
      page?: number;
      size?: number;
      sort?: MediaLibrarySort;
      albumId?: string;
    },
    options: { place: boolean },
  ): Promise<MediaLibrarySearchResult> {
    const row = await this.row(id);
    const hand = await this.collections.hand(id);
    return this.mediatar.pageOfExpression(
      storedExpression(row),
      { ...request, alsoInclude: hand.include, except: hand.exclude },
      options,
    );
  }

  /**
   * The collection's members as ids, at most `limit` of them, and how many there are in all (the same engine and the same hand lists as the
   * page): what a share link is made from (card 93949ded). `total` is the whole count, so a caller can refuse a collection that is too large.
   */
  async memberIds(
    id: string,
    limit: number,
  ): Promise<{ id: string; name: string; ids: string[]; total: number }> {
    const row = await this.row(id);
    const hand = await this.collections.hand(id);
    const { ids, total } = await this.tags.assetIdsMatching(
      storedExpression(row),
      { page: 1, size: limit, alsoInclude: hand.include, except: hand.exclude },
    );
    return { id: row.id, name: row.name, ids, total };
  }

  /** Where ONE picture stands against EVERY collection: for the open picture. A collection the picture is nowhere near is not listed unless a hand put it there. */
  async ofAsset(assetId: string): Promise<MediaAssetCollectionView[]> {
    const [rows, handRows, tags, liveLinks] = await Promise.all([
      this.collections.list(),
      this.collections.handRowsOfAsset(assetId),
      this.tags.forAsset(assetId),
      this.shares.liveCollectionLinkCounts(assetId),
    ]);
    // the tags that count: a person's, and an AI tag nobody turned down (the search's own rule)
    const counted = tags.filter((tag) => !tag.rejected);
    const modeIn = new Map(handRows.map((h) => [h.collectionId, h.mode]));
    return rows.map((row) => {
      const matchesRule = mediaTagExpressionMatches(
        storedExpression(row),
        counted,
      );
      return {
        collectionId: row.id,
        name: row.name,
        state: stateOf(matchesRule, modeIn.get(row.id)),
        matchesRule,
        liveLinks: liveLinks.get(row.id) ?? 0,
      };
    });
  }

  /** Put the picture in or take it out by hand. The picture must be in the library (a hand row for a picture that is not there is junk). */
  async setMember(
    collectionId: string,
    assetId: string,
    mode: MediaCollectionMemberMode,
    userId: string,
  ): Promise<MediaAssetCollectionView[]> {
    await this.row(collectionId);
    await this.libraryHas(assetId);
    await this.collections.setMember(collectionId, assetId, mode, userId);
    return this.ofAsset(assetId);
  }

  /** Back to the rule. A picture with no hand row is already there: not an error, the same answer. */
  async clearMember(
    collectionId: string,
    assetId: string,
  ): Promise<MediaAssetCollectionView[]> {
    await this.row(collectionId);
    await this.collections.clearMember(collectionId, assetId);
    return this.ofAsset(assetId);
  }

  private async row(id: string): Promise<MediaCollectionRow> {
    const row = await this.collections.find(id);
    if (!row) throw notFound();
    return row;
  }

  private async libraryHas(assetId: string): Promise<void> {
    try {
      await this.client.asset(assetId);
    } catch (error) {
      if (error instanceof ImmichApiError) {
        if (error.code === "not_found")
          throw new NotFoundException({
            message: "the library has no such picture",
            code: "not_found",
          });
        throw httpFor(error);
      }
      throw error;
    }
  }

  /** The exact count: the engine's total for the rule with the hand lists (a page of one, only the total is read). */
  private async view(row: MediaCollectionRow): Promise<MediaCollectionView> {
    const expression = storedExpression(row);
    const hand = await this.collections.hand(row.id);
    // the pictures the library no longer has are left out as the opened collection's page leaves them out, so the two counts agree
    const { total } = await this.tags.assetIdsMatching(expression, {
      page: 1,
      size: 1,
      alsoInclude: hand.include,
      except: hand.exclude,
      skipMissingFor: MISSING_RETRY_MS,
    });
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      expression,
      total,
      included: row.included,
      excluded: row.excluded,
      createdByName: row.createdByName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/** The four states of a picture against a collection; the hand beats the rule. */
export function stateOf(
  matchesRule: boolean,
  hand: MediaCollectionMemberMode | undefined,
): MediaAssetCollectionState {
  if (hand === "EXCLUDE") return "OUT_BY_HAND";
  if (hand === "INCLUDE") return "IN_BY_HAND";
  return matchesRule ? "IN_BY_RULE" : "NOT_IN";
}

function checkedName(value: unknown): string {
  const name = typeof value === "string" ? cleanName(value) : "";
  if (name.length < 1 || name.length > MEDIA_COLLECTION_NAME_MAX)
    throw new BadRequestException({
      message: `the name is 1 to ${MEDIA_COLLECTION_NAME_MAX} characters`,
      code: "invalid_collection",
    });
  return name;
}

function checkedDescription(value: unknown): string | null {
  if (value === null) return null;
  const text = typeof value === "string" ? value.trim() : null;
  if (text === null || text.length > MEDIA_COLLECTION_DESCRIPTION_MAX)
    throw new BadRequestException({
      message: `the description is at most ${MEDIA_COLLECTION_DESCRIPTION_MAX} characters or null`,
      code: "invalid_collection",
    });
  // an empty description is none
  return text === "" ? null : text;
}

function checkedExpression(value: unknown): MediaTagExpression {
  const problem = mediaTagExpressionProblem(value);
  if (problem)
    throw new BadRequestException({
      message: problem,
      code: "invalid_expression",
    });
  return value as MediaTagExpression;
}

/** What is stored is read through the same check as what arrives: a row that does not pass is the OS's own fault, said loudly and not searched with. */
function storedExpression(row: MediaCollectionRow): MediaTagExpression {
  if (mediaTagExpressionProblem(row.expression) !== null)
    throw new InternalServerErrorException({
      message: "the stored expression of the collection is not valid",
      code: "collection_corrupt",
    });
  return row.expression as MediaTagExpression;
}

const nameTaken = () =>
  new ConflictException({
    message: "there is a collection with this name already",
    code: "name_taken",
  });

const notFound = () =>
  new NotFoundException({
    message: "there is no such collection",
    code: "not_found",
  });
