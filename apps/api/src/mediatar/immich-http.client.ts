import { Logger } from "@nestjs/common";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient } from "./immich.client.js";
import type { ImmichHttpConfig } from "./immich.config.js";
import {
  MEDIA_LIBRARY_ASSET_TYPES,
  type MediaLibraryAsset,
  type MediaLibraryAssetType,
  type MediaLibraryErrorCode,
  type MediaLibrarySearchQuery,
  type MediaLibrarySearchResult,
  type MediaLibraryStatus,
} from "@acropora/types";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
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
    return { path: "/search/smart", body: { ...common, query: words }, page };
  }
  // no smart search (off on this server, or no text): the metadata search; a text then means the file name
  set("originalFileName", fileName ?? words);
  set("description", description);
  common.order = "desc";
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

/** Immich's `SearchResponseDto`: `{ assets: { items, total, count, nextPage } }`. `nextPage` is a text (a page number) or null. */
export function toSearchResult(
  body: unknown,
  page: number,
): MediaLibrarySearchResult {
  const assets = isObject(body) && isObject(body.assets) ? body.assets : null;
  if (!assets || !Array.isArray(assets.items))
    throw new ImmichApiError("bad_response", "the answer has no assets.items");
  const total = whole(assets.total);
  if (total === null)
    throw new ImmichApiError("bad_response", "the answer has no assets.total");
  const next =
    typeof assets.nextPage === "string" ? Number(assets.nextPage) : NaN;
  return {
    items: assets.items.map(toMediaLibraryAsset),
    total,
    page,
    nextPage: Number.isInteger(next) && next > page ? next : null,
  };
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
      );
      return { ok: true, version, errorCode: null, mode: "live" };
    } catch (error) {
      const errorCode: MediaLibraryErrorCode =
        error instanceof ImmichApiError ? error.code : "unreachable";
      return { ok: false, version, errorCode, mode: "live" };
    }
  }

  async search(
    query: MediaLibrarySearchQuery,
  ): Promise<MediaLibrarySearchResult> {
    const { path, body, page } = searchRequest(query, this.config.smartSearch);
    return toSearchResult(await this.call("POST", path, body, true), page);
  }

  private async call(
    method: "GET" | "POST",
    path: string,
    body: Json | undefined,
    withKey: boolean,
  ): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body) headers["content-type"] = "application/json";
    if (withKey) headers["x-api-key"] = this.config.apiKey;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.apiUrl}${path}`, {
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
    if (!response.ok) {
      const code =
        response.status === 401
          ? "unauthorized"
          : response.status === 403
            ? "forbidden"
            : response.status >= 500
              ? "upstream_error"
              : "upstream_error";
      this.logger.warn(`Immich ${method} ${path}: HTTP ${response.status}`);
      throw new ImmichApiError(
        code,
        `${method} ${path} answered ${response.status}`,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new ImmichApiError(
        "bad_response",
        `${method} ${path}: the body is not JSON`,
      );
    }
  }
}
