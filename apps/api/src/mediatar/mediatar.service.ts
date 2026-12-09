import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  type HttpException,
} from "@nestjs/common";
import {
  mediaFileNameSortKey,
  parseMediaTagTerms,
  type MediaLibraryAlbum,
  type MediaLibraryAsset,
  type MediaLibrarySearchQuery,
  type MediaLibrarySearchResult,
  type MediaLibrarySort,
  type MediaLibraryStatus,
  type MediaLibraryThumbnailSize,
  type MediaTagExpression,
  type MediaTagMatch,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { mapLimited } from "./map-limited.js";
import type {
  MediaAssetFactRow,
  TagExpressionScope,
} from "./tags/media-tag.repository.js";
import { MediaTagService } from "./tags/media-tag.service.js";
import {
  ImmichClient,
  type MediaLibraryImage,
  type MediaLibraryVideoStream,
} from "./immich.client.js";

/**
 * An `ImmichApiError` as the HTTP answer the OS gives: a bad search is 400, a missing asset 404, a library that is not set up 503, and
 * every other failure of the library (refused key, down, an answer that does not fit) is 502. Every answer carries the `code` so the
 * screen can say which (a setting, the key, the network), and never the library's own text or the key.
 */
export function httpFor(error: ImmichApiError): HttpException {
  const body = { message: error.message, code: error.code };
  switch (error.code) {
    case "invalid_query":
      return new BadRequestException(body);
    case "not_found":
    case "album_not_found":
      return new NotFoundException(body);
    case "not_configured":
      return new ServiceUnavailableException(body);
    default:
      return new BadGatewayException(body);
  }
}

/**
 * What the search route takes: the library's own filters (an album is one of them, as `albumId`), or tags that stand alone: one
 * (`tag=TAXON:ACROPORA`) or several (`tags=TAXON:ACROPORA,SCENE:AKVARIUM` with `match=all` or `any`, card 5fe0bd74). And the order.
 */
export type MediatarSearchRequest = Omit<
  MediaLibrarySearchQuery,
  "albumIds" | "order"
> & {
  tag?: string;
  tags?: string;
  match?: MediaTagMatch;
  albumId?: string;
  sort?: MediaLibrarySort;
};

/**
 * HOW MUCH OF A PICTURE'S PLACE THE ANSWER CARRIES (card 5fe0bd74, the public base principle): the city, the country and the
 * description come with every search for the company's own staff; for any other reader the route turns `place` off and the SERVER
 * leaves them out, so they never reach a screen that would only have to hide them.
 */
export interface MediatarSearchOptions {
  place: boolean;
}

/** A search answer without the pictures' place (city, country) and description. */
export function withoutPlace(
  result: MediaLibrarySearchResult,
): MediaLibrarySearchResult {
  return {
    ...result,
    items: result.items.map((asset) => ({
      ...asset,
      city: null,
      country: null,
      description: null,
    })),
  };
}

/**
 * THE MOST PICTURES A FILE-NAME ORDER IS MADE OF: the library's search cannot order by name, so the whole result is read (200 a call)
 * and ordered here. Past this the search says to narrow it (an album, a date, a type) instead of reading on.
 */
export const NAME_SORT_CAP = 2000;
/** How long a name-ordered result is remembered, so paging through it does not read it again; and how many are remembered at once. */
const NAME_SORT_TTL_MS = 60_000;
const NAME_SORT_CACHE = 10;
/**
 * How many pictures of a tag search, whose date and name the OS does not know yet, are read from the library before an ordered page:
 * one search fills this many (five at a time), the next ones the rest. Until then such a picture comes last.
 */
const FACT_FILL_CAP = 300;
/**
 * HOW OLD A FACT MAY GET (card 5fe0bd74, mediatar-teny-frissites): a picture's name and date were read from the library once and kept, so a picture
 * renamed or re-dated there, or one the library lost, kept its old name for ever in the ordered search. An ordered search reads again, at most
 * FACT_REFRESH_CAP of them (the oldest first), the facts older than this. Nothing runs on a timer and nothing reads the library in bulk: a refresh
 * is the search's own, bounded, and a page that is shown refreshes the facts of its pictures for free (`keepFacts`).
 */
const FACT_STALE_DAYS = 30;
const FACT_STALE_MS = FACT_STALE_DAYS * 24 * 60 * 60 * 1000;
const FACT_REFRESH_CAP = 50;

/**
 * HOW LONG A PICTURE THE LIBRARY ANSWERED not_found FOR IS LEFT OUT OF THE TAG SEARCH (task os-mediatar-eltunt-kepek): its count and
 * its pages leave it out alike, so they agree. After this it is asked again: one not_found is not proof of a deletion (Immich gives
 * the same answer to a key that cannot read the picture), and a picture that comes back must not stay hidden for good.
 */
export const MISSING_RETRY_MS = 24 * 60 * 60_000;

/** At most this many asks of the library at once when a tag's pictures are looked up one by one. */
const LIBRARY_CONCURRENCY = 5;

/**
 * The most pictures an album may have for a tag to be combined with it: the album's ids are read from the library (200 a call) and
 * handed to the tag table. Past this the search says so instead of reading on.
 */
const ALBUM_IDS_CAP = 5000;

/**
 * HOW LONG A TAG SEARCH REMEMBERS AN ALBUM'S PICTURE IDS. Every page of a tag search inside an album asks for the whole album's ids again
 * (one library call a 200 pictures, up to 25), so paging through the results made each step as slow as the first. A minute is short enough
 * that a change shows soon, and long enough to cover the paging of one person looking at one album.
 *
 * WHAT IT COSTS, SAID RIGHT (barracuda on #3297): a picture put into the album, or TAKEN OUT of it, shows in the tag search for up to a
 * minute (a picture taken out of an album stays in the library, so asking its details still works). A picture DELETED from the library
 * drops out at once: its details answer not_found and it is left out of the page.
 *
 * ONE MEMORY FOR EVERYONE, AND WHY THAT IS RIGHT TODAY: the OS reads the library with ONE key, so an album's id list is the same for every
 * user. If a user or a key of their own ever reads the library, the user (or the key) must become part of the memory's key, or one
 * user's list would go to another.
 */
export const ALBUM_IDS_TTL_MS = 60_000;
/** At most this many albums are remembered at once (each holds up to ALBUM_IDS_CAP ids): the oldest goes first. */
export const ALBUM_IDS_CACHE_ALBUMS = 20;

/** The filters of the library's own search that a tag search takes none of (the page and the size it does; the album it does too). */
const LIBRARY_FILTERS = [
  "text",
  "fileName",
  "description",
  "type",
  "takenAfter",
  "takenBefore",
  "city",
  "country",
] as const;

@Injectable()
export class MediatarService {
  /** The album ids a tag search read lately (see ALBUM_IDS_TTL_MS), by album, oldest first. */
  private readonly albumIds = new Map<string, { at: number; ids: string[] }>();
  /** The name-ordered results read lately (see NAME_SORT_TTL_MS), by their filters, oldest first. */
  private readonly nameSorted = new Map<
    string,
    { at: number; items: MediaLibraryAsset[] }
  >();
  private readonly albumIdsReading = new Map<string, Promise<string[]>>();
  /**
   * SINGLE-FLIGHT FOR THE FACTS: the library read of ONE picture that is on its way. A second ordered search that needs the same picture waits for
   * that read instead of asking the library again (two searches of one album at the same moment asked for the same 300 pictures twice).
   */
  private readonly factReads = new Map<string, Promise<FactRead>>();

  constructor(
    private readonly client: ImmichClient,
    private readonly tags: MediaTagService,
  ) {}

  /** Never throws: an unreachable library is an answer (`ok: false` and the code). */
  status(): Promise<MediaLibraryStatus> {
    return this.client.status();
  }

  async search(
    query: MediatarSearchRequest,
    options: MediatarSearchOptions = { place: true },
  ): Promise<MediaLibrarySearchResult> {
    const expression = tagExpressionOf(query);
    const result = expression
      ? await this.searchByTags(query, expression)
      : query.sort === "name"
        ? await this.searchByName(query)
        : await this.mapped(() => this.client.search(libraryQuery(query)));
    return options.place ? result : withoutPlace(result);
  }

  /**
   * THE FILE-NAME ORDER of the library's own search: the whole filtered result read (up to NAME_SORT_CAP), ordered as a person reads
   * names (Hungarian collation, numbers by value: IMG_9 before IMG_10), paged here, and remembered for a minute for the next pages.
   */
  private async searchByName(
    query: MediatarSearchRequest,
  ): Promise<MediaLibrarySearchResult> {
    const page = query.page ?? 1;
    const size = query.size ?? 50;
    const { page: _page, size: _size, ...filters } = libraryQuery(query);
    const key = JSON.stringify(filters);
    let remembered = this.nameSorted.get(key);
    if (!remembered || Date.now() - remembered.at >= NAME_SORT_TTL_MS) {
      const items: MediaLibraryAsset[] = [];
      for (let next: number | null = 1; next !== null;) {
        const current: number = next;
        const result = await this.mapped(() =>
          this.client.search({ ...filters, page: current, size: 200 }),
        );
        items.push(...result.items);
        if (items.length > NAME_SORT_CAP)
          throw new BadRequestException({
            message: `több mint ${NAME_SORT_CAP} kép: fájlnév szerint szűkítés után rendezhető (album, dátum vagy típus)`,
            code: "too_many_to_sort",
          });
        next = result.items.length === 0 ? null : result.nextPage;
      }
      // the same key the tag search orders by in the database, so the two orders never disagree
      const keyed = items.map((asset) => ({
        asset,
        key: mediaFileNameSortKey(asset.fileName),
      }));
      keyed.sort((a, b) =>
        a.key < b.key
          ? -1
          : a.key > b.key
            ? 1
            : a.asset.id < b.asset.id
              ? -1
              : a.asset.id > b.asset.id
                ? 1
                : 0,
      );
      items.splice(0, items.length, ...keyed.map(({ asset }) => asset));
      remembered = { at: Date.now(), items };
      this.nameSorted.delete(key);
      this.nameSorted.set(key, remembered);
      while (this.nameSorted.size > NAME_SORT_CACHE)
        this.nameSorted.delete(this.nameSorted.keys().next().value!);
    }
    const all = remembered.items;
    return {
      items: all.slice((page - 1) * size, page * size),
      total: all.length,
      totalIsExact: true,
      page,
      nextPage: page * size < all.length ? page + 1 : null,
    };
  }

  /**
   * THE TAG SEARCH. The pictures come from the OS's own tag table (`MediaTagService.assetIdsMatching`: the ids of one page and the exact total,
   * a taxon with everything under it); what each picture looks like comes from the library, one `GET /assets/{id}` per id, five at a
   * time. The tag takes no text, type, date or city filter: the library's search cannot filter an id set, so they could not be applied under
   * paging. An ALBUM it does take: the album's picture ids are read from the library and the tag table counts and pages within them.
   * A picture the library no longer has is written as missing and left out of the count and the page alike (`MISSING_RETRY_MS`): when
   * a page comes out short for one, the page is read once more without it. Any other failure of the library is the search's failure,
   * so a half-filled page is never passed off as the whole.
   */
  private async searchByTags(
    query: MediatarSearchRequest,
    expression: MediaTagExpression,
  ): Promise<MediaLibrarySearchResult> {
    if (LIBRARY_FILTERS.some((name) => query[name] !== undefined))
      throw new BadRequestException({
        message:
          "the tag filter takes no filter but an album: no text, type, date or city with it",
        code: "invalid_query",
      });
    return this.pageOfExpression(expression, query);
  }

  /**
   * ONE PAGE OF A TAG EXPRESSION'S PICTURES, from the tag table and then the library (see `searchByTags`). A collection (card b4058c7e) is
   * this with its two hand lists: `alsoInclude` (put in by hand) and `except` (taken out by hand), handed to the same engine, so a
   * collection and a search of the same tags can never disagree. `place` is the route's switch, as for `search`.
   */
  async pageOfExpression(
    expression: MediaTagExpression,
    request: {
      page?: number;
      size?: number;
      sort?: MediaLibrarySort;
      albumId?: string;
      alsoInclude?: readonly string[];
      except?: readonly string[];
    },
    options: MediatarSearchOptions = { place: true },
  ): Promise<MediaLibrarySearchResult> {
    const result = await this.readExpressionPage(expression, request);
    return options.place ? result : withoutPlace(result);
  }

  private async readExpressionPage(
    expression: MediaTagExpression,
    request: {
      page?: number;
      size?: number;
      sort?: MediaLibrarySort;
      albumId?: string;
      alsoInclude?: readonly string[];
      except?: readonly string[];
    },
  ): Promise<MediaLibrarySearchResult> {
    const page = request.page ?? 1;
    const size = request.size ?? 50;
    const within =
      request.albumId === undefined
        ? undefined
        : await this.albumPictureIds(request.albumId);
    // an album with no pictures has no tagged ones: the tag table is not asked
    if (within?.length === 0)
      return { items: [], total: 0, totalIsExact: true, page, nextPage: null };
    const scope = {
      within,
      alsoInclude: request.alsoInclude,
      except: request.except,
    };
    // the pictures whose facts this request just read from the library: the shown page does not write them a second time
    const filled =
      request.sort !== undefined
        ? await this.fillFacts(expression, scope)
        : new Set<string>();
    const options = {
      page,
      size,
      sort: request.sort,
      ...scope,
      skipMissingFor: MISSING_RETRY_MS,
    };
    const looked = new Map<string, MediaLibraryAsset | null>();
    let { ids, total } = await this.tags.assetIdsMatching(expression, options);
    let gone = await this.lookUp(ids, looked);
    if (gone.length > 0) {
      // the page came out short: with the pictures just found missing left out, the count and the page are read once more
      await this.tags.recordMissing(gone);
      ({ ids, total } = await this.tags.assetIdsMatching(expression, options));
      gone = await this.lookUp(ids, looked);
      // one more missing on the second reading is not read again for: it is taken off the count, and the next search leaves it out
      if (gone.length > 0) await this.tags.recordMissing(gone);
      total -= gone.length;
    }
    const items = ids
      .map((id) => looked.get(id) ?? null)
      .filter((asset): asset is MediaLibraryAsset => asset !== null);
    await this.tags.clearMissing(items.map((asset) => asset.id));
    await this.keepFacts(items.filter((asset) => !filled.has(asset.id)));
    return {
      items,
      total,
      // the tag table knows the whole set, and the pictures the library does not have are left out of it, so the count is exact
      totalIsExact: true,
      page,
      nextPage: page * size < total ? page + 1 : null,
    };
  }

  /**
   * Each id not looked up yet is read of the library (five at a time) into `looked`; a picture the library does not have is null
   * there. Answers the ids of `ids` the library does not have. Any other failure of the library is the search's failure.
   */
  private async lookUp(
    ids: readonly string[],
    looked: Map<string, MediaLibraryAsset | null>,
  ): Promise<string[]> {
    const fresh = ids.filter((id) => !looked.has(id));
    const found = await this.mapped(() =>
      mapLimited(fresh, LIBRARY_CONCURRENCY, async (id) => {
        try {
          return await this.client.asset(id);
        } catch (error) {
          if (error instanceof ImmichApiError && error.code === "not_found")
            return null;
          throw error;
        }
      }),
    );
    fresh.forEach((id, i) => looked.set(id, found[i] ?? null));
    return ids.filter((id) => looked.get(id) === null);
  }

  /**
   * Before an ordered tag search: the set's pictures whose date and name the OS does not know yet (at most FACT_FILL_CAP), and then those whose
   * facts are older than FACT_STALE_DAYS (at most FACT_REFRESH_CAP, the oldest first), are read from the library (five at a time) and kept. A picture the
   * library does not have is kept with no name and no date (so it is not asked again for the next FACT_STALE_DAYS, and comes last) and written as
   * missing. A read that is already on its way for the same picture is waited for, not repeated (`factReads`).
   */
  private async fillFacts(
    expression: MediaTagExpression,
    scope: TagExpressionScope,
  ): Promise<Set<string>> {
    const missing = await this.tags.assetIdsWithoutFacts(
      expression,
      FACT_FILL_CAP,
      scope,
    );
    const stale = await this.tags.assetIdsWithStaleFacts(
      expression,
      FACT_REFRESH_CAP,
      FACT_STALE_MS,
      scope,
    );
    const wanted = [...new Set([...missing, ...stale])];
    if (wanted.length === 0) return new Set();
    const started = new Set<string>();
    const reads = await this.mapped(() =>
      mapLimited(wanted, LIBRARY_CONCURRENCY, (assetId) => {
        let read = this.factReads.get(assetId);
        if (!read) {
          read = this.readFact(assetId);
          this.factReads.set(assetId, read);
          started.add(assetId);
          const forget = () => this.factReads.delete(assetId);
          read.then(forget, forget);
        }
        return read;
      }),
    );
    // each read is written by the call that STARTED it (a waiting call has the same answer and writes nothing twice)
    const own = reads.filter((read) => started.has(read.fact.assetId));
    await this.tags.saveFacts(own.map((read) => read.fact));
    await this.tags.recordMissing(
      own.filter((read) => read.gone).map((read) => read.fact.assetId),
    );
    // every picture of this fill has its facts now, from this call's read or from the one it waited for
    return new Set(wanted);
  }

  private async readFact(assetId: string): Promise<FactRead> {
    try {
      return { fact: factOf(await this.client.asset(assetId)), gone: false };
    } catch (error) {
      if (error instanceof ImmichApiError && error.code === "not_found")
        return {
          fact: { assetId, fileName: null, takenAt: null },
          gone: true,
        };
      throw error;
    }
  }

  /**
   * THE FACTS OF A PAGE THAT IS SHOWN (card 5fe0bd74): the library was just read for these pictures (the page needed their details), so the facts
   * are written from that for nothing: a picture with no facts gets them, one whose name or date changed is corrected, and one that is unchanged is
   * touched (its facts are fresh again). Best effort: a failure here is not the search's failure, the page is already right.
   */
  private async keepFacts(assets: readonly MediaLibraryAsset[]): Promise<void> {
    if (assets.length === 0) return;
    try {
      const known = await this.tags.factsOf(assets.map((asset) => asset.id));
      const changed: MediaAssetFactRow[] = [];
      const same: string[] = [];
      for (const asset of assets) {
        const fact = factOf(asset);
        const held = known.get(asset.id);
        if (held && sameFact(held, fact)) same.push(asset.id);
        else changed.push(fact);
      }
      await this.tags.saveFacts(changed);
      await this.tags.touchFacts(same);
    } catch {
      // the page is right without it; the next ordered search refreshes what is old
    }
  }

  /** The ids of every picture in an album (the library's search, 200 a page), for a tag search inside it. */
  private async albumPictureIds(albumId: string): Promise<string[]> {
    const remembered = this.albumIds.get(albumId);
    if (remembered && Date.now() - remembered.at < ALBUM_IDS_TTL_MS)
      return remembered.ids;
    // two searches for the same album at the same moment share one read of the library
    const running = this.albumIdsReading.get(albumId);
    if (running) return running;
    const reading = this.readAlbumPictureIds(albumId)
      .then((ids) => {
        // only a SUCCESS is remembered: an album that is gone, too large or unreadable is asked again next time
        this.albumIds.delete(albumId);
        // frozen: the ids are handed out as they are (to the tag table), and a push by a future caller would throw instead of changing the memory
        this.albumIds.set(albumId, {
          at: Date.now(),
          ids: Object.freeze(ids) as string[],
        });
        while (this.albumIds.size > ALBUM_IDS_CACHE_ALBUMS)
          this.albumIds.delete(this.albumIds.keys().next().value!);
        return ids;
      })
      .finally(() => this.albumIdsReading.delete(albumId));
    this.albumIdsReading.set(albumId, reading);
    return reading;
  }

  private async readAlbumPictureIds(albumId: string): Promise<string[]> {
    const ids: string[] = [];
    let page = 1;
    for (;;) {
      const result = await this.mapped(() =>
        this.client.search({ albumIds: [albumId], page, size: 200 }),
      );
      ids.push(...result.items.map((asset) => asset.id));
      if (result.nextPage === null || result.items.length === 0) return ids;
      if (ids.length >= ALBUM_IDS_CAP)
        throw new BadRequestException({
          message: `the album has ${ALBUM_IDS_CAP} pictures or more: a tag cannot be combined with it`,
          code: "album_too_large",
        });
      page = result.nextPage;
    }
  }

  /** The library's albums, for the album picker (the share screen). */
  albums(): Promise<MediaLibraryAlbum[]> {
    return this.mapped(() => this.client.albums());
  }

  /**
   * A thumbnail's not_found is NOT written as missing (barracuda on #3325): a fresh upload's thumbnail and preview answer not_found for
   * about a second before Immich makes them (#3320), so "no preview yet" would hide an existing picture from its own tag for a day.
   * Only the picture's details answering not_found (the search, the facts) write it.
   */
  thumbnail(
    id: string,
    size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage> {
    return this.mapped(() => this.client.thumbnail(id, size));
  }

  /**
   * A VIDEO TO PLAY (task os-mediatar-video-lejatszas). The library answers its transcoded copy when it has one and the ORIGINAL file when it
   * has none (Immich v3.4.2 `playbackVideo`), and its type is the file's extension's: a transcoded copy is always `.mp4`. So only a type a
   * browser plays goes on (`video/mp4`, `video/webm`); anything else (a camera's ProRes `.mov`, a BRAW, a `.mov` not transcoded yet) is
   * never streamed: the library's answer is stopped and the screen gets 409 `video_not_transcoded`, a line, not an error page.
   * WHAT THIS DOES NOT DO (barracuda on #3358): it filters by TYPE, not by "is a transcoded copy". An original a browser plays (an h264
   * `.mp4` Immich never transcodes, a `.webm`, any `.mp4` before its transcoding ends) goes on UNCHANGED, with its metadata (GPS, device).
   * That is why the route logs every playback start in the download log (`MediaDownloadService.notePlayback`), as a download is logged.
   */
  async video(
    id: string,
    range: string | null,
  ): Promise<MediaLibraryVideoStream> {
    const stream = await this.mapped(() =>
      this.client.videoPlayback(id, range),
    );
    if (!PLAYABLE_VIDEO_TYPES.includes(stream.contentType)) {
      stream.cancel();
      throw new ConflictException({
        message:
          "the video has no copy a browser plays yet: the library has not transcoded it, or it cannot",
        code: "video_not_transcoded",
      });
    }
    return stream;
  }

  private async mapped<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
  }
}

/** The video types the screen plays, and the only ones the playback route passes on (a transcoded copy of Immich is `video/mp4`). */
export const PLAYABLE_VIDEO_TYPES: readonly string[] = [
  "video/mp4",
  "video/webm",
];

/** One library read for a picture's facts: the facts, and whether the library answered not_found (a picture it does not have has none). */
interface FactRead {
  fact: MediaAssetFactRow;
  gone: boolean;
}

/** What the OS keeps of a picture the library showed: its name and the moment it was taken (null when the library's date does not read). */
function factOf(asset: MediaLibraryAsset): MediaAssetFactRow {
  const taken = Date.parse(asset.takenAt);
  return {
    assetId: asset.id,
    fileName: asset.fileName,
    takenAt: Number.isNaN(taken) ? null : new Date(taken),
  };
}

const sameFact = (a: MediaAssetFactRow, b: MediaAssetFactRow): boolean =>
  a.fileName === b.fileName &&
  (a.takenAt?.getTime() ?? null) === (b.takenAt?.getTime() ?? null);

/** The library's own search query of a request: the album as `albumIds`, the date order as the library's `order`. */
function libraryQuery(query: MediatarSearchRequest): MediaLibrarySearchQuery {
  const {
    albumId,
    tag: _tag,
    tags: _tags,
    match: _match,
    sort,
    ...filters
  } = query;
  return {
    ...filters,
    ...(albumId === undefined ? {} : { albumIds: [albumId] }),
    ...(sort === "oldest"
      ? { order: "asc" as const }
      : sort === "newest"
        ? { order: "desc" as const }
        : {}),
  };
}

/** The tag expression of a request (one `tag`, or `tags` with `match`), or null without tags. A malformed one is a 400 that says why. */
function tagExpressionOf(
  query: MediatarSearchRequest,
): MediaTagExpression | null {
  if (query.tag !== undefined && query.tags !== undefined)
    throw new BadRequestException({
      message: "either tag or tags, not both",
      code: "invalid_query",
    });
  const text = query.tags ?? query.tag;
  if (text === undefined) {
    if (query.match !== undefined)
      throw new BadRequestException({
        message: "match goes with tags",
        code: "invalid_query",
      });
    return null;
  }
  const terms = parseMediaTagTerms(text);
  if (!terms)
    throw new BadRequestException({
      message:
        "the tags are <KIND>:<KEY> separated by commas, at most 10, for example TAXON:ACROPORA,SCENE:AKVARIUM",
      code: "invalid_query",
    });
  return { match: query.match ?? "all", terms };
}
