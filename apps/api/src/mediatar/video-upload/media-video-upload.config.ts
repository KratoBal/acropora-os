import { isAbsolute } from "node:path";

import {
  mediaUploadConfig,
  type MediaUploadSettings,
} from "../upload/media-upload.config.js";

/**
 * THE VIDEO UPLOAD'S SETTINGS (card 3c51d89f, task os-mediatar-video-feltoltes; plan exchange-out/mediatar-video-feltoltes-terv.md v2). It is built on the
 * picture upload's (the same upload user and album, the same library address): no picture upload, no video upload. On top of that:
 *
 *   MEDIATAR_VIDEO_UPLOAD_ENABLED   exactly `true`; anything else is off.
 *   MEDIATAR_VIDEO_TEMP_DIR         where the chunks and the put-together file live: an ABSOLUTE path, a NAMED VOLUME with free space measured, not
 *                                   the container's writable layer; and ONE shared volume if the API ever runs in more than one instance (the
 *                                   chunks of one upload must all land where its `complete` reads them). Unset: the upload is OFF, loudly: there
 *                                   is no default folder, a video must not silently fill the container's own disk.
 *
 * A third thing decides it, and it is not a setting: a metadata CLEANER must be installed (the next change). Without one a video would reach the NAS
 * with its GPS and its device, so the service is off whatever the two settings say (the module says so at the start).
 */
export const MEDIATAR_VIDEO_UPLOAD_ENV = "MEDIATAR_VIDEO_UPLOAD_ENABLED";
export const MEDIATAR_VIDEO_TEMP_DIR_ENV = "MEDIATAR_VIDEO_TEMP_DIR";

/** The background job's heartbeat, and how long it may be silent before the row is failed (a process that stopped, not one that started later). */
export const VIDEO_HEARTBEAT_MS = 15_000;
export const VIDEO_HEARTBEAT_STALE_MS = 90_000;
/** A finished (DONE, FAILED, ABORTED) upload's folder stays this long: a FAILED one may be restarted from its chunks meanwhile. */
export const VIDEO_KEEP_AFTER_FINISH_MS = 24 * 60 * 60 * 1000;
/** A folder with no database row is removed only when it is older than this (the row is written before the folder, so this is a second safety). */
export const VIDEO_ORPHAN_MIN_AGE_MS = 10 * 60 * 1000;

/** The time the library call may take: the size over this rate plus a minute, never more than the cap; and a socket silent for the idle time is cut. */
export const VIDEO_IMMICH_MIN_BYTES_PER_SECOND = 5 * 1024 * 1024;
export const VIDEO_IMMICH_TIMEOUT_BASE_MS = 60_000;
export const VIDEO_IMMICH_TIMEOUT_CAP_MS = 30 * 60_000;
export const VIDEO_IMMICH_IDLE_MS = 60_000;

export function videoImmichTimeoutMs(sizeBytes: number): number {
  return Math.min(
    VIDEO_IMMICH_TIMEOUT_CAP_MS,
    VIDEO_IMMICH_TIMEOUT_BASE_MS +
      Math.ceil(sizeBytes / VIDEO_IMMICH_MIN_BYTES_PER_SECOND) * 1000,
  );
}

export type MediaVideoUploadConfig =
  | { enabled: true; tempDir: string; settings: MediaUploadSettings }
  /** `loud`: a setting that is wrong, not merely absent; the start logs it as an error. */
  | { enabled: false; reason: string; loud: boolean };

export function mediaVideoUploadConfig(
  environment: NodeJS.ProcessEnv = process.env,
): MediaVideoUploadConfig {
  // literal reads, so the env-template coverage spec sees the names
  const flag = environment.MEDIATAR_VIDEO_UPLOAD_ENABLED?.trim();
  const rawDir = environment.MEDIATAR_VIDEO_TEMP_DIR?.trim();
  if (flag !== "true")
    return {
      enabled: false,
      reason: `${MEDIATAR_VIDEO_UPLOAD_ENV} is not exactly "true"`,
      loud: false,
    };
  const picture = mediaUploadConfig(environment);
  if (!picture.enabled)
    return {
      enabled: false,
      reason: `the picture upload is off (${picture.reason}): no video upload`,
      loud: picture.loud,
    };
  if (!rawDir || !isAbsolute(rawDir))
    return {
      enabled: false,
      reason: `${MEDIATAR_VIDEO_TEMP_DIR_ENV} must be an absolute path (a named volume with free space): there is no default folder`,
      loud: true,
    };
  return { enabled: true, tempDir: rawDir, settings: picture.settings };
}
