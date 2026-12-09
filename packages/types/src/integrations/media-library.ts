/**
 * THE MEDIA LIBRARY (Mediatár) AS THE OS SHOWS IT (task os-mediatar-menu).
 *
 * The files live in Immich, on the NAS; the OS searches, opens and links them and never copies one. These shapes are the OS's own: the
 * browser does not see Immich's response format, so a change on the Immich side stays in the API client (`apps/api/src/mediatar/`).
 * The fields were read from Immich's OpenAPI document, release v3.4.2 (docs/mediatar-immich.md).
 */

export const MEDIA_LIBRARY_ASSET_TYPES = [
  "IMAGE",
  "VIDEO",
  "AUDIO",
  "OTHER",
] as const;
export type MediaLibraryAssetType = (typeof MEDIA_LIBRARY_ASSET_TYPES)[number];

/**
 * Why the media library cannot answer right now. Each one is a different fix, so they stay apart: `not_configured` is a deployment
 * setting, `unauthorized` is the API key (revoked or refused) and `forbidden` a right the key lacks, `unreachable` and `timeout` are the
 * network or Immich being down, `upstream_error` is Immich answering with an error status, `bad_response` is an answer that does not fit
 * the shape the OS depends on (a version mismatch worth reporting), `invalid_query` is a search the OS refused to send, and `not_found` is an asset the library no longer has (deleted in Immich).
 */
export type MediaLibraryErrorCode =
  | "not_configured"
  | "invalid_query"
  | "not_found"
  /** The library has no such ALBUM (or the key may not read it): a search inside it, an album bookmarked in an address that was deleted. */
  | "album_not_found"
  | "unauthorized"
  | "forbidden"
  | "upstream_error"
  | "unreachable"
  | "timeout"
  | "bad_response";

/** The sizes of a thumbnail the OS asks for (Immich's `AssetMediaSize` without the two large ones). */
export const MEDIA_LIBRARY_THUMBNAIL_SIZES = ["thumbnail", "preview"] as const;
export type MediaLibraryThumbnailSize =
  (typeof MEDIA_LIBRARY_THUMBNAIL_SIZES)[number];

export interface MediaLibraryStatus {
  /** True only when the server answered AND the API key was accepted (a one-item search proves the key; the ping alone does not). */
  ok: boolean;
  /** `major.minor.patch` of the Immich server, when it said so. */
  version: string | null;
  errorCode: MediaLibraryErrorCode | null;
  /** Which client answered: the real one, or the test double (a screen can say "demo data"). */
  mode: "live" | "stub";
  /** Does a text search mean the meaning of the picture (smart search on), or the file name (off)? The screen names its search box by it. */
  smartSearch: boolean;
}

export interface MediaLibraryAsset {
  /** The Immich asset id (a UUID): the only thing a link in the OS stores. */
  id: string;
  type: MediaLibraryAssetType;
  fileName: string;
  mimeType: string | null;
  /** When it was taken (camera local time, no time zone), as Immich derives it from the file. */
  takenAt: string;
  width: number | null;
  height: number | null;
  /** Videos only, in milliseconds (Immich's unit). */
  durationMs: number | null;
  fileSizeBytes: number | null;
  city: string | null;
  country: string | null;
  description: string | null;
  isFavorite: boolean;
  /** Immich lists the file but cannot find it on disk (the NAS share is not mounted, the file was moved). */
  isOffline: boolean;
}

/**
 * What a search can ask. `text` is a natural-language search (Immich's smart search) when the server has it on; when smart search is off
 * (a server without its machine-learning service) the text is searched in the file name. `fileName` and `description` are substring
 * searches of their own fields.
 */
export interface MediaLibrarySearchQuery {
  text?: string;
  fileName?: string;
  description?: string;
  type?: MediaLibraryAssetType;
  takenAfter?: string;
  takenBefore?: string;
  city?: string;
  country?: string;
  /** Restricts the search to albums (and lifts the restriction to the account's own pictures). With several, only the pictures in ALL of them match. */
  albumIds?: string[];
  /** 1-based. */
  page?: number;
  /** 1 to 200; the default is 50. */
  size?: number;
  /** The date order of the library's metadata search: newest first (the default) or oldest first. A smart search has its own order. */
  order?: "asc" | "desc";
}

/**
 * THE ORDER OF A MEDIATÁR SEARCH (card 5fe0bd74): the date taken, newest or oldest first, or the file name (A to Z). Without one, the
 * library's own order (newest first; a smart search by relevance; a tag search by the latest tagging).
 */
export const MEDIA_LIBRARY_SORTS = ["newest", "oldest", "name"] as const;

/**
 * THE REFERENCE OF AN ERASURE REQUEST (card 20c3dbe9, barracuda P3 69353): a ticket or a date id, never a name, because it goes into the
 * audit row and the requester's task title. An optional upper-case prefix of at most 8 letters and a dash, then a part that starts with a
 * digit and holds only digits and `. / -`; 40 characters in all: `JEGY-4512`, `LEVEL-2026/12.08`, `2026-12-08`, `T-17`. The earlier
 * pattern (any of `A-Za-z0-9._/-`) let a name through without accents (`Kovacs.Janos`). This one makes a name unlikely, not impossible:
 * an all-caps word of up to 8 letters before a number still fits. The server's DTO and the web screen both use this one constant.
 */
export const MEDIA_ERASURE_REFERENCE_PATTERN =
  /^(?=.{1,40}$)(?:[A-Z]{1,8}-)?[0-9][0-9./-]*$/;
export type MediaLibrarySort = (typeof MEDIA_LIBRARY_SORTS)[number];

/** One album of the library, as the share screen lists it. The pictures of an album are not part of this: only what the album picker needs. */
export interface MediaLibraryAlbum {
  id: string;
  name: string;
  description: string | null;
  assetCount: number;
  updatedAt: string | null;
}

export interface MediaLibrarySearchResult {
  items: MediaLibraryAsset[];
  /**
   * How many matches are KNOWN through this page: the pages before it, full, plus this page's items. It is the whole count only when
   * `totalIsExact` is true (this was the last page). Immich's own `assets.total` is the count of THIS page, not of the whole search
   * (measured on the stage, 2026-12-07: size 5 gave 5, 5, 2 for 12 pictures), so it is not used.
   */
  total: number;
  /** True when `total` is the whole count of the search: there is no next page. */
  totalIsExact: boolean;
  page: number;
  /** The next page number, or null when this was the last. */
  nextPage: number | null;
}

/**
 * What a library picture can be attached to: a product, a service ticket (a hibajegy, and the maintenance sheet: the same record) or a
 * worksheet (a munkalap). The right to link, to unlink and to read depends on the KIND (`media-link-access.ts` on the server); the service
 * kinds are for the company's own staff only, never for a partner account.
 */
export const MEDIA_LINK_SUBJECT_TYPES = [
  "PRODUCT",
  "SERVICE_JOB",
  "WORKSHEET",
] as const;
export type MediaLinkSubjectType = (typeof MEDIA_LINK_SUBJECT_TYPES)[number];

/**
 * One picture attached to one OS record. Only the library's asset id is stored; `asset` is what the library says about it NOW, and null
 * when it cannot say (the picture was deleted there, or the library is not reachable): the link is still shown, so nothing vanishes
 * silently. `assetState` says which of the two.
 */
export interface MediaLinkView {
  id: string;
  assetId: string;
  subjectType: MediaLinkSubjectType;
  subjectId: string;
  /** The record's name today (the product name), for a list that shows links of many records. Null when the record is gone. */
  subjectLabel: string | null;
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  asset: MediaLibraryAsset | null;
  assetState: "ok" | "missing" | "unavailable";
}

export interface MediaLinkCreateInput {
  assetId: string;
  subjectType: MediaLinkSubjectType;
  subjectId: string;
  note?: string;
}
