/**
 * THE MEDIATAR'S OWN VIEW OF THE MEDIA LIBRARY (task os-mediatar-menu, slice 1).
 *
 * The OS does not copy media: the files stay in Immich (on the NAS), and the OS asks Immich through its API. These types are what the OS
 * keeps of that conversation: a small, stable shape that does not leak Immich's whole response (paths on the NAS, owner records, face
 * data), so a menu, a link to an OS record and a share link all build on the same few fields.
 *
 * The fields were read from Immich's own OpenAPI document (release v3.4.2, 2026-11-18; the `AssetResponseDto`, `ExifResponseDto`,
 * `MetadataSearchDto`, `SmartSearchDto`, `SearchResponseDto`, `ServerVersionResponseDto` schemas), not guessed: docs/mediatar-immich.md.
 */

export const MEDIA_TYPES = ["IMAGE", "VIDEO", "AUDIO", "OTHER"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/** One asset (a photo or a video) as the Mediatar shows it. `id` is Immich's asset id (a UUID): the only key the OS stores. */
export interface MediaAsset {
  id: string;
  type: MediaType;
  fileName: string;
  /** The local date and time it was taken, as Immich derives it from the file (an ISO-like text, no time zone). */
  takenLocal: string;
  width: number | null;
  height: number | null;
  /** Videos only, in milliseconds (Immich's unit); null for a picture. */
  durationMs: number | null;
  fileSizeBytes: number | null;
  city: string | null;
  country: string | null;
  description: string | null;
  isFavorite: boolean;
  /** Immich lists the file but cannot find it on disk (the NAS share is not mounted, the file was moved). */
  isOffline: boolean;
}

/** What a search can ask. `text` is a natural-language search (Immich's smart search); without it the search is by metadata. */
export interface MediaSearchQuery {
  text?: string;
  fileName?: string;
  type?: MediaType;
  takenAfter?: string;
  takenBefore?: string;
  city?: string;
  country?: string;
  albumIds?: string[];
  /** 1-based. */
  page?: number;
  /** 1 to 200; the default is 50. */
  size?: number;
}

export interface MediaSearchResult {
  items: MediaAsset[];
  /** The number of matches Immich reports for the whole search, not for this page. */
  total: number;
  page: number;
  /** The next page number, or null when this was the last. */
  nextPage: number | null;
}

/** The answer of the health check: reachable and the server's version, or why not. */
export interface MediaServerStatus {
  reachable: boolean;
  /** `major.minor.patch`, from `GET /server/version`. */
  version?: string;
  /** Which kind of client answered: the real one or the test double. A screen can say "demo data". */
  mode: "live" | "stub";
  error?: ImmichApiErrorCode;
}

export type ImmichApiErrorCode =
  | "NOT_CONFIGURED"
  | "INVALID_QUERY"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "HTTP_4XX"
  | "HTTP_5XX"
  | "NETWORK_FAILED"
  | "TIMEOUT"
  | "RESPONSE_INVALID";
