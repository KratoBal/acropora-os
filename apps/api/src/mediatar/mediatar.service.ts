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

/** The filters of the library's own search; a tag search takes none of them (the page and the size it does). */
const LIBRARY_FILTERS = [
  "text",
  "fileName",
  "description",
  "type",
  "takenAfter",
  "takenBefore",
  "city",
  "country",
  "albumId",
] as const;

@Injectable()
export class MediatarService {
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
   * time. The tag stands ALONE: the library's search cannot filter an id set, so the other filters could not be applied under paging.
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
        message: "the tag filter stands alone: no other filter with it",
        code: "invalid_query",
      });
    const page = query.page ?? 1;
    const size = query.size ?? 50;
    const { ids, total } = await this.tags.assetIdsByTag(
      match[1] as MediaTagKind,
      match[2]!,
      page,
      size,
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
