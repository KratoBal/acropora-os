import { Injectable, UnprocessableEntityException } from "@nestjs/common";
import type {
  MediaDownloadLogResponse,
  MediaDownloadVariant,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient } from "./immich.client.js";
import { MediaDownloadRepository } from "./media-download.repository.js";
import { MEDIA_UPLOAD_LIMITS } from "@acropora/types";

import {
  MediaUploadRejected,
  prepareUploadImage,
} from "./upload/media-upload-image.js";
import { httpFor } from "./mediatar.service.js";

/** One picture handed out: the bytes, the type, and the file name the browser saves it under. */
export interface MediaDownloadFile {
  bytes: Buffer;
  contentType: string;
  fileName: string;
}

const CLEAN_MESSAGE: Record<string, string> = {
  unsupported_type:
    "Ezt a fájltípust nem tudom megtisztítva letölteni (csak JPEG, PNG, HEIC és WebP képet). Az eredetit csak az viheti el, akinek megosztási joga van.",
  unreadable_metadata:
    "A kép adatai nem olvashatók biztosan, ezért tisztított másolatot nem adok: nem tudnám garantálni, hogy a helyadat és a sorozatszám kikerül belőle. Az eredetit csak az viheti el, akinek megosztási joga van.",
  too_many_pixels: "A kép túl nagy ahhoz, hogy megtisztítva letölthető legyen.",
  too_large: "A kép túl nagy ahhoz, hogy megtisztítva letölthető legyen.",
  empty: "A könyvtár üres fájlt adott ennél a képnél.",
};

/** A name the browser may save a file under: no path, no control character, no quote; a Hungarian letter stays. */
export function safeFileName(raw: string | null | undefined): string {
  const cleaned = (raw ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"\\/:*?<>|]+/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120);
  return cleaned || "kep";
}

/**
 * THE DOWNLOAD AT ORIGINAL SIZE (card 39bb3232, barracuda's survey 2026-12-08 section 4). The OS pulls the original from the library and hands it out
 * itself, in one of two copies: CLEANED (the upload's cleaner, `prepareUploadImage`: GPS, device, author and free text out, the orientation kept; a
 * picture it cannot read with certainty is refused, never handed out half-cleaned) or ORIGINAL (as stored, with its metadata; the controller
 * holds that to the narrow right). Every picture handed out is a row of the log; a refusal or a library failure leaves none.
 */
/** One playback start per person and video in this window is a row of the log (task os-mediatar-video-lejatszas; acrobot: a short window). */
export const PLAYBACK_LOG_WINDOW_MS = 60 * 60_000;

@Injectable()
export class MediaDownloadService {
  constructor(
    private readonly client: ImmichClient,
    private readonly downloads: MediaDownloadRepository,
  ) {}

  /**
   * A VIDEO'S PLAYBACK STARTED (task os-mediatar-video-lejatszas, barracuda on #3358): the bytes may be the ORIGINAL with its metadata (an
   * h264 `.mp4` Immich does not transcode), so the start is logged as a download is: who, which video, how big, when. Once per person
   * and video in `PLAYBACK_LOG_WINDOW_MS`; the player's seeking (a range that does not start at 0) is not a start.
   */
  async notePlayback(
    assetId: string,
    userId: string,
    bytes: number,
    at: Date = new Date(),
  ): Promise<boolean> {
    return this.downloads.recordPlayback({
      assetId,
      actorId: userId,
      bytes,
      at,
      windowMs: PLAYBACK_LOG_WINDOW_MS,
    });
  }

  async download(
    assetId: string,
    variant: MediaDownloadVariant,
    userId: string,
  ): Promise<MediaDownloadFile> {
    const asset = await this.inLibrary(() => this.client.asset(assetId));
    const original = await this.inLibrary(() => this.client.original(assetId));
    const stem = safeFileName(asset.fileName);
    let file: MediaDownloadFile;
    if (variant === "ORIGINAL") {
      file = {
        bytes: original.bytes,
        contentType: original.contentType,
        fileName: stem,
      };
    } else {
      // the cleaner works IN PLACE, on a copy: the library's buffer is never the one a half-cleaned refusal could leave changed
      const copy = Buffer.from(original.bytes);
      try {
        // the upload's cleaner, and the device's make, model, software and lens out too: this copy leaves the company
        const prepared = prepareUploadImage(copy, MEDIA_UPLOAD_LIMITS, {
          withoutDevice: true,
        });
        const base = stem.replace(/\.[^.]*$/, "") || "kep";
        file = {
          bytes: copy,
          contentType: prepared.contentType,
          fileName: `${base}-tisztitott.${prepared.extension}`,
        };
      } catch (error) {
        if (error instanceof MediaUploadRejected)
          throw new UnprocessableEntityException({
            message:
              CLEAN_MESSAGE[error.code] ??
              "A képet nem tudom megtisztítva letölteni.",
            code: `cannot_clean_${error.code}`,
          });
        throw error;
      }
    }
    await this.downloads.record({
      assetId,
      variant,
      bytes: file.bytes.length,
      actorId: userId,
    });
    return file;
  }

  /** The log, newest first (the narrow right: the controller holds it). */
  async log(
    filter: { assetId?: string; page?: number; size?: number } = {},
  ): Promise<MediaDownloadLogResponse> {
    const page = filter.page ?? 1;
    const size = Math.min(filter.size ?? 50, 200);
    const { rows, total } = await this.downloads.list({
      assetId: filter.assetId,
      page,
      size,
    });
    return {
      items: rows.map((r) => ({ ...r, at: r.at.toISOString() })),
      page,
      size,
      total,
    };
  }

  private async inLibrary<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
  }
}
