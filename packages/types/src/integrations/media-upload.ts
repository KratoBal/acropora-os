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
