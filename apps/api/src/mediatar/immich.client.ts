import type {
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
 * THE SEAM BETWEEN THE OS AND THE MEDIA LIBRARY. Two implementations: the real one over HTTP (`immich-http.client.ts`) and a test double
 * (`immich-stub.client.ts`) that answers from a small fixed list. The OS code asks for `ImmichClient` and does not know which it got;
 * the mode comes from the environment (`immich.config.ts`), and the stub is what runs unless the live mode is asked for.
 *
 * Slices 1 and 2: the health check, the search and the thumbnail. The share link joins this interface in a later slice.
 */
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
}
