/**
 * THE MEDIATAR'S SHARE LINKS (task os-mediatar-menu, share links; acrobot's decision 68170). A link gives anyone who holds it the pictures it
 * names, so the rules are the OS's, not the form's: the expiry is REQUIRED (7 days by default, 30 at most), a password is optional, downloads
 * are off unless asked for, the pictures' own metadata (EXIF, which holds the place) is never shown, and every making and every revoking is a
 * row of the log (who, when, which pictures, the expiry). The OS revokes only the links IT made: the library key's other links are not seen.
 */
export const MEDIA_SHARE_DEFAULT_DAYS = 7;
/** An ALBUM link keeps showing what is put into the album until it expires, so its default is shorter (acrobot 68231); the 1 to 30 range is the same. */
export const MEDIA_SHARE_DEFAULT_ALBUM_DAYS = 3;
export const MEDIA_SHARE_MAX_DAYS = 30;
export const MEDIA_SHARE_MAX_ASSETS = 50;

/** `ACTIVE`, `EXPIRED` (the expiry passed) or `REVOKED` (a person took it back; the row stays, it is the log). */
export const MEDIA_SHARE_STATES = ["ACTIVE", "EXPIRED", "REVOKED"] as const;
export type MediaShareState = (typeof MEDIA_SHARE_STATES)[number];

/**
 * `POST /mediatar/shares`: EXACTLY ONE of `assetIds` (1 to 50 pictures) and `albumId` (a whole album). Every picture, or the album, is
 * checked in the library first; one it does not have is 404 and nothing is made. An ALBUM link shows the album as it is while the link
 * lives: a picture added to the album later is seen by whoever holds the address too.
 */
export interface MediaShareCreateInput {
  assetIds?: string[];
  albumId?: string;
  /**
   * REQUIRED (true) with `albumId`, refused (400) without: an album link shows the album as it is while the link lives, so a picture put in
   * later is seen by whoever holds the address. The sender must say they know it (acrobot 68231, barracuda 68228); the log row records it.
   */
  acknowledgeLiveAlbum?: boolean;
  /** 1 to 30; the default is 7 for pictures and 3 for an album. */
  expiresInDays?: number;
  /** Optional. Passed to the library and never stored; the row only remembers that there is one. */
  password?: string;
  /** Only `false` is accepted: a link never lets the receiver download the original, `true` is refused (400 `download_not_allowed`). */
  allowDownload?: boolean;
  description?: string;
}

/**
 * `POST /mediatar/collections/:id/shares` (card 93949ded): a link made from a COLLECTION. It is a SNAPSHOT: the link names the pictures the
 * collection has at that moment (the same kind of link as a picture link, with the same rules), and does NOT follow the collection later. A
 * picture put into the collection afterwards is not on the link; a picture taken out afterwards stays on it until the link expires or is
 * revoked. A collection over `MEDIA_SHARE_MAX_ASSETS` pictures is refused (400 `collection_too_large`), an empty one too (`collection_empty`);
 * a picture the library has lost is left out (the link's `assetIds` says how many went). Nothing else is new: expiry, password and the
 * refusal of a downloadable link are the picture link's.
 */
export interface MediaCollectionShareInput {
  /** 1 to 30; the default is 7, as for pictures. */
  expiresInDays?: number;
  password?: string;
  /** Only `false` is accepted, as for every link. */
  allowDownload?: boolean;
  description?: string;
}

/**
 * One link as the screen shows it. `url` is the address the receiver opens: it holds the secret key, so only who has `mediatar.share`
 * ever receives it.
 */
export interface MediaShareLinkView {
  id: string;
  url: string;
  /** The pictures a picture link names; empty for an album link. */
  assetIds: string[];
  /** The album an album link names, and its name when the link was made; null for a picture link. */
  albumId: string | null;
  albumName: string | null;
  /** The collection a picture link was made from (a snapshot of its pictures, in `assetIds`) and its name then; null for any other link. */
  collectionId: string | null;
  collectionName: string | null;
  expiresAt: string;
  allowDownload: boolean;
  hasPassword: boolean;
  description: string | null;
  state: MediaShareState;
  createdAt: string;
  createdByName: string | null;
  revokedAt: string | null;
  revokedByName: string | null;
}
