import { randomBytes } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";

import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  MEDIA_UPLOAD_KINDS,
  MEDIA_UPLOAD_LIMITS,
  type MediaUploadResult,
  type MediaUploadStatus,
} from "@acropora/types";

import { IpRateLimiter } from "../../common/ip-rate-limit.js";
import { MEDIA_TAGGING_ALBUM } from "../tags/media-tagging.config.js";
import { ImmichApiError } from "../immich-api.error.js";
import { ImmichUploader } from "./immich-upload.client.js";
import {
  MediaUploadRejected,
  prepareUploadImage,
} from "./media-upload-image.js";
import { MediaUploadRepository } from "./media-upload.repository.js";

/** The uploader the module made from the settings, or null when the upload is off (the reason is logged at the start). */
export const MEDIA_UPLOADER = Symbol("MEDIA_UPLOADER");

/** How many pictures are cleaned and sent at once, across all users: each holds up to one file (50 MB) in memory. */
/** The pause before the album call is tried once more (a call that may pass: the library did not answer, or answered 5xx or unreadably). */
export const ALBUM_RETRY_PAUSE_MS = 300;

/** Whether an error of the library's may pass on a second try: it did not answer or answered badly; a refusal (key, permission, missing) will not. */
export function isTransient(error: ImmichApiError): boolean {
  return (
    error.code === "unreachable" ||
    error.code === "timeout" ||
    error.code === "upstream_error" ||
    error.code === "bad_response"
  );
}

const AT_ONCE = 2;
/** How many may wait for their turn; past it a new one is refused, and the browser tries it again later. */
const MAX_WAITING = 20;

export interface UploadedTempFile {
  path: string;
  size: number;
  /** The browser's last-modified time of the file, when it sent one. */
  lastModified?: string;
}

/**
 * THE UPLOAD, ONE PICTURE A REQUEST (card 56d7a410). The file arrives on the disk (multer writes it, with a 50 MB cap), and here:
 *   1. its turn: at most two pictures are processed at once, so memory stays bounded however many people upload;
 *   2. it is read, checked and cleaned in place (`prepareUploadImage`: the kind by its bytes, the pixel count, the location, author, owner
 *      and serial fields), written back over the temporary file, and the memory is let go;
 *   3. it goes to the library under a GENERATED name, from the disk, and into the target album (the item's own `success` decides);
 *   4. an audit row keeps who uploaded which library picture;
 *   5. the temporary file is deleted, whatever happened.
 * The tagging is NOT started: a picture uploaded here is not sent to the AI provider unless a person does that separately.
 */
@Injectable()
export class MediaUploadService {
  private readonly logger = new Logger("MediaUploadService");
  /** Per person: 300 pictures an hour; everybody together 600. One service in the process, so one count. */
  private readonly limiter = new IpRateLimiter(300, 600, 60 * 60 * 1000);
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    @Inject(MEDIA_UPLOADER) private readonly uploader: ImmichUploader | null,
    @Inject(MEDIA_TAGGING_ALBUM) private readonly taggingAlbum: string | null,
    private readonly repository: MediaUploadRepository,
  ) {}

  status(): MediaUploadStatus {
    return {
      enabled: this.uploader !== null,
      kinds: [...MEDIA_UPLOAD_KINDS],
      maxBytes: MEDIA_UPLOAD_LIMITS.maxBytes,
      maxPixels: MEDIA_UPLOAD_LIMITS.maxPixels,
      albumId: this.uploader?.albumId ?? null,
    };
  }

  /** Before multer reads a byte: is the upload on, and is this person within the limit. */
  admit(userId: string): void {
    this.target();
    // every attempt counts, a file refused later too: it slows trying file after file (barracuda 68813), and the message says so
    if (!this.limiter.hit(userId))
      throw new HttpException(
        {
          message:
            "Elérted az óránként 300 kép feltöltési korlátját (az elutasított próbálkozások is beleszámítanak). Próbáld újra később.",
          code: "rate_limited",
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
  }

  async upload(
    userId: string,
    file: UploadedTempFile | undefined,
  ): Promise<MediaUploadResult> {
    try {
      if (!file)
        throw new BadRequestException({
          message: "Nincs fájl a kérésben.",
          code: "no_file",
        });
      const uploader = this.target();
      await this.turn();
      try {
        return await this.process(userId, uploader, file);
      } finally {
        this.release();
      }
    } finally {
      if (file) await unlink(file.path).catch(() => undefined);
    }
  }

  /**
   * The uploader, refusing the DEFAULT tagging album here too, at every call: an env value cannot put uploads into it (barracuda 68789).
   * Tagging the upload album is the logged per-album switch's (task os-mediatar-cimkezes-albumok), not this.
   */
  private target(): ImmichUploader {
    if (!this.uploader)
      throw new ServiceUnavailableException({
        message: "A feltöltés nincs beállítva.",
        code: "not_configured",
      });
    if (
      this.taggingAlbum &&
      this.uploader.albumId.toLowerCase() === this.taggingAlbum.toLowerCase()
    ) {
      this.logger.error("the upload album is the tagging album: refused");
      throw new ServiceUnavailableException({
        message: "A feltöltés nincs beállítva.",
        code: "not_configured",
      });
    }
    return this.uploader;
  }

  private async process(
    userId: string,
    uploader: ImmichUploader,
    file: UploadedTempFile,
  ): Promise<MediaUploadResult> {
    let prepared;
    {
      const bytes = await readFile(file.path);
      try {
        prepared = prepareUploadImage(bytes);
      } catch (error) {
        if (error instanceof MediaUploadRejected)
          throw new BadRequestException({
            message: error.userMessage,
            code: error.code,
          });
        throw error;
      }
      await writeFile(file.path, bytes);
    }
    const fileName = generatedName(prepared.extension);
    const sent = await uploader.upload({
      path: file.path,
      fileName,
      contentType: prepared.contentType,
      takenAt: takenAt(file.lastModified),
    });
    const status = sent.duplicate ? "duplicate" : "created";
    let album: MediaUploadResult["album"];
    try {
      album = await this.putInAlbum(uploader, sent.id);
    } catch (error) {
      // the picture IS in the library now (the uploader's own, without an album): keep who sent it, and say so in the log, before the error goes on
      const reason =
        error instanceof ImmichApiError ? error.code : "unknown_error";
      this.logger.error(
        `the picture ${sent.id} reached the library but not the album (${reason}): it stays in the uploader's own library until the same file is sent again`,
      );
      await this.repository
        .recordOrphan(
          userId,
          {
            assetId: sent.id,
            status,
            kind: prepared.kind,
            fileName,
            removed: prepared.removed,
          },
          file.size,
          reason,
        )
        .catch(() => {
          this.logger.error(
            `the audit row of the albumless picture ${sent.id} could not be written`,
          );
        });
      throw error;
    }
    const result: MediaUploadResult = {
      assetId: sent.id,
      status,
      album,
      kind: prepared.kind,
      fileName,
      removed: prepared.removed,
    };
    await this.repository.record(userId, result, file.size);
    return result;
  }

  /**
   * The second call of the upload. A failure that may pass (the library did not answer, or answered 5xx / unreadably) is tried once more after a
   * short pause: putting a picture into an album twice is safe, the library says `duplicate`, read as `already`. A refusal (no permission, a missing
   * album) is final at once, a second try would be refused the same way.
   */
  private async putInAlbum(
    uploader: ImmichUploader,
    assetId: string,
  ): Promise<MediaUploadResult["album"]> {
    try {
      return await uploader.addToAlbum(assetId);
    } catch (error) {
      if (!(error instanceof ImmichApiError) || !isTransient(error))
        throw error;
      this.logger.warn(
        `the album call for ${assetId} failed (${error.code}): once more`,
      );
      await new Promise<void>((resolve) =>
        setTimeout(resolve, ALBUM_RETRY_PAUSE_MS),
      );
      return uploader.addToAlbum(assetId);
    }
  }

  private async turn(): Promise<void> {
    if (this.running < AT_ONCE) {
      this.running += 1;
      return;
    }
    if (this.waiting.length >= MAX_WAITING)
      throw new HttpException(
        {
          message:
            "Most sok kép vár feldolgozásra. Próbáld újra egy perc múlva.",
          code: "busy",
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running -= 1;
  }
}

/** `acropora-20261208-101530-3f9a1c.jpg`: the time of the upload and six random hex digits; never the user's own name. */
export function generatedName(extension: string, now = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace("T", "-")
    .slice(0, 15);
  return `acropora-${stamp}-${randomBytes(3).toString("hex")}.${extension}`;
}

/** The browser's last-modified time when it is a sane date (not in the future, not before 1990); otherwise now. */
export function takenAt(raw: string | undefined, now = new Date()): Date {
  const ms = raw === undefined ? NaN : Number(raw);
  const when = Number.isFinite(ms) ? new Date(ms) : new Date(raw ?? "");
  const time = when.getTime();
  if (Number.isNaN(time) || time > now.getTime() || time < Date.UTC(1990, 0, 1))
    return now;
  return when;
}
