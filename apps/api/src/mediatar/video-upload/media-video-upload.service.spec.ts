import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Readable } from "node:stream";

import { HttpException } from "@nestjs/common";
import {
  MEDIA_VIDEO_UPLOAD_LIMITS,
  type MediaVideoUploadState,
} from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import type { ImmichVideoFile } from "./immich-video-upload.client.js";
import {
  MediaVideoUploadAudit,
  type VideoAuditDetail,
} from "./media-video-upload.audit.js";
import {
  VIDEO_HEARTBEAT_STALE_MS,
  VIDEO_KEEP_AFTER_FINISH_MS,
  VIDEO_ORPHAN_MIN_AGE_MS,
} from "./media-video-upload.config.js";
import {
  VideoPrepareError,
  VideoPreparer,
} from "./media-video-upload.preparer.js";
import {
  MediaVideoUploadService,
  VIDEO_DISK_FACTOR,
  budapestDayOf,
  type VideoUploadParts,
} from "./media-video-upload.service.js";
import { VideoUploadStorage } from "./media-video-upload.storage.js";
import {
  MediaVideoUploadStore,
  VIDEO_RESTARTABLE_CODES,
  VideoReserveRefused,
  type VideoReserveInput,
  type VideoUploadRow,
} from "./media-video-upload.store.js";

/*
  THE CHUNKED VIDEO UPLOAD'S RULES (card 3c51d89f; plan v2). The database side is a fake that keeps the rules the SQL holds (the SQL itself is
  held by media-video-upload.integration.spec.ts, which runs in the CI). WHAT TURNS THIS RED: an id of another person answering anything but 404 on
  ANY of the four routes; a chunk accepted over its length, or short, or in a PROCESSING upload; a chunk file left half written; two `complete`s making
  two library calls; a video reaching the library that is not a video, or without the cleaner step; the person's own file name stored anywhere; the
  daily bytes not counting an aborted upload (init, abort, init forever); the sweeper touching a PROCESSING folder, or leaving an orphan or an
  abandoned folder; a FAILED upload that may be restarted refused, or one that may not restarted.
*/
const ALICE = "u-alice";
const BOB = "u-bob";
const NOW = new Date("2026-12-09T10:00:00Z");

/** A small ISO media file: a box of the size and `ftyp`, the brand, then filler up to the length. */
function video(bytes: number): Buffer {
  const out = Buffer.alloc(bytes, 7);
  out.writeUInt32BE(24, 0);
  out.write("ftyp", 4, "latin1");
  out.write("isom", 8, "latin1");
  return out;
}

class FakeStore extends MediaVideoUploadStore {
  rows = new Map<string, VideoUploadRow>();
  /** A test's look at the moment a row is finished, before the change is made. */
  onFinish?: (to: "DONE" | "FAILED") => Promise<void>;
  private active() {
    return [...this.rows.values()].filter(
      (r) => r.state === "UPLOADING" || r.state === "PROCESSING",
    );
  }
  async reserve(input: VideoReserveInput): Promise<VideoUploadRow> {
    const active = this.active();
    if (
      active.filter((a) => a.userId === input.userId).length >=
      input.limits.perUser
    )
      throw new VideoReserveRefused("ALREADY_RUNNING");
    if (active.length >= input.limits.total)
      throw new VideoReserveRefused("BUSY");
    const used = [...this.rows.values()]
      .filter(
        (r) => r.userId === input.userId && r.reservedOn === input.reservedOn,
      )
      .reduce((sum, r) => sum + r.sizeBytes, 0);
    if (used + input.sizeBytes > input.limits.dailyBytes)
      throw new VideoReserveRefused("DAILY_QUOTA");
    // the disk: the active uploads and a FAILED one (its chunks stay until the sweeper cleans them up)
    const held = [...this.rows.values()]
      .filter(
        (r) =>
          r.state === "UPLOADING" ||
          r.state === "PROCESSING" ||
          r.state === "FAILED",
      )
      .reduce((sum, r) => sum + r.reservedBytes, 0);
    if (held + input.reservedBytes > input.freeBytes)
      throw new VideoReserveRefused("NO_SPACE");
    const row: VideoUploadRow = {
      id: randomUUID(),
      userId: input.userId,
      sizeBytes: input.sizeBytes,
      chunkBytes: input.chunkBytes,
      chunkCount: input.chunkCount,
      extension: input.extension,
      lastModified: input.lastModified,
      state: "UPLOADING",
      reservedBytes: input.reservedBytes,
      reservedOn: input.reservedOn,
      assetId: null,
      failureCode: null,
      createdAt: input.now,
      lastActivityAt: input.now,
      processingStartedAt: null,
      heartbeatAt: null,
      finishedAt: null,
    };
    this.rows.set(row.id, row);
    return { ...row };
  }
  async findOwned(userId: string, id: string) {
    const row = this.rows.get(id);
    return row && row.userId === userId ? { ...row } : null;
  }
  async findActiveOf(userId: string) {
    const row = this.active().find((r) => r.userId === userId);
    return row ? { ...row } : null;
  }
  async listKeptFailedOf(userId: string) {
    return [...this.rows.values()]
      .filter(
        (r) =>
          r.userId === userId && r.state === "FAILED" && r.reservedBytes > 0,
      )
      .sort(
        (a, b) =>
          (b.finishedAt?.getTime() ?? 0) - (a.finishedAt?.getTime() ?? 0),
      )
      .map((r) => ({ ...r }));
  }
  async findKeptFailedOf(userId: string) {
    const kept = [...this.rows.values()]
      .filter(
        (r) =>
          r.userId === userId && r.state === "FAILED" && r.reservedBytes > 0,
      )
      .sort(
        (a, b) =>
          (b.finishedAt?.getTime() ?? 0) - (a.finishedAt?.getTime() ?? 0),
      )[0];
    return kept ? { ...kept } : null;
  }
  async touch(id: string, now: Date) {
    const row = this.rows.get(id);
    if (row?.state === "UPLOADING") row.lastActivityAt = now;
  }
  async startProcessing(
    userId: string,
    id: string,
    now: Date,
    limits: { perUser: number; total: number },
  ) {
    const row = this.rows.get(id);
    if (!row || row.userId !== userId) return false;
    if (row.state === "FAILED") {
      if (!VIDEO_RESTARTABLE_CODES.includes(row.failureCode ?? ""))
        return false;
      // a restart makes the row active: the checks of a new upload
      const active = this.active();
      if (active.filter((a) => a.userId === userId).length >= limits.perUser)
        throw new VideoReserveRefused("ALREADY_RUNNING");
      if (active.length >= limits.total) throw new VideoReserveRefused("BUSY");
    } else if (row.state !== "UPLOADING") return false;
    Object.assign(row, {
      state: "PROCESSING",
      processingStartedAt: now,
      heartbeatAt: now,
      lastActivityAt: now,
      failureCode: null,
      finishedAt: null,
    });
    return true;
  }
  async release(ids: string[]) {
    for (const id of ids) {
      const row = this.rows.get(id);
      if (row && ["DONE", "FAILED", "ABORTED"].includes(row.state))
        row.reservedBytes = 0;
    }
  }
  async heartbeat(id: string, now: Date) {
    const row = this.rows.get(id);
    if (row?.state === "PROCESSING") row.heartbeatAt = now;
  }
  async finish(
    id: string,
    to: "DONE" | "FAILED",
    now: Date,
    detail: { assetId?: string; failureCode?: string },
  ) {
    await this.onFinish?.(to);
    const row = this.rows.get(id);
    if (!row || row.state !== "PROCESSING") return false;
    Object.assign(row, {
      state: to,
      finishedAt: now,
      assetId: detail.assetId ?? null,
      failureCode: detail.failureCode ?? null,
    });
    return true;
  }
  async abort(userId: string, id: string, now: Date) {
    const row = this.rows.get(id);
    if (
      !row ||
      row.userId !== userId ||
      !(row.state === "UPLOADING" || row.state === "FAILED")
    )
      return false;
    Object.assign(row, {
      state: "ABORTED",
      finishedAt: now,
      failureCode: "aborted",
    });
    return true;
  }
  async abandonUploading(before: Date, now: Date) {
    const out: string[] = [];
    for (const row of this.rows.values())
      if (row.state === "UPLOADING" && row.lastActivityAt < before) {
        Object.assign(row, {
          state: "ABORTED",
          finishedAt: now,
          failureCode: "abandoned",
        });
        out.push(row.id);
      }
    return out;
  }
  async failStaleProcessing(before: Date, now: Date) {
    const out: string[] = [];
    for (const row of this.rows.values()) {
      const beat = row.heartbeatAt ?? row.processingStartedAt;
      if (row.state === "PROCESSING" && beat !== null && beat < before) {
        Object.assign(row, {
          state: "FAILED",
          finishedAt: now,
          failureCode: "restart",
        });
        out.push(row.id);
      }
    }
    return out;
  }
  async finishedBefore(before: Date) {
    return [...this.rows.values()]
      .filter(
        (r) =>
          ["DONE", "FAILED", "ABORTED"].includes(r.state) &&
          r.finishedAt !== null &&
          r.finishedAt < before,
      )
      .map((r) => r.id);
  }
  async statesOf(ids: string[]) {
    const out = new Map<string, MediaVideoUploadState>();
    for (const id of ids) {
      const row = this.rows.get(id);
      if (row) out.set(id, row.state);
    }
    return out;
  }
}

class TestStorage extends VideoUploadStorage {
  free = 1e12;
  override async freeBytes() {
    return this.free;
  }
}

class FakeAudit extends MediaVideoUploadAudit {
  rows: { userId: string; detail: VideoAuditDetail }[] = [];
  async record(userId: string, detail: VideoAuditDetail) {
    this.rows.push({ userId, detail });
  }
}

class FakePreparer extends VideoPreparer {
  calls = 0;
  failWith: VideoPrepareError | null = null;
  async prepare(input: {
    inputPath: string;
    workDir: string;
    extension: "mp4" | "mov";
    sizeBytes: number;
  }) {
    this.calls += 1;
    if (this.failWith) throw this.failWith;
    const { mkdir, copyFile } = await import("node:fs/promises");
    await mkdir(input.workDir, { recursive: true });
    const path = join(input.workDir, "clean");
    await copyFile(input.inputPath, path);
    return { path, extension: input.extension, sizeBytes: input.sizeBytes };
  }
}

class FakeLibrary {
  uploads: { file: ImmichVideoFile; bytes: Buffer }[] = [];
  albumCalls = 0;
  gate: Promise<void> | null = null;
  uploadError: Error | null = null;
  albumErrors: Error[] = [];
  async upload(file: ImmichVideoFile) {
    if (this.gate) await this.gate;
    if (this.uploadError) throw this.uploadError;
    this.uploads.push({ file, bytes: await readFile(file.path) });
    return { id: "asset-1", duplicate: false };
  }
  async addToAlbum(): Promise<"added" | "already"> {
    this.albumCalls += 1;
    const error = this.albumErrors.shift();
    if (error) throw error;
    return "added";
  }
}

describe("MediaVideoUploadService", () => {
  let root: string;
  let store: FakeStore;
  let storage: TestStorage;
  let audit: FakeAudit;
  let preparer: FakePreparer;
  let library: FakeLibrary;
  let service: MediaVideoUploadService;
  let clock: Date;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "video-upload-spec-"));
    store = new FakeStore();
    storage = new TestStorage(root);
    audit = new FakeAudit();
    preparer = new FakePreparer();
    library = new FakeLibrary();
    clock = new Date(NOW);
    service = new MediaVideoUploadService(store, audit, {
      storage,
      preparer,
      library,
    } as VideoUploadParts);
    service.now = () => clock;
  });
  afterEach(async () => {
    // a background job parked on its gate may still be writing: retry the removal
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 25,
    });
  });

  const init = (user = ALICE, size = 1000, extension = "mp4") =>
    service.init(user, {
      sizeBytes: size,
      extension,
      lastModified: String(NOW.getTime() - 86_400_000),
    });
  const send = (user: string, id: string, n: number, bytes: Buffer) =>
    service.putChunk(user, id, n, Readable.from([bytes]));
  async function until(
    user: string,
    id: string,
    wanted: MediaVideoUploadState,
  ) {
    // a DEADLINE, not a count of looks: on the CI's loaded runner (the whole API suite, minutes long) 300 looks of 10 ms were three seconds, and the album
    // test, which waits through a real retry pause and a restart, ran out of them (#3362, 2026-12-09)
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const view = await service.get(user, id);
      if (view.state === wanted) return view;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`the upload never reached ${wanted}`);
  }
  const code = (error: unknown) =>
    (error as HttpException).getResponse() as { code?: string };
  const refused = (status: number, wantedCode?: string) => (error: unknown) =>
    error instanceof HttpException &&
    error.getStatus() === status &&
    (wantedCode === undefined || code(error).code === wantedCode);

  describe("the start", () => {
    it("reserves the disk as the video's size times the factor, plans the chunks, and creates the folder", async () => {
      const view = await init(ALICE, 20 * 1024 * 1024);
      assert.equal(view.chunkCount, 3);
      assert.equal(view.chunkBytes, MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes);
      assert.deepEqual(view.receivedChunks, []);
      const row = store.rows.get(view.id)!;
      assert.equal(row.reservedBytes, 20 * 1024 * 1024 * VIDEO_DISK_FACTOR);
      assert.equal(row.reservedOn, budapestDayOf(NOW));
      assert.ok((await stat(join(root, view.id))).isDirectory());
    });

    it("the view carries the file's fingerprint for a resume: the kind and the modification time as the init kept them (an impossible time is kept as the day of the init, so the screen will not match it)", async () => {
      const view = await init(ALICE, 1000, "mov");
      assert.equal(view.extension, "mov");
      assert.equal(view.lastModified, NOW.getTime() - 86_400_000);
      assert.equal(
        (await service.get(ALICE, view.id)).lastModified,
        NOW.getTime() - 86_400_000,
      );
      await service.abort(ALICE, view.id);
      const future = await service.init(ALICE, {
        sizeBytes: 1000,
        extension: "mp4",
        lastModified: String(NOW.getTime() + 86_400_000),
      });
      assert.equal(future.lastModified, NOW.getTime());
    });

    it("refuses a size over the limit, a kind that is not mp4 or mov, and no size at all", async () => {
      await assert.rejects(
        init(ALICE, MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes + 1),
        refused(400, "size_not_allowed"),
      );
      await assert.rejects(init(ALICE, 0), refused(400, "size_not_allowed"));
      await assert.rejects(
        init(ALICE, 1000, "mkv"),
        refused(400, "kind_not_allowed"),
      );
      await assert.rejects(
        init(ALICE, 1000, "braw"),
        refused(400, "kind_not_allowed"),
      );
    });

    it("one running upload per person: the second is a 409, and after an abort a new one starts", async () => {
      const first = await init();
      await assert.rejects(init(), refused(409, "already_running"));
      await service.abort(ALICE, first.id);
      await init();
    });

    it("two running uploads in all: the third person waits (429 busy)", async () => {
      await init(ALICE);
      await init(BOB);
      await assert.rejects(init("u-carol"), refused(429, "busy"));
    });

    it("the daily bytes count the RESERVATION: init, abort, init is not a loop that gets around the quota", async () => {
      const big = MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes;
      // 20 GiB a day = five 4 GiB reservations, each aborted at once; the sixth is refused
      for (let i = 0; i < 5; i += 1) {
        const view = await init(ALICE, big);
        await service.abort(ALICE, view.id);
      }
      await assert.rejects(init(ALICE, big), refused(429, "daily_quota"));
      // another person, and the next Budapest day, are not touched
      await init(BOB, big);
      clock = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
      await init(ALICE, big);
    });

    it("refuses when the volume has not the room for the reservation, counting the running uploads' reservations too", async () => {
      storage.free = 1000 * VIDEO_DISK_FACTOR * 1.5;
      await init(ALICE, 1000);
      await assert.rejects(init(BOB, 1000), refused(503, "no_space"));
    });
  });

  describe("another person's upload is a 404, on every route", () => {
    it("get, chunk, complete and abort of A's id by B all answer 404 and change nothing", async () => {
      const view = await init(ALICE, 1000);
      await send(ALICE, view.id, 0, video(1000));
      const before = JSON.stringify(store.rows.get(view.id));
      await assert.rejects(service.get(BOB, view.id), refused(404));
      await assert.rejects(send(BOB, view.id, 0, video(1000)), refused(404));
      await assert.rejects(service.complete(BOB, view.id), refused(404));
      await assert.rejects(service.abort(BOB, view.id), refused(404));
      assert.equal(JSON.stringify(store.rows.get(view.id)), before);
      assert.deepEqual((await service.get(ALICE, view.id)).receivedChunks, [0]);
    });

    it("an id that does not exist is the same 404", async () => {
      await assert.rejects(service.get(ALICE, randomUUID()), refused(404));
    });
  });

  describe("the chunks", () => {
    it("a chunk is stored byte for byte, idempotent (the same number again replaces it), and no temporary file stays", async () => {
      const size = MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes + 500;
      const view = await init(ALICE, size);
      const first = Buffer.alloc(MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes, 1);
      const second = Buffer.alloc(500, 2);
      await send(ALICE, view.id, 1, second);
      await send(ALICE, view.id, 0, first);
      await send(
        ALICE,
        view.id,
        0,
        Buffer.alloc(MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes, 9),
      );
      assert.deepEqual(
        (await service.get(ALICE, view.id)).receivedChunks,
        [0, 1],
      );
      assert.equal((await readFile(join(root, view.id, "0")))[0], 9);
      assert.deepEqual((await readdir(join(root, view.id))).sort(), ["0", "1"]);
    });

    it("a chunk over its length is a 413 and one under it a 400, and neither leaves a file", async () => {
      const view = await init(ALICE, 1000);
      await assert.rejects(
        send(ALICE, view.id, 0, video(1001)),
        refused(413, "chunk_too_large"),
      );
      await assert.rejects(
        send(ALICE, view.id, 0, video(999)),
        refused(400, "chunk_too_short"),
      );
      assert.deepEqual(await readdir(join(root, view.id)), []);
    });

    it("a chunk that is still coming when the upload moves on to PROCESSING is refused before it is put in place (409), and no file is left", async () => {
      const view = await init(ALICE, 1000);
      const racing = new Readable({
        read() {
          // the person's complete (from another request) lands while this chunk's bytes are on the way
          store.rows.get(view.id)!.state = "PROCESSING";
          this.push(video(1000));
          this.push(null);
        },
      });
      await assert.rejects(
        service.putChunk(ALICE, view.id, 0, racing),
        refused(409, "not_uploading"),
      );
      assert.deepEqual(await readdir(join(root, view.id)), []);
    });

    it("the chunk number must be inside the upload: 400 for -1 and for the count", async () => {
      const view = await init(ALICE, 1000);
      await assert.rejects(
        send(ALICE, view.id, -1, video(1000)),
        refused(400, "chunk_out_of_range"),
      );
      await assert.rejects(
        send(ALICE, view.id, 1, video(1000)),
        refused(400, "chunk_out_of_range"),
      );
    });

    it("the last chunk is the rest, and a chunk of a PROCESSING or finished upload is a 409", async () => {
      const size = MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes + 300;
      const view = await init(ALICE, size);
      await assert.rejects(
        send(ALICE, view.id, 1, video(301)),
        refused(413, "chunk_too_large"),
      );
      await assert.rejects(
        send(ALICE, view.id, 1, video(299)),
        refused(400, "chunk_too_short"),
      );
      await send(ALICE, view.id, 1, video(300));
      await send(
        ALICE,
        view.id,
        0,
        video(MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes),
      );
      library.gate = new Promise(() => undefined);
      await service.complete(ALICE, view.id);
      await assert.rejects(
        send(ALICE, view.id, 0, video(MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes)),
        refused(409, "not_uploading"),
      );
    });
  });

  describe("complete", () => {
    it("with a chunk missing: 409 and the missing numbers", async () => {
      const size = MEDIA_VIDEO_UPLOAD_LIMITS.chunkBytes + 300;
      const view = await init(ALICE, size);
      await send(ALICE, view.id, 1, video(300));
      await assert.rejects(
        service.complete(ALICE, view.id),
        (error: unknown) => {
          const body = (error as HttpException).getResponse() as {
            code: string;
            missing: number[];
          };
          return (
            refused(409, "chunks_missing")(error) && body.missing.join() === "0"
          );
        },
      );
    });

    it("answers PROCESSING at once, and the background work puts it together, cleans it, sends it ONCE, records who, and removes the folder", async () => {
      const bytes = video(1000);
      const view = await init(ALICE, 1000, "mov");
      await send(ALICE, view.id, 0, bytes);
      const answer = await service.complete(ALICE, view.id);
      assert.equal(answer.state, "PROCESSING");
      const done = await until(ALICE, view.id, "DONE");
      assert.equal(done.assetId, "asset-1");
      assert.equal(library.uploads.length, 1);
      assert.deepEqual(library.uploads[0]!.bytes, bytes);
      assert.equal(library.uploads[0]!.file.contentType, "video/quicktime");
      assert.match(
        library.uploads[0]!.file.fileName,
        /^acropora-\d{8}-\d{6}-[0-9a-f]{6}\.mov$/,
      );
      assert.equal(preparer.calls, 1);
      assert.deepEqual(
        audit.rows.map((r) => [
          r.userId,
          r.detail.assetId,
          r.detail.status,
          r.detail.album,
        ]),
        [[ALICE, "asset-1", "created", "added"]],
      );
      // the folder is removed right after the row is DONE
      for (
        let i = 0;
        i < 100 && (await stat(join(root, view.id)).catch(() => null));
        i += 1
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      await assert.rejects(stat(join(root, view.id)));
    });

    it("TWO PARALLEL completes make ONE library call, and both answer", async () => {
      const view = await init(ALICE, 1000);
      await send(ALICE, view.id, 0, video(1000));
      let release!: () => void;
      library.gate = new Promise<void>((resolve) => (release = resolve));
      const [a, b] = await Promise.all([
        service.complete(ALICE, view.id),
        service.complete(ALICE, view.id),
      ]);
      assert.equal(a.state, "PROCESSING");
      assert.equal(b.state, "PROCESSING");
      release();
      await until(ALICE, view.id, "DONE");
      assert.equal(library.uploads.length, 1);
      assert.equal(audit.rows.length, 1);
      // a complete on a DONE upload changes nothing and answers with it
      const again = await service.complete(ALICE, view.id);
      assert.equal(again.state, "DONE");
      assert.equal(library.uploads.length, 1);
    });

    it("a file that is not an ISO media file never reaches the cleaner or the library: FAILED not_a_video (final)", async () => {
      const view = await init(ALICE, 1000);
      await send(ALICE, view.id, 0, Buffer.alloc(1000, 65));
      await service.complete(ALICE, view.id);
      const failed = await until(ALICE, view.id, "FAILED");
      assert.equal(failed.failureCode, "not_a_video");
      assert.equal(preparer.calls, 0);
      assert.equal(library.uploads.length, 0);
      // not restartable: another complete leaves it FAILED
      assert.equal((await service.complete(ALICE, view.id)).state, "FAILED");
    });

    it("a cleaner that fails stops the upload with ITS code, and nothing is sent", async () => {
      preparer.failWith = new VideoPrepareError("cleaner_failed");
      const view = await init(ALICE, 1000);
      await send(ALICE, view.id, 0, video(1000));
      await service.complete(ALICE, view.id);
      assert.equal(
        (await until(ALICE, view.id, "FAILED")).failureCode,
        "cleaner_failed",
      );
      assert.equal(library.uploads.length, 0);
    });

    it("a library that is down FAILS the upload as library_unreachable, keeps the chunks, and another complete restarts it to DONE", async () => {
      library.uploadError = new ImmichApiError("unreachable", "POST /assets");
      const view = await init(ALICE, 1000);
      await send(ALICE, view.id, 0, video(1000));
      await service.complete(ALICE, view.id);
      assert.equal(
        (await until(ALICE, view.id, "FAILED")).failureCode,
        "library_unreachable",
      );
      assert.deepEqual((await service.get(ALICE, view.id)).receivedChunks, [0]);
      library.uploadError = null;
      assert.equal(
        (await service.complete(ALICE, view.id)).state,
        "PROCESSING",
      );
      assert.equal((await until(ALICE, view.id, "DONE")).assetId, "asset-1");
    });

    // barracuda's two conditions on #3359 (13:47): a restart BECOMES an active upload
    it("a FAILED upload may restart only where a new upload may start: with another active upload of the same person it is a 409 already_running (not a 500), the row stays FAILED, and it restarts once the other is gone", async () => {
      library.uploadError = new ImmichApiError("unreachable", "POST /assets");
      const a = await init(ALICE, 1000);
      await send(ALICE, a.id, 0, video(1000));
      await service.complete(ALICE, a.id);
      assert.equal(
        (await until(ALICE, a.id, "FAILED")).failureCode,
        "library_unreachable",
      );
      library.uploadError = null;
      const b = await init(ALICE, 1000);
      await assert.rejects(
        service.complete(ALICE, a.id),
        refused(409, "already_running"),
      );
      assert.equal(store.rows.get(a.id)!.state, "FAILED");
      await service.abort(ALICE, b.id);
      assert.equal((await service.complete(ALICE, a.id)).state, "PROCESSING");
      await until(ALICE, a.id, "DONE");
    });

    it("a restart does not take a third place either: with two other uploads active it is a 429 busy", async () => {
      library.uploadError = new ImmichApiError("unreachable", "POST /assets");
      const a = await init(ALICE, 1000);
      await send(ALICE, a.id, 0, video(1000));
      await service.complete(ALICE, a.id);
      await until(ALICE, a.id, "FAILED");
      await init(BOB);
      await init("u-carol");
      await assert.rejects(service.complete(ALICE, a.id), refused(429, "busy"));
      assert.equal(store.rows.get(a.id)!.state, "FAILED");
    });

    it("a FAILED upload's chunks still hold their disk: a new upload that would fit only without them is refused (no_space), and fits once the sweeper has cleaned them up", async () => {
      library.uploadError = new ImmichApiError("unreachable", "POST /assets");
      const a = await init(ALICE, 1000);
      await send(ALICE, a.id, 0, video(1000));
      await service.complete(ALICE, a.id);
      await until(ALICE, a.id, "FAILED");
      // room for ONE reservation only: the FAILED one holds it
      storage.free = 1000 * VIDEO_DISK_FACTOR * 1.5;
      await assert.rejects(init(BOB, 1000), refused(503, "no_space"));
      // the sweeper cleans the finished upload's folder after the keep time and releases its reservation
      clock = new Date(clock.getTime() + VIDEO_KEEP_AFTER_FINISH_MS + 1000);
      await service.sweep();
      assert.equal(store.rows.get(a.id)!.reservedBytes, 0);
      await init(BOB, 1000);
    });

    it("a library that refuses is final (library_refused), a timeout restartable (library_timeout)", async () => {
      library.uploadError = new ImmichApiError(
        "forbidden",
        "POST /assets answered 403",
        403,
      );
      const a = await init(ALICE, 1000);
      await send(ALICE, a.id, 0, video(1000));
      await service.complete(ALICE, a.id);
      assert.equal(
        (await until(ALICE, a.id, "FAILED")).failureCode,
        "library_refused",
      );
      assert.equal((await service.complete(ALICE, a.id)).state, "FAILED");
      await service.abort(ALICE, a.id);
      library.uploadError = new ImmichApiError(
        "timeout",
        "POST /assets: too long",
      );
      const b = await init(ALICE, 1000);
      await send(ALICE, b.id, 0, video(1000));
      await service.complete(ALICE, b.id);
      assert.equal(
        (await until(ALICE, b.id, "FAILED")).failureCode,
        "library_timeout",
      );
      assert.ok(VIDEO_RESTARTABLE_CODES.includes("library_timeout"));
    });

    it("an album step that fails twice leaves the video in the library: an orphan audit row, FAILED album_failed, and the restart heals it (duplicate -> already)", async () => {
      library.albumErrors = [new ImmichApiError("forbidden", "no_permission")];
      const view = await init(ALICE, 1000);
      await send(ALICE, view.id, 0, video(1000));
      await service.complete(ALICE, view.id);
      assert.equal(
        (await until(ALICE, view.id, "FAILED")).failureCode,
        "album_failed",
      );
      assert.deepEqual(
        audit.rows.map((r) => [
          r.detail.assetId,
          r.detail.album,
          r.detail.reason,
        ]),
        [["asset-1", "failed", "forbidden"]],
      );
      assert.equal(
        (await service.complete(ALICE, view.id)).state,
        "PROCESSING",
      );
      await until(ALICE, view.id, "DONE");
      assert.equal(audit.rows.at(-1)!.detail.album, "added");
    });

    it("a FAILED row is visible only AFTER the put-together copies are gone (a restart is accepted the moment it says FAILED, and its own copies must not be deleted under it)", async () => {
      library.albumErrors = [new ImmichApiError("forbidden", "no_permission")];
      const seen: boolean[] = [];
      const view = await init(ALICE, 1000);
      store.onFinish = async (to) => {
        if (to !== "FAILED") return;
        for (const name of ["assembled", "work"])
          seen.push(
            await stat(join(root, view.id, name)).then(
              () => true,
              () => false,
            ),
          );
      };
      await send(ALICE, view.id, 0, video(1000));
      await service.complete(ALICE, view.id);
      await until(ALICE, view.id, "FAILED");
      // the two checks ran, and neither copy existed: the order is cleanup, then FAILED
      assert.deepEqual(seen, [false, false]);
      // and the chunks stayed, for the restart
      assert.deepEqual((await service.get(ALICE, view.id)).receivedChunks, [0]);
    });

    it("the person's own file name is nowhere: not in the row, not in the audit, not in what the library got", async () => {
      const view = await init(ALICE, 1000);
      await send(ALICE, view.id, 0, video(1000));
      await service.complete(ALICE, view.id);
      await until(ALICE, view.id, "DONE");
      const everything =
        JSON.stringify([...store.rows.values()]) +
        JSON.stringify(audit.rows) +
        JSON.stringify(library.uploads.map((u) => u.file));
      assert.doesNotMatch(everything, /holiday|\\.avi|IMG_/i);
      assert.match(library.uploads[0]!.file.fileName, /^acropora-/);
    });
  });

  describe("abort", () => {
    it("removes the folder and finishes the row; a PROCESSING upload cannot be aborted (409)", async () => {
      const view = await init();
      const aborted = await service.abort(ALICE, view.id);
      assert.equal(aborted.state, "ABORTED");
      await assert.rejects(stat(join(root, view.id)));
      const second = await init();
      await send(ALICE, second.id, 0, video(1000));
      library.gate = new Promise(() => undefined);
      await service.complete(ALICE, second.id);
      for (
        const deadline = Date.now() + 30_000;
        Date.now() < deadline && preparer.calls === 0;
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      await assert.rejects(
        service.abort(ALICE, second.id),
        refused(409, "processing"),
      );
    });
  });

  describe("the sweeper", () => {
    const aged = async (id: string, ageMs: number) => {
      const when = new Date(clock.getTime() - ageMs);
      await utimes(join(root, id), when, when);
    };

    it("abandons an UPLOADING upload silent for a day (folder gone), keeps a fresh one", async () => {
      const old = await init(ALICE);
      const fresh = await init(BOB);
      store.rows.get(old.id)!.lastActivityAt = new Date(
        clock.getTime() - MEDIA_VIDEO_UPLOAD_LIMITS.abandonAfterMs - 1000,
      );
      const done = await service.sweep();
      assert.equal(done.abandoned, 1);
      assert.equal(store.rows.get(old.id)!.state, "ABORTED");
      await assert.rejects(stat(join(root, old.id)));
      assert.equal(store.rows.get(fresh.id)!.state, "UPLOADING");
      assert.ok((await stat(join(root, fresh.id))).isDirectory());
    });

    it("fails a PROCESSING row whose HEARTBEAT stopped as `restart`, and leaves one whose heartbeat is fresh alone (its folder too)", async () => {
      const stale = await init(ALICE);
      const alive = await init(BOB);
      for (const id of [stale.id, alive.id])
        Object.assign(store.rows.get(id)!, {
          state: "PROCESSING",
          processingStartedAt: new Date(clock.getTime() - 3_600_000),
        });
      store.rows.get(stale.id)!.heartbeatAt = new Date(
        clock.getTime() - VIDEO_HEARTBEAT_STALE_MS - 1000,
      );
      store.rows.get(alive.id)!.heartbeatAt = new Date(clock.getTime() - 5000);
      await aged(alive.id, 3 * 24 * 3_600_000);
      const done = await service.sweep();
      assert.equal(done.failedStale, 1);
      assert.equal(store.rows.get(stale.id)!.state, "FAILED");
      assert.equal(store.rows.get(stale.id)!.failureCode, "restart");
      assert.equal(store.rows.get(alive.id)!.state, "PROCESSING");
      assert.ok(
        (await stat(join(root, alive.id))).isDirectory(),
        "a PROCESSING folder is never removed, however old",
      );
    });

    it("removes the folder of a finished upload after the keep time, and an orphan folder with no row; a young orphan stays", async () => {
      const finished = await init(ALICE);
      await service.abort(ALICE, finished.id).catch(() => undefined);
      store.rows.get(finished.id)!.finishedAt = new Date(
        clock.getTime() - VIDEO_KEEP_AFTER_FINISH_MS - 1000,
      );
      // abort already removed the folder; make it exist again, as a FAILED upload's chunks do
      const failed = await init(ALICE);
      Object.assign(store.rows.get(failed.id)!, {
        state: "FAILED",
        failureCode: "restart",
        finishedAt: new Date(
          clock.getTime() - VIDEO_KEEP_AFTER_FINISH_MS - 1000,
        ),
      });
      const orphan = randomUUID();
      const young = randomUUID();
      await storage.ensure(orphan);
      await storage.ensure(young);
      await aged(orphan, VIDEO_ORPHAN_MIN_AGE_MS + 60_000);
      await aged(young, 1000);
      await writeFile(join(root, "not-an-upload-folder.txt"), "x");
      const done = await service.sweep();
      assert.equal(done.removedOrphans, 1);
      assert.ok(done.removedFinished >= 1);
      await assert.rejects(stat(join(root, failed.id)));
      await assert.rejects(stat(join(root, orphan)));
      assert.ok((await stat(join(root, young))).isDirectory());
      assert.ok((await stat(join(root, "not-an-upload-folder.txt"))).isFile());
    });
  });

  describe("off", () => {
    it("without the parts the upload is off: the status says so, init is a 503 not_configured", async () => {
      const off = new MediaVideoUploadService(store, audit, null);
      assert.equal((await off.status(ALICE)).enabled, false);
      await assert.rejects(
        off.init(ALICE, { sizeBytes: 1000, extension: "mp4" }),
        refused(503, "not_configured"),
      );
      assert.deepEqual(await off.sweep(), {
        abandoned: 0,
        failedStale: 0,
        removedFinished: 0,
        removedOrphans: 0,
      });
    });

    it("the status of an enabled upload carries this person's running upload, so a closed tab resumes", async () => {
      assert.equal((await service.status(ALICE)).current, null);
      const view = await init();
      assert.equal((await service.status(ALICE)).current?.id, view.id);
      assert.equal((await service.status(BOB)).current, null);
    });

    it("a new upload discards the person's OLDER kept FAILED uploads (not the newest, which they may still restart): their chunks do not hold the disk next to the new one", async () => {
      library.uploadError = new ImmichApiError("unreachable", "POST /assets");
      const first = await init(ALICE, 1000);
      await send(ALICE, first.id, 0, video(1000));
      await service.complete(ALICE, first.id);
      await until(ALICE, first.id, "FAILED");
      // the second failure: the first is the person's only kept one and the newest at that moment, so it stays
      const second = await init(ALICE, 1000);
      assert.equal(store.rows.get(first.id)!.state, "FAILED");
      await send(ALICE, second.id, 0, video(1000));
      await service.complete(ALICE, second.id);
      await until(ALICE, second.id, "FAILED");
      // the second failed LATER, so it is the newest; the first is the older one
      store.rows.get(first.id)!.finishedAt = new Date(NOW.getTime() - 60_000);
      store.rows.get(second.id)!.finishedAt = NOW;
      assert.equal((await service.status(ALICE)).failed?.id, second.id);
      assert.ok((await stat(join(root, first.id))).isDirectory());
      library.uploadError = null;
      const third = await init(ALICE, 1000);
      // the older one is discarded (row and folder), the newest is kept, and another person's is never touched
      assert.equal(store.rows.get(first.id)!.state, "ABORTED");
      await assert.rejects(stat(join(root, first.id)));
      assert.equal(store.rows.get(second.id)!.state, "FAILED");
      assert.ok((await stat(join(root, second.id))).isDirectory());
      assert.equal(store.rows.get(third.id)!.state, "UPLOADING");
      await service.abort(ALICE, third.id);
      await service.abort(ALICE, second.id);
    });

    it("a FAILED upload whose chunks are kept is in the status (the reason, the kept chunks, the restart), only while nothing runs, only for its owner, and not once the sweeper released it", async () => {
      library.uploadError = new ImmichApiError("unreachable", "POST /assets");
      const view = await init(ALICE, 1000);
      await send(ALICE, view.id, 0, video(1000));
      await service.complete(ALICE, view.id);
      await until(ALICE, view.id, "FAILED");
      const status = await service.status(ALICE);
      assert.equal(status.current, null);
      assert.equal(status.failed?.id, view.id);
      assert.equal(status.failed?.state, "FAILED");
      assert.equal(status.failed?.failureCode, "library_unreachable");
      assert.deepEqual(status.failed?.receivedChunks, [0]);
      assert.equal((await service.status(BOB)).failed, null);
      // a new upload is running: the failed one is not what the person looks at
      library.uploadError = null;
      const next = await init(ALICE, 1000);
      const running = await service.status(ALICE);
      assert.equal(running.current?.id, next.id);
      assert.equal(running.failed, null);
      // the discard frees it; and a released one is gone from the status
      await service.abort(ALICE, next.id);
      assert.equal((await service.status(ALICE)).failed?.id, view.id);
      await service.abort(ALICE, view.id);
      assert.equal((await service.status(ALICE)).failed, null);
    });
  });
});
