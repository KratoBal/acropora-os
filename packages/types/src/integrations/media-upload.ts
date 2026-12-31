/**
 * UPLOADING PICTURES FROM THE OS INTO THE MEDIA LIBRARY (card 56d7a410; Balázs, 2026-12-08: "gépről töltenénk fel"). The pictures go into
 * ONE target album of the library, through a key of a separate upload user that can do nothing else (measured on the stage Immich: upload
 * and "add to album" only). Every file is checked and cleaned by the API BEFORE it leaves for the NAS: the kind by its bytes, the size,
 * the pixel count from its header, and the location, author, owner and serial-number fields of its metadata.
 */

/** The kinds a picture may be. A new kind (RAW) is one row in the API's kind table and one name here. */
export const MEDIA_UPLOAD_KINDS = ["jpeg", "png", "heic", "webp"] as const;
export type MediaUploadKind = (typeof MEDIA_UPLOAD_KINDS)[number];

/** The file picker's `accept`: the same kinds, by type and (for HEIC, which some browsers report without a type) by extension. */
export const MEDIA_UPLOAD_ACCEPT =
  "image/jpeg,image/png,image/heic,image/heif,image/webp,.heic,.heif";

export const MEDIA_UPLOAD_LIMITS = {
  /** One file, in bytes (50 MB). */
  maxBytes: 50 * 1024 * 1024,
  /** Files in one request: the browser sends them one by one, so each has its own state. */
  filesPerRequest: 1,
  /** Pixels of one picture, read from its header (100 megapixels). */
  maxPixels: 100_000_000,
} as const;

/** `GET /mediatar/upload`: may this deployment upload at all. Without the upload key or album the screen shows no upload. */
export interface MediaUploadStatus {
  enabled: boolean;
  kinds: MediaUploadKind[];
  maxBytes: number;
  maxPixels: number;
  /**
   * The album the pictures go into (`null` when the upload is off). The screen opens it after an upload: the default view is the first
   * album with pictures, and right after a first upload that may be another album, where the new picture is not (Balázs 2026-12-09).
   */
  albumId: string | null;
}

/**
 * The answer of one upload. `duplicate`: the library already had these exact bytes (it answers with the picture it has), which is
 * "already up there", not an error. `album`: whether the picture is in the target album now (`already` when it was before).
 */
export interface MediaUploadResult {
  assetId: string;
  status: "created" | "duplicate";
  album: "added" | "already";
  kind: MediaUploadKind;
  /** The name the library got: generated, never the user's own file name. */
  fileName: string;
  /** The metadata fields taken out before sending (for example `GPS`, `Artist`, `BodySerialNumber`). */
  removed: string[];
}

/**
 * VIDEOS INTO THE MEDIA LIBRARY (card 3c51d89f, task os-mediatar-video-feltoltes; Balázs 2026-12-08: "plusz videók is"). A video is too big for
 * the picture route (50 MiB; the web `/api` proxy keeps a request body in memory up to 64 MiB), so it goes in CHUNKS through the API (the plan:
 * `exchange-out/mediatar-video-feltoltes-terv.md`, v2), is put together and cleaned on the API's disk, and goes to the library as ONE file.
 * A video kind is its own list: the picture list above is not widened (the playback of the finished asset is another task).
 */
export const MEDIA_UPLOAD_VIDEO_KINDS = ["mp4", "mov"] as const;
export type MediaUploadVideoKind = (typeof MEDIA_UPLOAD_VIDEO_KINDS)[number];

/** The file picker's `accept` for a video: the same kinds, by type and by extension (a browser often reports a `.mov` as `video/quicktime`). */
export const MEDIA_UPLOAD_VIDEO_ACCEPT = "video/mp4,video/quicktime,.mp4,.mov";

export const MEDIA_VIDEO_UPLOAD_LIMITS = {
  /** One video, in bytes (4 GiB; acrobot 2026-12-09). */
  maxBytes: 4 * 1024 * 1024 * 1024,
  /** One chunk, in bytes (8 MiB): far under the web proxy's 64 MiB in-memory copy of a request body. */
  chunkBytes: 8 * 1024 * 1024,
  /** What one person may reserve in one Budapest day, in bytes (20 GiB). A reservation counts when it is made: an aborted or failed one has used it. */
  dailyBytes: 20 * 1024 * 1024 * 1024,
  /** Uploads one person may have running (UPLOADING or PROCESSING), and all together. */
  perUser: 1,
  total: 2,
  /** An UPLOADING upload with no chunk for this long is abandoned (its folder is deleted). */
  abandonAfterMs: 24 * 60 * 60 * 1000,
} as const;

/** UPLOADING: chunks are accepted. PROCESSING: put together, cleaned and on its way to the library. DONE, FAILED, ABORTED: finished (a FAILED one may be restarted while its chunks are kept). */
export const MEDIA_VIDEO_UPLOAD_STATES = [
  "UPLOADING",
  "PROCESSING",
  "DONE",
  "FAILED",
  "ABORTED",
] as const;
export type MediaVideoUploadState = (typeof MEDIA_VIDEO_UPLOAD_STATES)[number];

/** What a person sees of one video upload: its state, and which chunks the server has (the client resumes from this). */
export interface MediaVideoUploadView {
  id: string;
  state: MediaVideoUploadState;
  sizeBytes: number;
  chunkBytes: number;
  chunkCount: number;
  /** The chunk numbers (0-based) the server holds. */
  receivedChunks: number[];
  /** Set when DONE: the library's id of the video. */
  assetId: string | null;
  /** Set when FAILED or ABORTED: a short code (`restart`, `cleaner_failed`, `library_unreachable`, ...). */
  failureCode: string | null;
  /**
   * THE FILE'S FINGERPRINT for a resume (barracuda on #3363): the kind and the file's own modification time (epoch ms) as the init stored them. A resume sends
   * the REST of the chunks, so it must be the same file, and the size alone does not say it (two files of one size would be joined into a video that is half
   * one and half the other, and the library's upload key cannot delete it). The screen resumes only when the size, this time and the kind all match. The time
   * is null (or not the file's) where the init could not keep it (a future date, one before 1990 is stored as the day of the init): then the screen does not
   * resume, which is the safe side.
   */
  extension: MediaUploadVideoKind;
  lastModified: number | null;
}

/** `GET /mediatar/upload/video`: is the video upload on here, and the running upload of this person (the screen resumes it). */
export interface MediaVideoUploadStatus {
  enabled: boolean;
  kinds: MediaUploadVideoKind[];
  maxBytes: number;
  chunkBytes: number;
  dailyBytes: number;
  current: MediaVideoUploadView | null;
  /**
   * THE LAST FAILED UPLOAD WHOSE CHUNKS ARE STILL KEPT (until the sweeper's 24 hours): a page opened again shows why it failed, offers the restart where the failure allows it (the
   * chunks are on the server: no new upload of gigabytes) and the discard that frees its disk. Before this a FAILED upload was invisible after a reload (the stage measurement,
   * 2026-12-09): the person could only start over, while the old chunks held their disk. Null when there is none.
   */
  failed: MediaVideoUploadView | null;
}
