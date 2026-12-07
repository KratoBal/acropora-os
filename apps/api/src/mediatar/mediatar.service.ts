import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  type HttpException,
} from "@nestjs/common";
import {
  MEDIA_TAG_KINDS,
  type MediaLibraryAlbum,
  type MediaLibraryAsset,
  type MediaLibrarySearchQuery,
  type MediaLibrarySearchResult,
  type MediaLibraryStatus,
  type MediaLibraryThumbnailSize,
  type MediaTagKind,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { mapLimited } from "./map-limited.js";
import { MediaTagService } from "./tags/media-tag.service.js";
import { ImmichClient, type MediaLibraryImage } from "./immich.client.js";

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
 * What the search route takes: the library's own filters (an album is one of them, as `albumId`), or a tag (`<KIND>:<KEY>`, for example
 * `TAXON:ACROPORA`) that stands alone.
 */
export type MediatarSearchRequest = Omit<
  MediaLibrarySearchQuery,
  "albumIds"
> & {
  tag?: string;
  albumId?: string;
};

/** At most this many asks of the library at once when a tag's pictures are looked up one by one. */
const LIBRARY_CONCURRENCY = 5;

const TAG_FILTER = /^([A-Z]+):([A-Z0-9_]{1,80})$/;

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
  private readonly albumIdsReading = new Map<string, Promise<string[]>>();

  constructor(
    private readonly client: ImmichClient,
    private readonly tags: MediaTagService,
  ) {}

  /** Never throws: an unreachable library is an answer (`ok: false` and the code). */
  status(): Promise<MediaLibraryStatus> {
    return this.client.status();
  }

  search(query: MediatarSearchRequest): Promise<MediaLibrarySearchResult> {
    if (query.tag !== undefined) return this.searchByTag(query, query.tag);
    const { albumId, tag: _tag, ...filters } = query;
    return this.mapped(() =>
      this.client.search(
        albumId === undefined ? filters : { ...filters, albumIds: [albumId] },
      ),
    );
  }

  /**
   * THE TAG SEARCH. The pictures come from the OS's own tag table (`MediaTagService.assetIdsByTag`: the ids of one page and the exact total,
   * a taxon with everything under it); what each picture looks like comes from the library, one `GET /assets/{id}` per id, five at a
   * time. The tag takes no text, type, date or city filter: the library's search cannot filter an id set, so they could not be applied under
   * paging. An ALBUM it does take: the album's picture ids are read from the library and the tag table counts and pages within them.
   * A picture the library no longer has is left out of the page (the count stays the tag table's); any other failure of the library is
   * the search's failure, so a half-filled page is never passed off as the whole.
   */
  private async searchByTag(
    query: MediatarSearchRequest,
    tag: string,
  ): Promise<MediaLibrarySearchResult> {
    const match = TAG_FILTER.exec(tag);
    if (!match || !(MEDIA_TAG_KINDS as readonly string[]).includes(match[1]!))
      throw new BadRequestException({
        message: "the tag is <KIND>:<KEY>, for example TAXON:ACROPORA",
        code: "invalid_query",
      });
    if (LIBRARY_FILTERS.some((name) => query[name] !== undefined))
      throw new BadRequestException({
        message:
          "the tag filter takes no filter but an album: no text, type, date or city with it",
        code: "invalid_query",
      });
    const page = query.page ?? 1;
    const size = query.size ?? 50;
    const within =
      query.albumId === undefined
        ? undefined
        : await this.albumPictureIds(query.albumId);
    // an album with no pictures has no tagged ones: the tag table is not asked
    if (within?.length === 0)
      return { items: [], total: 0, totalIsExact: true, page, nextPage: null };
    const { ids, total } = await this.tags.assetIdsByTag(
      match[1] as MediaTagKind,
      match[2]!,
      page,
      size,
      within,
    );
    const found = await this.mapped(() =>
      mapLimited(ids, LIBRARY_CONCURRENCY, async (id) => {
        try {
          return await this.client.asset(id);
        } catch (error) {
          if (error instanceof ImmichApiError && error.code === "not_found")
            return null;
          throw error;
        }
      }),
    );
    return {
      items: found.filter(
        (asset): asset is MediaLibraryAsset => asset !== null,
      ),
      total,
      // the tag table knows the whole set, so the count is exact on every page
      totalIsExact: true,
      page,
      nextPage: page * size < total ? page + 1 : null,
    };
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

  thumbnail(
    id: string,
    size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage> {
    return this.mapped(() => this.client.thumbnail(id, size));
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
