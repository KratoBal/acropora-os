import type {
  MediaLibraryAlbum,
  MediaLibraryAsset,
  MediaLibrarySearchQuery,
  MediaLibrarySearchResult,
  MediaLibraryStatus,
  MediaLibraryThumbnailSize,
} from "@acropora/types";

/** A picture's bytes and its type, as the library sent them (`image/jpeg`, `image/webp`; the stub's are `image/svg+xml`). */
export interface MediaLibraryImage {
  bytes: Buffer;
  contentType: string;
}

/**
 * What the OS asks the library to make: a link to individual pictures (`assetIds`) OR to a whole album (`albumId`), never both. The library
 * never shows the pictures' own metadata through it.
 */
export interface MediaLibraryShareRequest {
  assetIds?: string[];
  albumId?: string;
  /** ISO 8601; required by the OS, so a link that never expires is not made. */
  expiresAt: string;
  // NO `allowDownload`: a link never lets the receiver download the original (it holds the place and the device); the field is not the
  // caller's to set, `immich-http.client.ts` sends `false` for every link.
  /** Passed to the library and never kept by the OS. */
  password?: string;
  description?: string;
}

/** The original file of an asset: the bytes as stored and the content type the library says. */
export interface MediaLibraryOriginal {
  bytes: Buffer;
  contentType: string;
}

/**
 * A video's playback answer, as the library streams it (task os-mediatar-video-lejatszas): the status (206 for a range), the type and
 * length the library declared, and the body as a stream (a video is never read into memory). `cancel` stops the library's answer, for a
 * viewer who left. Immich answers its transcoded copy when it has one, and the ORIGINAL file when it has none (`playbackVideo` in v3.4.2:
 * `encodedVideoPath || originalPath`), so the caller must check the type before it passes anything on.
 */
export interface MediaLibraryVideoStream {
  status: 200 | 206;
  contentType: string;
  contentLength: number | null;
  contentRange: string | null;
  body: ReadableStream<Uint8Array>;
  cancel(): void;
}

/** What the library answers: its own id of the link, and the secret key that makes the address (`<public address>/share/<key>`). */
export interface MediaLibrarySharedLink {
  id: string;
  key: string;
}

/**
 * THE SEAM BETWEEN THE OS AND THE MEDIA LIBRARY. Two implementations: the real one over HTTP (`immich-http.client.ts`) and a test double
 * (`immich-stub.client.ts`) that answers from a small fixed list. The OS code asks for `ImmichClient` and does not know which it got;
 * the mode comes from the environment (`immich.config.ts`), and the stub is what runs unless the live mode is asked for.
 *
 * Slices 1 and 2: the health check, the search and the thumbnail. The share link joins this interface in a later slice.
 */
/**
 * A library asset with WHERE ITS FILE LIES (task mediatar-projektek-s3): Immich's `originalPath` (the path inside the library's own
 * container) and the external library it was read from (`libraryId`; null for a picture uploaded into the library, which is never a
 * NAS project file). Only the video projects read this: a project folder is told by the path, nothing else.
 */
export interface MediaLibraryAssetSource {
  asset: MediaLibraryAsset;
  originalPath: string;
  libraryId: string | null;
}

/** One page of a path search: the library's own paging, as the search's (`total` exact only on the last page). */
export interface MediaLibraryPathPage {
  items: MediaLibraryAssetSource[];
  total: number;
  totalIsExact: boolean;
  page: number;
  nextPage: number | null;
}

export abstract class ImmichClient {
  /** Is the library there, the key accepted, and which version. Never throws: an unreachable server is an answer, not an error. */
  abstract status(): Promise<MediaLibraryStatus>;
  /** Search the library. Throws `ImmichApiError` (with a code) when the library cannot answer. */
  abstract search(
    query: MediaLibrarySearchQuery,
  ): Promise<MediaLibrarySearchResult>;
  /** One asset's details (right `asset.read`). Throws `ImmichApiError` (`not_found` when the library no longer has it). */
  abstract asset(id: string): Promise<MediaLibraryAsset>;
  /** A thumbnail or a preview of one asset. Throws `ImmichApiError` (`not_found` when the library no longer has it). */
  abstract thumbnail(
    id: string,
    size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage>;
  /**
   * The ORIGINAL file of one asset, with all its metadata (right `asset.download`). Only the OS's own download uses it, and only after it has cleaned
   * the copy or checked the narrow right. Throws `ImmichApiError` (`not_found` when the library no longer has it; `bad_response` over the size limit).
   */
  abstract original(id: string): Promise<MediaLibraryOriginal>;
  /**
   * A video's playback (right `asset.view`), whole or one byte range (`range` is one `bytes=<from>-<to>` range, as the browser sends it,
   * or null). Throws `ImmichApiError` (`not_found` for a picture, or an asset the library does not have).
   */
  abstract videoPlayback(
    id: string,
    range: string | null,
  ): Promise<MediaLibraryVideoStream>;
  /** The library's albums (right `album.read`), newest change first. */
  abstract albums(): Promise<MediaLibraryAlbum[]>;
  /** One album (right `album.read`); `not_found` when the library has no such album. */
  abstract album(id: string): Promise<MediaLibraryAlbum>;
  /**
   * The ids of the albums one asset is in (right `album.read`): the tagging's album gate. An asset the library does not have is in no
   * album (an empty list, as Immich answers). Throws `ImmichApiError` when the library cannot answer: the caller then sends nothing.
   */
  abstract albumsOfAsset(assetId: string): Promise<string[]>;
  /** Makes a link to pictures or to an album (right `sharedLink.create`). Never shows the pictures' metadata, never allows upload. */
  abstract createSharedLink(
    request: MediaLibraryShareRequest,
  ): Promise<MediaLibrarySharedLink>;
  /** Removes ONE link by its library id (right `sharedLink.delete`). `not_found` when the library no longer has it. */
  abstract deleteSharedLink(id: string): Promise<void>;
  /**
   * The assets whose file path CONTAINS `pathPart` (right `asset.read`), newest first. The library's match is loose (case and accents
   * ignored, `_` and `%` are wildcards there), so the caller checks every path it gets back; this only narrows what is fetched.
   */
  abstract searchByPath(
    pathPart: string,
    page: number,
    size: number,
  ): Promise<MediaLibraryPathPage>;
  /** One asset with its path and library (right `asset.read`); `not_found` when the library no longer has it. */
  abstract assetSource(id: string): Promise<MediaLibraryAssetSource>;
}
