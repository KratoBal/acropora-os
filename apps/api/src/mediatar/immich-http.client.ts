import { Logger } from "@nestjs/common";

import { ImmichApiError } from "./immich-api.error.js";
import {
  ImmichClient,
  type MediaLibraryAssetSource,
  type MediaLibraryImage,
  type MediaLibraryOriginal,
  type MediaLibraryPathPage,
  type MediaLibraryShareRequest,
  type MediaLibrarySharedLink,
  type MediaLibraryVideoStream,
} from "./immich.client.js";
import type { ImmichHttpConfig } from "./immich.config.js";
import {
  MEDIA_LIBRARY_ASSET_TYPES,
  MEDIA_UPLOAD_LIMITS,
  type MediaLibraryAlbum,
  type MediaLibraryAsset,
  type MediaLibraryAssetType,
  type MediaLibraryErrorCode,
  type MediaLibrarySearchQuery,
  type MediaLibrarySearchResult,
  type MediaLibraryStatus,
  type MediaLibraryThumbnailSize,
} from "@acropora/types";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024;
/** One original file the OS will pull into memory to clean or hand out: the upload's own limit (50 MB). A larger one is refused, not streamed. */
const MAX_ORIGINAL_BYTES = MEDIA_UPLOAD_LIMITS.maxBytes;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v !== "" ? v : null;
const whole = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;

/** One date-time of a search, as the ISO text Immich takes, or an INVALID_QUERY error (never a silently dropped filter). */
function isoOrThrow(
  name: string,
  value: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  const ms = Date.parse(value);
  if (Number.isNaN(ms))
    throw new ImmichApiError("invalid_query", `${name} is not a date`);
  return new Date(ms).toISOString();
}

/**
 * The body of the search call, exactly the property names of Immich's `SmartSearchDto` (a text search) and `MetadataSearchDto` (no
 * text), read from the v3.4.2 OpenAPI document. `withExif` is on so the answer carries the city, the country, the description and the
 * file size. A smart search has no sort order of its own (relevance); the metadata search is newest first.
 */
export function searchRequest(
  query: MediaLibrarySearchQuery,
  smartSearch: boolean,
): {
  path: "/search/smart" | "/search/metadata";
  body: Json;
  page: number;
} {
  const page = query.page ?? 1;
  if (!Number.isInteger(page) || page < 1)
    throw new ImmichApiError("invalid_query", "page must be 1 or more");
  const size = query.size ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE)
    throw new ImmichApiError(
      "invalid_query",
      `size must be 1 to ${MAX_PAGE_SIZE}`,
    );
  if (
    query.type !== undefined &&
    !MEDIA_LIBRARY_ASSET_TYPES.includes(query.type)
  )
    throw new ImmichApiError("invalid_query", "type is not a media type");
  for (const id of query.albumIds ?? [])
    if (!UUID.test(id))
      throw new ImmichApiError("invalid_query", "albumIds must be UUIDs");
  const common: Json = { page, size, withExif: true };
  const set = (key: string, value: unknown) => {
    if (value !== undefined) common[key] = value;
  };
  set("type", query.type);
  set("takenAfter", isoOrThrow("takenAfter", query.takenAfter));
  set("takenBefore", isoOrThrow("takenBefore", query.takenBefore));
  set("city", query.city?.trim() || undefined);
  set("country", query.country?.trim() || undefined);
  if (query.albumIds?.length) common.albumIds = query.albumIds;
  const words = query.text?.trim() || undefined;
  const fileName = query.fileName?.trim() || undefined;
  const description = query.description?.trim() || undefined;
  if (words && smartSearch) {
    // SmartSearchDto has no originalFileName and no description: say so instead of sending a filter Immich would drop
    if (fileName || description)
      throw new ImmichApiError(
        "invalid_query",
        "a smart text search cannot be combined with fileName or description",
      );
    // a smart search comes in its own order (relevance): an asked order would be dropped, so it is refused instead (card 5fe0bd74)
    if (query.order !== undefined)
      throw new ImmichApiError(
        "invalid_query",
        "a smart text search comes in its own order: no date order with it",
      );
    return { path: "/search/smart", body: { ...common, query: words }, page };
  }
  // no smart search (off on this server, or no text): the metadata search; a text then means the file name
  set("originalFileName", fileName ?? words);
  set("description", description);
  if (
    query.order !== undefined &&
    query.order !== "asc" &&
    query.order !== "desc"
  )
    throw new ImmichApiError("invalid_query", "order is asc or desc");
  common.order = query.order ?? "desc";
  return { path: "/search/metadata", body: common, page };
}

/** One element of `assets.items` (Immich's `AssetResponseDto`) as a `MediaLibraryAsset`. A missing id, name, type or time is an invalid answer. */
export function toMediaLibraryAsset(raw: unknown): MediaLibraryAsset {
  if (!isObject(raw))
    throw new ImmichApiError("bad_response", "an asset is not an object");
  const id = text(raw.id);
  const fileName = text(raw.originalFileName);
  const type = raw.type;
  const takenAt = text(raw.localDateTime);
  if (
    !id ||
    !UUID.test(id) ||
    !fileName ||
    !takenAt ||
    typeof type !== "string" ||
    !MEDIA_LIBRARY_ASSET_TYPES.includes(type as MediaLibraryAssetType)
  )
    throw new ImmichApiError(
      "bad_response",
      "an asset lacks id, name, type or time",
    );
  const exif = isObject(raw.exifInfo) ? raw.exifInfo : {};
  return {
    id,
    type: type as MediaLibraryAssetType,
    fileName,
    takenAt,
    mimeType: text(raw.originalMimeType),
    width: whole(raw.width),
    height: whole(raw.height),
    durationMs: whole(raw.duration),
    fileSizeBytes: whole(exif.fileSizeInByte),
    city: text(exif.city),
    country: text(exif.country),
    description: text(exif.description),
    isFavorite: raw.isFavorite === true,
    isOffline: raw.isOffline === true,
  };
}

/**
 * Immich's `SearchResponseDto`: `{ assets: { items, total, count, nextPage } }`. `nextPage` is a text (a page number) or null.
 *
 * `assets.total` is NOT the size of the whole search: it is the number of items of the page asked for (measured on the stage with 12
 * pictures and size 5: 5, 5, 2). So it is ignored, and the count is what the pages show: the full pages before this one plus this
 * page's items, exact only on the last page.
 */
export function toSearchResult(
  body: unknown,
  page: number,
  size: number,
): MediaLibrarySearchResult {
  const assets = isObject(body) && isObject(body.assets) ? body.assets : null;
  if (!assets || !Array.isArray(assets.items))
    throw new ImmichApiError("bad_response", "the answer has no assets.items");
  const next =
    typeof assets.nextPage === "string" ? Number(assets.nextPage) : NaN;
  const nextPage = Number.isInteger(next) && next > page ? next : null;
  const items = assets.items.map(toMediaLibraryAsset);
  return {
    items,
    // an empty page past the end knows nothing about how many there were before it
    total: items.length === 0 ? 0 : (page - 1) * size + items.length,
    totalIsExact: nextPage === null,
    page,
    nextPage,
  };
}

/**
 * An `AssetResponseDto` with where its file lies: the asset as the search maps it, plus `originalPath` (required by the spec, so a
 * record without one is `bad_response`) and `libraryId` (a UUID or null; anything else is `bad_response` too).
 */
export function toMediaLibraryAssetSource(
  raw: unknown,
): MediaLibraryAssetSource {
  const asset = toMediaLibraryAsset(raw);
  const body = raw as Json;
  const originalPath = text(body.originalPath);
  if (!originalPath)
    throw new ImmichApiError("bad_response", "an asset lacks its path");
  const library = body.libraryId;
  if (
    library !== null &&
    library !== undefined &&
    !(typeof library === "string" && UUID.test(library))
  )
    throw new ImmichApiError(
      "bad_response",
      "an asset's library is not a UUID",
    );
  return { asset, originalPath, libraryId: library ?? null };
}

/** One album of `GET /albums` or `GET /albums/{id}` (Immich's `AlbumResponseDto`) as a `MediaLibraryAlbum`: the id and the name are required. */
export function toMediaLibraryAlbum(raw: unknown): MediaLibraryAlbum {
  if (!isObject(raw))
    throw new ImmichApiError("bad_response", "an album is not an object");
  const id = text(raw.id);
  const name = text(raw.albumName);
  if (!id || !UUID.test(id) || !name)
    throw new ImmichApiError("bad_response", "an album lacks an id or a name");
  return {
    id,
    name,
    description: text(raw.description),
    assetCount: whole(raw.assetCount) ?? 0,
    updatedAt: text(raw.updatedAt),
  };
}

/**
 * WHAT IMMICH SAYS FOR AN ID IT DOES NOT HAVE. Measured on the stage (2026-12-07): `GET /assets/{id}` and `.../thumbnail` answer 400
 * ("Not found or no asset.read access"), not 404. The id is checked as a UUID before it is sent, so a 400 on these two calls cannot be a
 * malformed id: it is an asset the library does not have (or the key may not see). 404 stays accepted for another Immich version.
 */
function isUnknownAsset(status: number): boolean {
  return status === 404 || status === 400;
}

/** Immich over HTTP, with the API key in the `x-api-key` header (the `api_key` security scheme of its OpenAPI document). */
export class ImmichHttpClient extends ImmichClient {
  private readonly logger = new Logger(ImmichHttpClient.name);

  constructor(
    private readonly config: ImmichHttpConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    super();
  }

  async status(): Promise<MediaLibraryStatus> {
    let version: string | null = null;
    try {
      // the version is open in Immich's spec (no key); the one-item search then proves the KEY with the right every real search uses
      // (asset.read): a ping alone would read as healthy with a revoked key
      const v = await this.call("GET", "/server/version", undefined, false);
      const major = isObject(v) ? whole(v.major) : null;
      const minor = isObject(v) ? whole(v.minor) : null;
      const patch = isObject(v) ? whole(v.patch) : null;
      if (major === null || minor === null || patch === null)
        throw new ImmichApiError(
          "bad_response",
          "the version is not major, minor and patch",
        );
      version = `${major}.${minor}.${patch}`;
      toSearchResult(
        await this.call("POST", "/search/metadata", { page: 1, size: 1 }, true),
        1,
        1,
      );
      return {
        ok: true,
        version,
        errorCode: null,
        mode: "live",
        smartSearch: this.config.smartSearch,
      };
    } catch (error) {
      const errorCode: MediaLibraryErrorCode =
        error instanceof ImmichApiError ? error.code : "unreachable";
      return {
        ok: false,
        version,
        errorCode,
        mode: "live",
        smartSearch: this.config.smartSearch,
      };
    }
  }

  async search(
    query: MediaLibrarySearchQuery,
  ): Promise<MediaLibrarySearchResult> {
    const { path, body, page } = searchRequest(query, this.config.smartSearch);
    let answer: unknown;
    try {
      answer = await this.call("POST", path, body, true);
    } catch (error) {
      // Immich answers 400 ("Not found or no album.read access", measured on the live OS 2026-12-07) for an album it does not have or the key
      // may not read. The album ids are checked as UUIDs before they are sent, so with an album in the query a 400 is that, not a malformed
      // request: say so (404 for the caller) instead of "the library answered with an error, try again" (502).
      if (
        error instanceof ImmichApiError &&
        error.httpStatus === 400 &&
        (query.albumIds?.length ?? 0) > 0
      )
        throw new ImmichApiError(
          "album_not_found",
          "the album is not in the library",
          400,
        );
      throw error;
    }
    return toSearchResult(answer, page, Number(body.size));
  }

  /**
   * THE PATH SEARCH (task mediatar-projektek-s3): `POST /search/metadata` with `originalPath`, the v3.4.2 field (deprecated in v3.2.0 for
   * the `filter` tree, still served; the rest of this client uses the same flat form). Immich matches it as
   * `f_unaccent(originalPath) ILIKE '%' || f_unaccent(x) || '%'` (server/src/utils/database.ts 512-513 at v3.4.2): a substring, case and
   * accents ignored, `_` and `%` wildcards. The caller checks every path that comes back. The paging is the search's (`toSearchResult`).
   */
  async searchByPath(
    pathPart: string,
    page: number,
    size: number,
  ): Promise<MediaLibraryPathPage> {
    if (!pathPart.trim())
      throw new ImmichApiError("invalid_query", "the path part is empty");
    if (!Number.isInteger(page) || page < 1)
      throw new ImmichApiError("invalid_query", "page must be 1 or more");
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE)
      throw new ImmichApiError(
        "invalid_query",
        `size must be 1 to ${MAX_PAGE_SIZE}`,
      );
    const answer = await this.call(
      "POST",
      "/search/metadata",
      { page, size, withExif: true, originalPath: pathPart, order: "desc" },
      true,
    );
    const { total, totalIsExact, nextPage } = toSearchResult(
      answer,
      page,
      size,
    );
    const assets = (answer as { assets: { items: unknown[] } }).assets;
    return {
      items: assets.items.map(toMediaLibraryAssetSource),
      total,
      totalIsExact,
      page,
      nextPage,
    };
  }

  async assetSource(id: string): Promise<MediaLibraryAssetSource> {
    const source = toMediaLibraryAssetSource(await this.assetRecord(id));
    if (source.asset.id !== id)
      throw new ImmichApiError("bad_response", "the asset is another asset");
    return source;
  }

  /**
   * One asset: `GET /assets/{id}` (right `asset.read`). A 404 is the asset missing from the library (`not_found`). The answer is read
   * through the same mapper as the search items, so a record that does not fit is `bad_response`.
   */
  async asset(id: string): Promise<MediaLibraryAsset> {
    const asset = toMediaLibraryAsset(await this.assetRecord(id));
    if (asset.id !== id)
      throw new ImmichApiError("bad_response", "the asset is another asset");
    return asset;
  }

  /** `GET /assets/{id}` as it came, after the id, the unknown-asset answer and the status are checked. */
  private async assetRecord(id: string): Promise<unknown> {
    if (!UUID.test(id))
      throw new ImmichApiError("invalid_query", "the asset id is not a UUID");
    const path = `/assets/${id}`;
    const response = await this.send("GET", path, undefined, true);
    if (isUnknownAsset(response.status))
      throw new ImmichApiError("not_found", "the asset is not in the library");
    this.failIfNotOk(response, "GET", path);
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      throw new ImmichApiError(
        "bad_response",
        `GET ${path}: the body is not JSON`,
      );
    }
    return raw;
  }

  /**
   * One thumbnail: `GET /assets/{id}/thumbnail?size=` (right `asset.view`). The answer is binary, so it is checked before it is passed on:
   * an image type, and no more than 10 MB (a preview is a few hundred KB; anything larger is not what was asked for). A 404 is the asset
   * missing from the library (`not_found`), not a broken connection. The error carries the library's status: Immich answers a picture it
   * has but whose thumbnail file is not made yet with 404 ("Asset media not found"; a fresh video on the live NAS for a few seconds,
   * acrobot 69676), and one this key may not see with 400, and the tagging tells the two apart.
   */
  async thumbnail(
    id: string,
    size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage> {
    if (!UUID.test(id))
      throw new ImmichApiError("invalid_query", "the asset id is not a UUID");
    if (size !== "thumbnail" && size !== "preview")
      throw new ImmichApiError("invalid_query", "size is thumbnail or preview");
    const path = `/assets/${id}/thumbnail?size=${size}`;
    const response = await this.send("GET", path, undefined, true);
    if (isUnknownAsset(response.status))
      throw new ImmichApiError(
        "not_found",
        "the asset is not in the library",
        response.status,
      );
    this.failIfNotOk(response, "GET", path);
    const contentType =
      response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
    if (!/^image\/(jpeg|webp|png)$/.test(contentType))
      throw new ImmichApiError("bad_response", "the thumbnail is not an image");
    // the declared length is checked BEFORE the body is read: an answer that says it is over the limit is never pulled into memory
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_THUMBNAIL_BYTES)
      throw new ImmichApiError(
        "bad_response",
        "the thumbnail has an unexpected size",
      );
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_THUMBNAIL_BYTES)
      throw new ImmichApiError(
        "bad_response",
        "the thumbnail has an unexpected size",
      );
    return { bytes, contentType };
  }

  /**
   * A VIDEO'S PLAYBACK: `GET /assets/{id}/video/playback` (right `asset.view`), with the browser's `Range` passed on, so the answer is a
   * 206 the player can seek in. The body is NOT read here: it is handed on as a stream. Its own timer covers only the wait for the headers
   * (`send`'s timeout would cut a long video in the middle); after that the stream runs until it ends or `cancel` is called.
   */
  async videoPlayback(
    id: string,
    range: string | null,
  ): Promise<MediaLibraryVideoStream> {
    if (!UUID.test(id))
      throw new ImmichApiError("invalid_query", "the asset id is not a UUID");
    const path = `/assets/${id}/video/playback`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.apiUrl}${path}`, {
        method: "GET",
        headers: {
          accept: "video/*",
          "x-api-key": this.config.apiKey,
          ...(range ? { range } : {}),
        },
        signal: controller.signal,
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      this.logger.warn(
        `Immich GET ${path}: ${timedOut ? "timeout" : "network failure"}`,
      );
      throw new ImmichApiError(
        timedOut ? "timeout" : "unreachable",
        `GET ${path}: ${timedOut ? "timeout" : "network failure"}`,
      );
    } finally {
      clearTimeout(timer);
    }
    const stop = () => controller.abort();
    // a picture (not a video) and an asset the library does not have: Immich answers 404 ("not a video") or 400
    if (isUnknownAsset(response.status)) {
      stop();
      throw new ImmichApiError(
        "not_found",
        "the asset is not a video in the library",
      );
    }
    if (response.status === 416) {
      stop();
      throw new ImmichApiError(
        "invalid_query",
        "the range is outside the video",
      );
    }
    if (!response.ok) stop();
    this.failIfNotOk(response, "GET", path);
    if (!response.body) {
      stop();
      throw new ImmichApiError("bad_response", "the video answer has no body");
    }
    const length = Number(response.headers.get("content-length"));
    return {
      status: response.status === 206 ? 206 : 200,
      contentType:
        response.headers.get("content-type")?.split(";")[0]?.trim() ?? "",
      contentLength:
        response.headers.get("content-length") !== null &&
        Number.isInteger(length) &&
        length >= 0
          ? length
          : null,
      contentRange: response.headers.get("content-range"),
      body: response.body,
      cancel: stop,
    };
  }

  /**
   * The ORIGINAL file: `GET /assets/{id}/original` (right `asset.download`), with all its metadata. The declared length is checked BEFORE the body is read
   * and the bytes after (an answer over the limit is never pulled into memory); a 404 is the asset missing from the library (`not_found`).
   */
  async original(id: string): Promise<MediaLibraryOriginal> {
    if (!UUID.test(id))
      throw new ImmichApiError("invalid_query", "the asset id is not a UUID");
    const path = `/assets/${id}/original`;
    const response = await this.send("GET", path, undefined, true);
    if (isUnknownAsset(response.status))
      throw new ImmichApiError("not_found", "the asset is not in the library");
    this.failIfNotOk(response, "GET", path);
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_ORIGINAL_BYTES)
      throw new ImmichApiError(
        "bad_response",
        "the original is over the size the OS hands out",
      );
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_ORIGINAL_BYTES)
      throw new ImmichApiError(
        "bad_response",
        "the original has an unexpected size",
      );
    return {
      bytes,
      contentType:
        response.headers.get("content-type")?.split(";")[0]?.trim() ||
        "application/octet-stream",
    };
  }

  /** The library's albums: `GET /albums` (right `album.read`), the key account's own and those shared with it. */
  async albums(): Promise<MediaLibraryAlbum[]> {
    const raw = await this.call("GET", "/albums", undefined, true);
    if (!Array.isArray(raw))
      throw new ImmichApiError(
        "bad_response",
        "the albums answer is not a list",
      );
    return raw
      .map(toMediaLibraryAlbum)
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  /**
   * The albums one asset is in: `GET /albums?assetId=` (right `album.read`; measured on the stage Immich 3.4.2, 2026-12-07: the album
   * for a picture in it, an empty list for one outside it and for an id the library does not have). Only the ids are kept.
   */
  async albumsOfAsset(assetId: string): Promise<string[]> {
    if (!UUID.test(assetId))
      throw new ImmichApiError("invalid_query", "the asset id is not a UUID");
    const raw = await this.call(
      "GET",
      `/albums?assetId=${assetId}`,
      undefined,
      true,
    );
    if (!Array.isArray(raw))
      throw new ImmichApiError(
        "bad_response",
        "the albums answer is not a list",
      );
    return raw.map((album) => toMediaLibraryAlbum(album).id);
  }

  /** One album: `GET /albums/{id}` (right `album.read`). An id the library does not have answers 400 or 404: `not_found`. */
  async album(id: string): Promise<MediaLibraryAlbum> {
    if (!UUID.test(id))
      throw new ImmichApiError("invalid_query", "the album id is not a UUID");
    const path = `/albums/${id}`;
    const response = await this.send("GET", path, undefined, true);
    if (isUnknownAsset(response.status))
      throw new ImmichApiError("not_found", "the album is not in the library");
    this.failIfNotOk(response, "GET", path);
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      throw new ImmichApiError(
        "bad_response",
        `GET ${path}: the body is not JSON`,
      );
    }
    const album = toMediaLibraryAlbum(raw);
    if (album.id !== id)
      throw new ImmichApiError("bad_response", "the album is another album");
    return album;
  }

  /**
   * One share link: `POST /shared-links` (right `sharedLink.create`), `type: INDIVIDUAL`. What is sent is fixed by the OS's rules, not by the
   * caller: the pictures' metadata is NEVER shown (`showMetadata: false`: the EXIF holds the place), nothing may be uploaded and NOTHING MAY BE
   * DOWNLOADED (`allowDownload: false`: the library hands the ORIGINAL file out, EXIF and place included, which `showMetadata` does not take out),
   * the expiry is always given. The answer's id and key are checked before they are used: the key makes the address, so a shape that is not what the
   * library documents (a base64url key) is `bad_response`, never a half-made address.
   */
  async createSharedLink(
    request: MediaLibraryShareRequest,
  ): Promise<MediaLibrarySharedLink> {
    if (!request.albumId === !request.assetIds?.length)
      throw new ImmichApiError(
        "invalid_query",
        "a link names pictures or an album, exactly one of them",
      );
    const body: Json = {
      ...(request.albumId
        ? { type: "ALBUM", albumId: request.albumId }
        : { type: "INDIVIDUAL", assetIds: request.assetIds }),
      expiresAt: request.expiresAt,
      allowDownload: false,
      allowUpload: false,
      showMetadata: false,
    };
    if (request.password) body.password = request.password;
    if (request.description) body.description = request.description;
    const raw = await this.call("POST", "/shared-links", body, true);
    const id = isObject(raw) ? text(raw.id) : null;
    const key = isObject(raw) ? text(raw.key) : null;
    if (!id || !UUID.test(id) || !key || !/^[A-Za-z0-9_-]{8,200}$/.test(key))
      throw new ImmichApiError(
        "bad_response",
        "the share link answer lacks an id or a key",
      );
    return { id, key };
  }

  /** One link by its id: `DELETE /shared-links/{id}` (right `sharedLink.delete`). An id the library does not have answers 400 or 404: `not_found`. */
  async deleteSharedLink(id: string): Promise<void> {
    if (!UUID.test(id))
      throw new ImmichApiError("invalid_query", "the link id is not a UUID");
    const path = `/shared-links/${id}`;
    const response = await this.send("DELETE", path, undefined, true);
    if (isUnknownAsset(response.status))
      throw new ImmichApiError("not_found", "the link is not in the library");
    this.failIfNotOk(response, "DELETE", path);
  }

  private async call(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body: Json | undefined,
    withKey: boolean,
  ): Promise<unknown> {
    const response = await this.send(method, path, body, withKey);
    this.failIfNotOk(response, method, path);
    try {
      return await response.json();
    } catch {
      throw new ImmichApiError(
        "bad_response",
        `${method} ${path}: the body is not JSON`,
      );
    }
  }

  /** The transport: one request, the key in the header when asked, one time limit. A failure of the connection is `unreachable` or `timeout`. */
  private async send(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body: Json | undefined,
    withKey: boolean,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: path.includes("/thumbnail")
        ? "image/*"
        : path.endsWith("/original")
          ? "*/*"
          : "application/json",
    };
    if (body) headers["content-type"] = "application/json";
    if (withKey) headers["x-api-key"] = this.config.apiKey;
    try {
      return await this.fetchImpl(`${this.config.apiUrl}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      // the reason of the failure, never the request (it holds the key)
      this.logger.warn(
        `Immich ${method} ${path}: ${timedOut ? "timeout" : "network failure"}`,
      );
      throw new ImmichApiError(
        timedOut ? "timeout" : "unreachable",
        `${method} ${path}`,
      );
    }
  }

  /** An error status as a coded error, with the status and never the body or the request. */
  private failIfNotOk(response: Response, method: string, path: string): void {
    if (response.ok) return;
    const code: MediaLibraryErrorCode =
      response.status === 401
        ? "unauthorized"
        : response.status === 403
          ? "forbidden"
          : "upstream_error";
    this.logger.warn(`Immich ${method} ${path}: HTTP ${response.status}`);
    throw new ImmichApiError(
      code,
      `${method} ${path} answered ${response.status}`,
      response.status,
    );
  }
}
