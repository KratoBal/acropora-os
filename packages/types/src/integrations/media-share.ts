/**
 * THE MEDIATAR'S SHARE LINKS (task os-mediatar-menu, share links; acrobot's decision 68170). A link gives anyone who holds it the pictures it
 * names, so the rules are the OS's, not the form's: the expiry is REQUIRED (7 days by default, 30 at most), a password is optional, downloads
 * are off unless asked for, the pictures' own metadata (EXIF, which holds the place) is never shown, and every making and every revoking is a
 * row of the log (who, when, which pictures, the expiry). The OS revokes only the links IT made: the library key's other links are not seen.
 */
export const MEDIA_SHARE_DEFAULT_DAYS = 7;
export const MEDIA_SHARE_MAX_DAYS = 30;
export const MEDIA_SHARE_MAX_ASSETS = 50;

/** `ACTIVE`, `EXPIRED` (the expiry passed) or `REVOKED` (a person took it back; the row stays, it is the log). */
export const MEDIA_SHARE_STATES = ["ACTIVE", "EXPIRED", "REVOKED"] as const;
export type MediaShareState = (typeof MEDIA_SHARE_STATES)[number];

/** `POST /mediatar/shares`. Every picture is checked in the library first; a picture it does not have is 404 and nothing is made. */
export interface MediaShareCreateInput {
  assetIds: string[];
  /** 1 to 30; the default is 7. */
  expiresInDays?: number;
  /** Optional. Passed to the library and never stored; the row only remembers that there is one. */
  password?: string;
  /** Off unless true. */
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
  assetIds: string[];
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
