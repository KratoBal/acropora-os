import type { MediaShareState } from "./media-share.js";

/**
 * THE SHARE LINKS' LOG, READ (task mediatar-megosztas-naplo, acrobot 68293). Every making and every revoking of a share link is a row of
 * `MediaShareEvent`, written in the same transaction as the link; this is how a person with `mediatar.share` (OWNER and ADMIN by their
 * role) reads them back: who, when, which pictures or album, until when, and what the link's state is now.
 *
 * The link's ADDRESS never appears here: the address holds the secret key that opens the pictures, and a log is read to answer "who
 * shared what", not to open it again. The share list (`GET /mediatar/shares`) is the place of the address.
 */
export const MEDIA_SHARE_EVENT_KINDS = ["CREATED", "REVOKED"] as const;
export type MediaShareEventKind = (typeof MEDIA_SHARE_EVENT_KINDS)[number];

/** At most this many rows on one page. */
export const MEDIA_SHARE_LOG_MAX_PAGE_SIZE = 100;

/** `GET /mediatar/share-log`: every filter optional, all of them together (AND). */
export interface MediaShareLogQuery {
  linkId?: string;
  /** The rows that name this picture (a picture link that has it). */
  assetId?: string;
  albumId?: string;
  /** Who made or revoked (the row's actor). */
  actorId?: string;
  kind?: MediaShareEventKind;
  /** ISO time, inclusive. */
  from?: string;
  /** ISO time, exclusive. */
  to?: string;
  /** 1-based; the default is 1. */
  page?: number;
  /** 1 to 100; the default is 50. */
  size?: number;
}

export interface MediaShareLogEntry {
  id: string;
  kind: MediaShareEventKind;
  at: string;
  actorId: string | null;
  /** Null when the account was removed (the row stays, the name goes). */
  actorName: string | null;
  linkId: string;
  /** `ALBUM` when the link names an album, `ASSETS` when it names pictures. */
  linkKind: "ASSETS" | "ALBUM";
  /** The pictures a picture link named when the row was written; empty for an album link. */
  assetIds: string[];
  albumId: string | null;
  /** The album's name when the row was written (the library's album can be renamed later). */
  albumName: string | null;
  /** The collection a picture link was made from, as it was named then (a snapshot: the pictures are in `assetIds`); null for any other link. */
  collectionId: string | null;
  collectionName: string | null;
  /** On a CREATED row of an album link: the sender acknowledged that the link shows the album as it is while it lives. */
  liveAlbumAcknowledged: boolean;
  expiresAt: string | null;
  /** The link as it is NOW (a CREATED row of a link revoked since says REVOKED here). */
  link: {
    state: MediaShareState;
    revokedAt: string | null;
    revokedByName: string | null;
    allowDownload: boolean;
    hasPassword: boolean;
    description: string | null;
  };
}

export interface MediaShareLogPage {
  items: MediaShareLogEntry[];
  /** Every row the filters match, not only this page. */
  total: number;
  page: number;
  size: number;
}

/** The people who appear in the log as actors, for the filter of the screen. */
export interface MediaShareLogActor {
  id: string;
  name: string | null;
}
