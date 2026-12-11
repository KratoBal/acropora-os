import { ImmichApiError } from "../immich-api.error.js";
import { immichApiKey, immichApiUrl, immichMode } from "../immich.config.js";
import { MEDIA_TAGGING_ALBUM_ENV } from "../tags/media-tagging.config.js";

/**
 * THE UPLOAD'S OWN SETTINGS (card 56d7a410, barracuda 68789), apart from the library's reading key:
 *
 *   IMMICH_UPLOAD_API_KEY   the key of a SEPARATE upload user in Immich, with exactly two rights: asset.upload and albumAsset.create
 *                           (measured on the stage Immich 2026-12-08: such a key can upload and put its own upload into an album it may
 *                           edit, and nothing else: it cannot read, delete, list or rename). NOT the business key of IMMICH_API_KEY.
 *   IMMICH_UPLOAD_ALBUM_ID  the ONE album the pictures go into; the upload user is an EDITOR of it, and of no other album.
 *
 * Both unset: no upload, and the screen shows no upload button. The library address and the live mode are the reading connection's
 * (IMMICH_BASE_URL, IMMICH_API_MODE=live); in the stub mode there is no upload.
 *
 * THE TAGGING ALBUM IS REFUSED BY THE CODE (barracuda 68789): an upload album that is the same as MEDIA_TAGGING_ALBUM_ID would send every
 * uploaded picture, people on it or not, to the AI provider. That album is the person's statement that a picture has no people on it,
 * so an upload must never land there by a setting. The same id turns the upload off, and the module says so at the start, loudly.
 * SINCE 2026-12-11 (task os-mediatar-cimkezes-albumok; Balázs, OS thread, msg 1580890284081021019 and 1580890462011531275) the upload album
 * CAN be tagged, but only by its own switch in the Mediatár settings: a logged decision with a reason (`media.tagging-album.set`), never
 * by an env value that happens to equal the default tagging album. This refusal keeps exactly that difference.
 */
export const IMMICH_UPLOAD_API_KEY_ENV = "IMMICH_UPLOAD_API_KEY";
export const IMMICH_UPLOAD_ALBUM_ENV = "IMMICH_UPLOAD_ALBUM_ID";
/** Uploads are slow on a NAS: one call may take two minutes. */
export const UPLOAD_TIMEOUT_MS = 120_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MediaUploadSettings {
  apiUrl: string;
  apiKey: string;
  albumId: string;
  timeoutMs: number;
}

export type MediaUploadConfig =
  | { enabled: true; settings: MediaUploadSettings }
  /** `loud`: a setting that is wrong, not merely absent; the start logs it as an error. */
  | { enabled: false; reason: string; loud: boolean };

export function mediaUploadConfig(
  environment: NodeJS.ProcessEnv = process.env,
): MediaUploadConfig {
  // literal reads, so the env-template coverage spec sees the names
  const rawKey = environment.IMMICH_UPLOAD_API_KEY?.trim();
  const rawAlbum = environment.IMMICH_UPLOAD_ALBUM_ID?.trim();
  if (!rawKey && !rawAlbum)
    return { enabled: false, reason: "the upload is not set up", loud: false };
  if (immichMode(environment.IMMICH_API_MODE) !== "live")
    return {
      enabled: false,
      reason: "the media library runs in the stub mode: no upload",
      loud: false,
    };
  if (!rawKey || !rawAlbum)
    return {
      enabled: false,
      reason: `${IMMICH_UPLOAD_API_KEY_ENV} and ${IMMICH_UPLOAD_ALBUM_ENV} go together; one of them is missing`,
      loud: true,
    };
  if (!UUID.test(rawAlbum))
    return {
      enabled: false,
      reason: `${IMMICH_UPLOAD_ALBUM_ENV} is not an album id (a UUID)`,
      loud: true,
    };
  const albumId = rawAlbum.toLowerCase();
  const taggingAlbum =
    environment[MEDIA_TAGGING_ALBUM_ENV]?.trim().toLowerCase();
  if (taggingAlbum && taggingAlbum === albumId)
    return {
      enabled: false,
      reason: `${IMMICH_UPLOAD_ALBUM_ENV} is the tagging album (${MEDIA_TAGGING_ALBUM_ENV}): uploads must never go to the AI provider by a setting, so the upload is OFF`,
      loud: true,
    };
  if (rawKey === environment.IMMICH_API_KEY?.trim())
    return {
      enabled: false,
      reason: `${IMMICH_UPLOAD_API_KEY_ENV} is the reading key (IMMICH_API_KEY): the upload needs its own user and key`,
      loud: true,
    };
  try {
    return {
      enabled: true,
      settings: {
        apiUrl: immichApiUrl(environment.IMMICH_BASE_URL),
        apiKey: immichApiKey(rawKey),
        albumId,
        timeoutMs: UPLOAD_TIMEOUT_MS,
      },
    };
  } catch (error) {
    return {
      enabled: false,
      reason:
        error instanceof ImmichApiError
          ? (error.detail ?? error.code).replace(
              "IMMICH_API_KEY",
              IMMICH_UPLOAD_API_KEY_ENV,
            )
          : "the upload settings cannot be read",
      loud: true,
    };
  }
}
