import { open } from "node:fs/promises";
import type { Readable } from "node:stream";

import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  MEDIA_UPLOAD_VIDEO_KINDS,
  MEDIA_VIDEO_UPLOAD_LIMITS,
  type MediaUploadVideoKind,
  type MediaVideoUploadStatus,
  type MediaVideoUploadView,
} from "@acropora/types";

import { IpRateLimiter } from "../../common/ip-rate-limit.js";
import { ImmichApiError } from "../immich-api.error.js";
import {
  isTransient,
  generatedName,
  takenAt,
} from "../upload/media-upload.service.js";
import {
  type ImmichVideoAnswer,
  type ImmichVideoFile,
} from "./immich-video-upload.client.js";
import { MediaVideoUploadAudit } from "./media-video-upload.audit.js";
import {
  VIDEO_HEARTBEAT_MS,
  VIDEO_HEARTBEAT_STALE_MS,
  VIDEO_KEEP_AFTER_FINISH_MS,
  VIDEO_ORPHAN_MIN_AGE_MS,
} from "./media-video-upload.config.js";
import {
  VideoPrepareError,
  type VideoPreparer,
} from "./media-video-upload.preparer.js";
import {
  ChunkTooLargeError,
  ChunkTooShortError,
  type VideoUploadStorage,
} from "./media-video-upload.storage.js";
import {
  MediaVideoUploadStore,
  VideoReserveRefused,
  type VideoUploadRow,
} from "./media-video-upload.store.js";

/** The parts the video upload runs on; `null` (no parts) is the upload OFF. */
export interface VideoUploadParts {
  storage: VideoUploadStorage;
  preparer: VideoPreparer;
  /** The library: the video as one request, and the album step (the picture route's uploader holds it). */
  library: {
    upload(file: ImmichVideoFile): Promise<ImmichVideoAnswer>;
    addToAlbum(assetId: string): Promise<"added" | "already">;
  };
}
export const MEDIA_VIDEO_UPLOAD_PARTS = Symbol("MEDIA_VIDEO_UPLOAD_PARTS");

/**
 * The disk one upload may take, as a multiple of the video's size: the chunks, the put-together file and the cleaned copy (plan v2/2, v2/6). The
 * reservation is made at the start and taken off the volume's free bytes together with every other running upload's.
 */
export const VIDEO_DISK_FACTOR = 3;
/** The retries and the restart pause of the album step (the picture route's rule: a failure that may pass is tried once more). */
const ALBUM_RETRY_PAUSE_MS = 300;

const CONTENT_TYPES: Record<
  MediaUploadVideoKind,
  ImmichVideoFile["contentType"]
> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
};

const notFound = () =>
  new NotFoundException({
    message: "Nincs ilyen feltöltés.",
    code: "not_found",
  });

/** Budapest calendar day, YYYY-MM-DD: the daily quota turns over at local midnight. */
export function budapestDayOf(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** A reservation or a restart that was refused, as the answer the person gets. */
export function refusalError(error: VideoReserveRefused): HttpException {
  const refusal: Record<
    VideoReserveRefused["refusal"],
    [HttpStatus, string, string]
  > = {
    ALREADY_RUNNING: [
      HttpStatus.CONFLICT,
      "already_running",
      "Már fut egy videó-feltöltésed: fejezd be, vagy szakítsd meg.",
    ],
    BUSY: [
      HttpStatus.TOO_MANY_REQUESTS,
      "busy",
      "Most két videó töltődik fel: próbáld újra, ha az egyik kész.",
    ],
    DAILY_QUOTA: [
      HttpStatus.TOO_MANY_REQUESTS,
      "daily_quota",
      "Elérted a napi videó-keretedet (a megszakított feltöltések is számítanak).",
    ],
    NO_SPACE: [
      HttpStatus.SERVICE_UNAVAILABLE,
      "no_space",
      "Most nincs elég hely a videó fogadására: próbáld újra később.",
    ],
  };
  const [status, code, message] = refusal[error.refusal];
  return new HttpException({ message, code }, status);
}

/** The second look found the upload no longer UPLOADING. */
class ChunkRefusedError extends Error {}

export interface VideoUploadInit {
  sizeBytes: number;
  extension: string;
  lastModified?: string;
}

/**
 * THE CHUNKED VIDEO UPLOAD (card 3c51d89f; plan exchange-out/mediatar-video-feltoltes-terv.md v2). The person asks for an upload (`init`: the size and
 * the kind; the limits and the disk are reserved in one transaction), sends the chunks (`putChunk`, each idempotent), asks the server to finish it
 * (`complete`: a 202 at once, the work runs in the background), and follows the state. The rules the plan fixed:
 * - every route reads the row by (id, person); another person's id is a 404;
 * - `complete` is ONE conditional update (UPLOADING -> PROCESSING): a second one finds it taken and changes nothing, so two of them make one library call;
 * - a chunk is written to a temporary file and renamed, its bytes are counted as they stream, a chunk of a PROCESSING upload is a 409;
 * - the daily bytes count the RESERVATION (an aborted or failed upload has used it), and the running-upload limits are held by the database;
 * - nothing reaches the library without the cleaner: no cleaner, no upload (the parts are null).
 */
@Injectable()
export class MediaVideoUploadService {
  private readonly logger = new Logger("MediaVideoUploadService");
  /** The chunk requests: 512 chunks make a 4 GiB video, so the limit is a large separate number; the bytes are bounded by the reservation. */
  private readonly chunkLimiter = new IpRateLimiter(1500, 6000, 60 * 60 * 1000);

  constructor(
    private readonly store: MediaVideoUploadStore,
    private readonly audit: MediaVideoUploadAudit,
    @Inject(MEDIA_VIDEO_UPLOAD_PARTS)
    private readonly parts: VideoUploadParts | null,
  ) {}

  /** The clock; a test sets it. */
  now: () => Date = () => new Date();

  private need(): VideoUploadParts {
    if (!this.parts)
      throw new ServiceUnavailableException({
        message: "A videó feltöltése nincs beállítva.",
        code: "not_configured",
      });
    return this.parts;
  }

  private async view(row: VideoUploadRow): Promise<MediaVideoUploadView> {
    const parts = this.need();
    return {
      id: row.id,
      state: row.state,
      sizeBytes: row.sizeBytes,
      chunkBytes: row.chunkBytes,
      chunkCount: row.chunkCount,
      receivedChunks: await parts.storage.listChunks(row.id),
      assetId: row.assetId,
      failureCode: row.failureCode,
      extension: row.extension as MediaUploadVideoKind,
      lastModified: row.lastModified?.getTime() ?? null,
    };
  }

  async status(userId: string): Promise<MediaVideoUploadStatus> {
    const base = {
      kinds: [...MEDIA_UPLOAD_VIDEO_KINDS],
      maxBytes: MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes,
      chunkBytes: MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes,
      dailyBytes: MEDIA_VIDEO_UPLOAD_LIMITS.dailyBytes,
    };
    if (!this.parts)
      return { enabled: false, ...base, current: null, failed: null };
    const active = await this.store.findActiveOf(userId);
    // a FAILED upload whose chunks are kept is shown only when nothing is running (a new upload was started: the failed one is no longer what the person is looking at)
    const kept = active ? null : await this.store.findKeptFailedOf(userId);
    return {
      enabled: true,
      ...base,
      current: active ? await this.view(active) : null,
      failed: kept ? await this.view(kept) : null,
    };
  }

  async init(
    userId: string,
    input: VideoUploadInit,
  ): Promise<MediaVideoUploadView> {
    const parts = this.need();
    const limits = MEDIA_VIDEO_UPLOAD_LIMITS;
    if (
      !Number.isInteger(input.sizeBytes) ||
      input.sizeBytes < 1 ||
      input.sizeBytes > limits.maxBytes
    )
      throw new BadRequestException({
        message: `A videó legfeljebb ${Math.round(limits.maxBytes / 1024 ** 3)} GiB lehet.`,
        code: "size_not_allowed",
      });
    if (
      !(MEDIA_UPLOAD_VIDEO_KINDS as readonly string[]).includes(input.extension)
    )
      throw new BadRequestException({
        message: "Csak mp4 vagy mov videó tölthető fel.",
        code: "kind_not_allowed",
      });
    const now = this.now();
    // the person's OLDER kept FAILED uploads go before the reservation: the panel shows (and, on a new upload, discards) only the newest, and an older one's chunks would hold
    // the disk next to the new upload until the sweeper's 24 hours (barracuda on #3383). The newest stays: it is what the person may still restart.
    const [, ...older] = await this.store.listKeptFailedOf(userId);
    for (const stale of older)
      if (await this.store.abort(userId, stale.id, now))
        await parts.storage.remove(stale.id);
    try {
      const row = await this.store.reserve({
        userId,
        sizeBytes: input.sizeBytes,
        chunkBytes: limits.chunkBytes,
        chunkCount: Math.ceil(input.sizeBytes / limits.chunkBytes),
        extension: input.extension,
        lastModified: takenAt(input.lastModified, now),
        reservedBytes: input.sizeBytes * VIDEO_DISK_FACTOR,
        reservedOn: budapestDayOf(now),
        now,
        limits: {
          perUser: limits.perUser,
          total: limits.total,
          dailyBytes: limits.dailyBytes,
        },
        freeBytes: await parts.storage.freeBytes(),
      });
      await parts.storage.ensure(row.id);
      return this.view(row);
    } catch (error) {
      if (!(error instanceof VideoReserveRefused)) throw error;
      throw refusalError(error);
    }
  }

  async get(userId: string, id: string): Promise<MediaVideoUploadView> {
    this.need();
    const row = await this.store.findOwned(userId, id);
    if (!row) throw notFound();
    return this.view(row);
  }

  /** The chunk's expected length: the full chunk, or what is left for the last one. */
  private expectedLength(row: VideoUploadRow, n: number): number {
    return n < row.chunkCount - 1
      ? row.chunkBytes
      : row.sizeBytes - row.chunkBytes * (row.chunkCount - 1);
  }

  async putChunk(
    userId: string,
    id: string,
    n: number,
    body: Readable,
  ): Promise<void> {
    const parts = this.need();
    if (!this.chunkLimiter.hit(userId))
      throw new HttpException(
        {
          message: "Túl sok darab érkezett: próbáld újra később.",
          code: "rate_limited",
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const row = await this.store.findOwned(userId, id);
    if (!row) throw notFound();
    if (!Number.isInteger(n) || n < 0 || n >= row.chunkCount)
      throw new BadRequestException({
        message: "Ilyen sorszámú darab nincs ebben a feltöltésben.",
        code: "chunk_out_of_range",
      });
    if (row.state !== "UPLOADING")
      throw new ConflictException({
        message:
          row.state === "PROCESSING"
            ? "A feltöltés már feldolgozás alatt van."
            : "Ez a feltöltés már lezárult.",
        code: "not_uploading",
      });
    try {
      await parts.storage.writeChunk(
        id,
        n,
        body,
        this.expectedLength(row, n),
        async () => {
          // the upload may have moved on (complete) while this chunk was coming: a second look just before it is put in place
          const fresh = await this.store.findOwned(userId, id);
          if (!fresh || fresh.state !== "UPLOADING")
            throw new ChunkRefusedError();
        },
      );
    } catch (error) {
      if (error instanceof ChunkRefusedError)
        throw new ConflictException({
          message: "A feltöltés közben már feldolgozásba került.",
          code: "not_uploading",
        });
      if (error instanceof ChunkTooLargeError)
        throw new PayloadTooLargeException({
          message: "A darab hosszabb a vártnál.",
          code: "chunk_too_large",
        });
      if (error instanceof ChunkTooShortError)
        throw new BadRequestException({
          message: "A darab rövidebb a vártnál.",
          code: "chunk_too_short",
        });
      throw new BadRequestException({
        message: "A darab érkezése megszakadt.",
        code: "chunk_interrupted",
      });
    }
    await this.store.touch(id, this.now());
  }

  async complete(userId: string, id: string): Promise<MediaVideoUploadView> {
    const parts = this.need();
    const row = await this.store.findOwned(userId, id);
    if (!row) throw notFound();
    if (row.state === "UPLOADING" || row.state === "FAILED") {
      const held = new Set(await parts.storage.listChunks(id));
      const missing: number[] = [];
      for (let n = 0; n < row.chunkCount; n += 1)
        if (!held.has(n)) missing.push(n);
      if (missing.length > 0)
        throw new ConflictException({
          message: "Még nem érkezett meg minden darab.",
          code: "chunks_missing",
          missing: missing.slice(0, 50),
        });
      let started = false;
      try {
        started = await this.store.startProcessing(userId, id, this.now(), {
          perUser: MEDIA_VIDEO_UPLOAD_LIMITS.perUser,
          total: MEDIA_VIDEO_UPLOAD_LIMITS.total,
        });
      } catch (error) {
        if (error instanceof VideoReserveRefused) throw refusalError(error);
        throw error;
      }
      if (started)
        void this.process(userId, id).catch((error: unknown) =>
          this.logger.error(
            `the video upload ${id} stopped unexpectedly: ${String(error)}`,
          ),
        );
    }
    // a second complete (or one on a DONE upload) finds the state taken and answers with it
    const fresh = await this.store.findOwned(userId, id);
    return this.view(fresh ?? row);
  }

  async abort(userId: string, id: string): Promise<MediaVideoUploadView> {
    const parts = this.need();
    const row = await this.store.findOwned(userId, id);
    if (!row) throw notFound();
    if (row.state === "PROCESSING")
      throw new ConflictException({
        message: "A feltöltés feldolgozás alatt van, nem szakítható meg.",
        code: "processing",
      });
    if (await this.store.abort(userId, id, this.now()))
      await parts.storage.remove(id);
    const fresh = await this.store.findOwned(userId, id);
    return this.view(fresh ?? row);
  }

  private async fail(
    id: string,
    code: string,
    parts: VideoUploadParts,
  ): Promise<void> {
    // the put-together and cleaned copies go FIRST, and only then does the row say FAILED: a restart is accepted the moment it says so, and a restarted run
    // puts its own copies in the same folder, which this cleanup would otherwise delete under it (measured 2026-12-09: the album test hung once in a while,
    // `ENOENT ... assembled -> work/clean`). The chunks stay (a restartable failure is restarted from them). A process that dies between the two leaves the
    // row PROCESSING, and the sweeper fails it by its stale heartbeat.
    await parts.storage.removeWork(id).catch(() => undefined);
    await this.store.finish(id, "FAILED", this.now(), { failureCode: code });
  }

  /** The background job: put together, check, clean, send, album, audit. Its heartbeat tells the sweeper it is alive. */
  private async process(userId: string, id: string): Promise<void> {
    const parts = this.need();
    const beat = setInterval(
      () => void this.store.heartbeat(id, this.now()).catch(() => undefined),
      VIDEO_HEARTBEAT_MS,
    );
    beat.unref();
    try {
      const row = await this.store.findOwned(userId, id);
      if (!row) return;
      const extension = row.extension as MediaUploadVideoKind;
      const assembled = await parts.storage.assemble(id, row.chunkCount);
      if (assembled.bytes !== row.sizeBytes)
        return await this.fail(id, "size_mismatch", parts);
      if (!(await looksLikeIsoMedia(assembled.path)))
        return await this.fail(id, "not_a_video", parts);
      const prepared = await parts.preparer.prepare({
        inputPath: assembled.path,
        workDir: parts.storage.workDir(id),
        extension,
        sizeBytes: assembled.bytes,
      });
      const fileName = generatedName(prepared.extension);
      const sent = await parts.library.upload({
        path: prepared.path,
        size: prepared.sizeBytes,
        fileName,
        contentType: CONTENT_TYPES[prepared.extension],
        takenAt: takenAt(String(row.lastModified?.getTime() ?? ""), this.now()),
      });
      const status = sent.duplicate ? "duplicate" : "created";
      let album: "added" | "already";
      try {
        album = await this.putInAlbum(parts, sent.id);
      } catch (error) {
        const reason =
          error instanceof ImmichApiError ? error.code : "unknown_error";
        this.logger.error(
          `the video ${sent.id} reached the library but not the album (${reason}): the same upload can be restarted`,
        );
        await this.audit
          .record(userId, {
            assetId: sent.id,
            status,
            album: "failed",
            reason,
            fileName,
            bytes: prepared.sizeBytes,
            extension: prepared.extension,
          })
          .catch(() => undefined);
        return await this.fail(id, "album_failed", parts);
      }
      await this.audit.record(userId, {
        assetId: sent.id,
        status,
        album,
        fileName,
        bytes: prepared.sizeBytes,
        extension: prepared.extension,
      });
      await this.store.finish(id, "DONE", this.now(), { assetId: sent.id });
      await parts.storage.remove(id);
    } catch (error) {
      await this.fail(id, failureCodeOf(error, this.logger), parts);
    } finally {
      clearInterval(beat);
    }
  }

  private async putInAlbum(
    parts: VideoUploadParts,
    assetId: string,
  ): Promise<"added" | "already"> {
    try {
      return await parts.library.addToAlbum(assetId);
    } catch (error) {
      if (!(error instanceof ImmichApiError) || !isTransient(error))
        throw error;
      await new Promise<void>((resolve) =>
        setTimeout(resolve, ALBUM_RETRY_PAUSE_MS),
      );
      return parts.library.addToAlbum(assetId);
    }
  }

  /** The sweeper's round (plan v2/4): abandoned uploads, processing rows whose heartbeat stopped, the folders of finished uploads, and folders with no row. */
  async sweep(): Promise<{
    abandoned: number;
    failedStale: number;
    removedFinished: number;
    removedOrphans: number;
  }> {
    if (!this.parts)
      return {
        abandoned: 0,
        failedStale: 0,
        removedFinished: 0,
        removedOrphans: 0,
      };
    const storage = this.parts.storage;
    const now = this.now();
    const abandoned = await this.store.abandonUploading(
      new Date(now.getTime() - MEDIA_VIDEO_UPLOAD_LIMITS.abandonAfterMs),
      now,
    );
    for (const id of abandoned) await storage.remove(id);
    const stale = await this.store.failStaleProcessing(
      new Date(now.getTime() - VIDEO_HEARTBEAT_STALE_MS),
      now,
    );
    const finished = await this.store.finishedBefore(
      new Date(now.getTime() - VIDEO_KEEP_AFTER_FINISH_MS),
    );
    for (const id of finished) await storage.remove(id);
    // the chunks of a FAILED upload held its disk reservation: now they are gone
    await this.store.release(finished);
    // a folder with NO row at all is an orphan; a PROCESSING one is never touched
    const folders = await storage.listFolders();
    const states = await this.store.statesOf(folders.map((f) => f.id));
    let orphans = 0;
    for (const folder of folders) {
      if (states.has(folder.id)) continue;
      if (now.getTime() - folder.mtimeMs < VIDEO_ORPHAN_MIN_AGE_MS) continue;
      await storage.remove(folder.id);
      orphans += 1;
    }
    return {
      abandoned: abandoned.length,
      failedStale: stale.length,
      removedFinished: finished.length,
      removedOrphans: orphans,
    };
  }
}

/** The first bytes of an ISO media file: a box whose type (bytes 4-8) is `ftyp`. Only a pre-filter: the probe in the cleaner is the real decision. */
async function looksLikeIsoMedia(path: string): Promise<boolean> {
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(12);
    const { bytesRead } = await handle.read(head, 0, 12, 0);
    return bytesRead >= 12 && head.subarray(4, 8).toString("latin1") === "ftyp";
  } finally {
    await handle.close();
  }
}

function failureCodeOf(error: unknown, logger: Logger): string {
  if (error instanceof VideoPrepareError) return error.code;
  if (error instanceof ImmichApiError) {
    if (error.code === "timeout") return "library_timeout";
    if (error.code === "unauthorized" || error.code === "forbidden")
      return "library_refused";
    return "library_unreachable";
  }
  logger.error(
    `a video upload failed on an unexpected error: ${String(error)}`,
  );
  return "internal_error";
}
