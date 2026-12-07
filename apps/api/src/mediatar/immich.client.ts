import type {
  MediaLibrarySearchQuery,
  MediaLibrarySearchResult,
  MediaLibraryStatus,
} from "@acropora/types";

/**
 * THE SEAM BETWEEN THE OS AND THE MEDIA LIBRARY. Two implementations: the real one over HTTP (`immich-http.client.ts`) and a test double
 * (`immich-stub.client.ts`) that answers from a small fixed list. The OS code asks for `ImmichClient` and does not know which it got;
 * the mode comes from the environment (`immich.config.ts`), and the stub is what runs unless the live mode is asked for.
 *
 * Slice 1 is the health check and the search. The thumbnail and the share link are the next slices; they join this interface then.
 */
export abstract class ImmichClient {
  /** Is the library there, the key accepted, and which version. Never throws: an unreachable server is an answer, not an error. */
  abstract status(): Promise<MediaLibraryStatus>;
  /** Search the library. Throws `ImmichApiError` (with a code) when the library cannot answer. */
  abstract search(
    query: MediaLibrarySearchQuery,
  ): Promise<MediaLibrarySearchResult>;
}
