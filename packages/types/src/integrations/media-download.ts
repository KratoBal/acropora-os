/**
 * THE DOWNLOAD OF A LIBRARY PICTURE AT ITS ORIGINAL SIZE (card 39bb3232, task os-mediatar-letoltes; barracuda's survey 2026-12-08, section 4).
 *
 * The original file of a picture comes from a phone with its WHOLE metadata: the place (GPS), the device and often its serial number, the exact time,
 * an author and free text. So the OS serves it itself, in two copies:
 *  - CLEANED, for everyone who may see the library (`mediatar.view`): the same file with those fields taken out and the orientation kept (the cleaner of
 *    the upload, `prepareUploadImage`: a picture whose metadata cannot be read with certainty is refused, never handed out half-cleaned);
 *  - ORIGINAL, with its metadata, for the narrow right (`mediatar.view` AND `mediatar.share`: OWNER and ADMIN).
 * Every picture handed out is a row of the log: who, which picture, which copy, how big, when. A share link never lets the receiver download
 * (`allowDownload` is always false: #3310).
 *  - PLAYBACK (task os-mediatar-video-lejatszas, barracuda on #3358, acrobot's decision): a video played in the OS. Immich plays its
 *    transcoded copy, or the ORIGINAL when it made none (an h264 `.mp4` it does not transcode), with its metadata, and the OS cannot tell
 *    which: so every start of a playback is a row, once per person and video in a short window (seeking writes none). `bytes` is the
 *    video's whole size as the library declared it (0 when it did not).
 */
export const MEDIA_DOWNLOAD_VARIANTS = [
  "CLEANED",
  "ORIGINAL",
  "PLAYBACK",
] as const;
export type MediaDownloadVariant = (typeof MEDIA_DOWNLOAD_VARIANTS)[number];

/** One row of the download log, as the screen reads it. */
export interface MediaDownloadLogEntry {
  id: string;
  /** The library's asset id. */
  assetId: string;
  variant: MediaDownloadVariant;
  /** Which size was handed out: `original` today. */
  size: string;
  bytes: number;
  /** ISO 8601. */
  at: string;
  actorId: string | null;
  actorName: string | null;
}

/** `GET /mediatar/downloads`: a page of the log, newest first, in the shape of the share log's page. */
export interface MediaDownloadLogResponse {
  items: MediaDownloadLogEntry[];
  page: number;
  size: number;
  total: number;
}
