import assert from "node:assert/strict";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { MediaUploadResult } from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import {
  type ImmichAlbumAddAnswer,
  ImmichUploader,
  type ImmichUploadFile,
} from "./immich-upload.client.js";
import type { MediaUploadRepository } from "./media-upload.repository.js";
import {
  isTransient,
  generatedName,
  MediaUploadService,
  takenAt,
} from "./media-upload.service.js";

/**
 * THE UPLOAD, ONE PICTURE (card 56d7a410): checked and cleaned before it leaves, sent under a generated name, put into the album by the
 * item's own answer, recorded, and the temporary file deleted whatever happened. The library is a fake that keeps what it was sent.
 */
const ALBUM = "1a2b3c4d-0000-4000-8000-00000000000a";
const ASSET = "be76a17b-2fad-4f4f-be7e-838b04b7f560";

class FakeUploader extends ImmichUploader {
  readonly albumId: string;
  sent: { file: ImmichUploadFile; bytes: Buffer }[] = [];
  duplicate = false;
  album: ImmichAlbumAddAnswer | Error = "added";
  gate: Promise<void> | null = null;
  constructor(albumId = ALBUM) {
    super();
    this.albumId = albumId;
  }
  async upload(file: ImmichUploadFile) {
    if (this.gate) await this.gate;
    this.sent.push({ file, bytes: await readFile(file.path) });
    return { id: ASSET, duplicate: this.duplicate };
  }
  albumCalls = 0;
  /** Answers for the next album calls, in order; when it is empty the `album` field answers. */
  albumQueue: (ImmichAlbumAddAnswer | Error)[] = [];
  async addToAlbum() {
    this.albumCalls += 1;
    const next = this.albumQueue.length ? this.albumQueue.shift()! : this.album;
    if (next instanceof Error) throw next;
    return next;
  }
}

function fakeRepository(orphanWriteFails = false) {
  const rows: { userId: string; result: MediaUploadResult; bytes: number }[] =
    [];
  const orphans: {
    userId: string;
    picture: { assetId: string; status: string; fileName: string };
    bytes: number;
    reason: string;
  }[] = [];
  const repository = {
    recordOrphan: async (
      userId: string,
      picture: { assetId: string; status: string; fileName: string },
      bytes: number,
      reason: string,
    ) => {
      if (orphanWriteFails) throw new Error("the audit table is down");
      orphans.push({ userId, picture, bytes, reason });
    },
    record: async (
      userId: string,
      result: MediaUploadResult,
      bytes: number,
    ) => {
      rows.push({ userId, result, bytes });
    },
  } as unknown as MediaUploadRepository;
  return { repository, rows, orphans };
}

async function jpegWithGps(): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  return sharp({
    create: { width: 32, height: 24, channels: 3, background: "#123456" },
  })
    .jpeg()
    .withMetadata({ orientation: 3 })
    .withExifMerge({
      IFD0: { Artist: "Kovacs Bela" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "47/1 29/1 0/1" },
    })
    .toBuffer();
}

async function temp(
  bytes: Buffer | string,
): Promise<{ path: string; size: number }> {
  const dir = await mkdtemp(join(tmpdir(), "upload-service-"));
  const path = join(dir, "upload");
  await writeFile(path, bytes);
  return { path, size: Buffer.byteLength(bytes) };
}

const gone = async (path: string) =>
  access(path).then(
    () => false,
    () => true,
  );

describe("MediaUploadService.upload", () => {
  it("cleans, sends under a generated name, puts it into the album, records who, and deletes the temporary file", async () => {
    const uploader = new FakeUploader();
    const { repository, rows } = fakeRepository();
    const service = new MediaUploadService(uploader, null, repository);
    const file = await temp(await jpegWithGps());

    const result = await service.upload("u1", {
      ...file,
      lastModified: "1764000000000",
    });

    assert.equal(result.assetId, ASSET);
    assert.equal(result.status, "created");
    assert.equal(result.album, "added");
    assert.equal(result.kind, "jpeg");
    assert.match(result.fileName, /^acropora-\d{8}-\d{6}-[0-9a-f]{6}\.jpg$/);
    assert.ok(
      result.removed.includes("GPS") && result.removed.includes("Artist"),
    );
    // what the library got is the CLEANED file, under the generated name
    assert.equal(uploader.sent.length, 1);
    assert.equal(uploader.sent[0]!.file.fileName, result.fileName);
    assert.equal(uploader.sent[0]!.bytes.includes("Kovacs"), false);
    assert.equal(uploader.sent[0]!.file.takenAt.getTime(), 1764000000000);
    assert.deepEqual(rows, [{ userId: "u1", result, bytes: file.size }]);
    assert.ok(await gone(file.path), "the temporary file is deleted");
  });

  it("a duplicate is 'already up there', and the album says already", async () => {
    const uploader = new FakeUploader();
    uploader.duplicate = true;
    uploader.album = "already";
    const { repository, rows } = fakeRepository();
    const result = await new MediaUploadService(
      uploader,
      null,
      repository,
    ).upload("u1", await temp(await jpegWithGps()));
    assert.equal(result.status, "duplicate");
    assert.equal(result.album, "already");
    assert.equal(
      rows.length,
      1,
      "the pair (person, picture) is kept for a duplicate too",
    );
  });

  it("a refused file (a PDF named .jpg) never reaches the library, answers 400 with the reason, and is deleted", async () => {
    const uploader = new FakeUploader();
    const { repository, rows } = fakeRepository();
    const file = await temp("%PDF-1.7 not a picture");
    await assert.rejects(
      new MediaUploadService(uploader, null, repository).upload("u1", file),
      (error) =>
        error instanceof BadRequestException &&
        JSON.stringify(error.getResponse()).includes("unsupported_type"),
    );
    assert.equal(uploader.sent.length, 0);
    assert.equal(rows.length, 0);
    assert.ok(await gone(file.path));
  });

  it("the album refusing the picture fails the upload, is NOT tried again, records no normal row but ONE orphan row (the picture is in the library), and deletes the file", async () => {
    const uploader = new FakeUploader();
    uploader.album = new ImmichApiError("forbidden", "no_permission");
    const { repository, rows, orphans } = fakeRepository();
    const file = await temp(await jpegWithGps());
    await assert.rejects(
      new MediaUploadService(uploader, null, repository).upload("u1", file),
      ImmichApiError,
    );
    assert.equal(rows.length, 0);
    assert.equal(uploader.albumCalls, 1, "a refusal is final: no second try");
    assert.equal(orphans.length, 1);
    assert.equal(orphans[0]!.userId, "u1");
    assert.equal(orphans[0]!.picture.assetId, ASSET);
    assert.equal(orphans[0]!.picture.status, "created");
    assert.equal(orphans[0]!.reason, "forbidden");
    assert.equal(orphans[0]!.bytes, file.size);
    assert.ok(await gone(file.path));
  });

  // barracuda's P3 (card 312cc583): the second call failing left the picture in the uploader's own library, albumless, and with no audit row at all
  it("an album call that may pass (the library did not answer) is tried once more: the second answer decides, and a picture that gets in is a normal row, no orphan", async () => {
    const uploader = new FakeUploader();
    uploader.albumQueue = [new ImmichApiError("timeout", "PUT"), "added"];
    const { repository, rows, orphans } = fakeRepository();
    const file = await temp(await jpegWithGps());
    const result = await new MediaUploadService(
      uploader,
      null,
      repository,
    ).upload("u1", file);
    assert.equal(uploader.albumCalls, 2);
    assert.equal(result.album, "added");
    assert.equal(rows.length, 1);
    assert.equal(orphans.length, 0);
  });

  it("an album call that fails twice (the library stays down) is an orphan row with the reason, the error goes on, and the file is deleted", async () => {
    const uploader = new FakeUploader();
    uploader.album = new ImmichApiError("upstream_error", "PUT 503", 503);
    const { repository, rows, orphans } = fakeRepository();
    const file = await temp(await jpegWithGps());
    await assert.rejects(
      new MediaUploadService(uploader, null, repository).upload("u1", file),
      (e: Error) => e instanceof ImmichApiError && e.code === "upstream_error",
    );
    assert.equal(uploader.albumCalls, 2, "tried once more, not more than once");
    assert.equal(rows.length, 0);
    assert.deepEqual(
      orphans.map((o) => [o.picture.assetId, o.reason]),
      [[ASSET, "upstream_error"]],
    );
    assert.ok(await gone(file.path));
  });

  it("a duplicate of an albumless picture that gets into the album now is a normal row (the same bytes sent again heal the orphan)", async () => {
    const uploader = new FakeUploader();
    uploader.duplicate = true;
    uploader.album = "added";
    const { repository, rows, orphans } = fakeRepository();
    const file = await temp(await jpegWithGps());
    const result = await new MediaUploadService(
      uploader,
      null,
      repository,
    ).upload("u1", file);
    assert.equal(result.status, "duplicate");
    assert.equal(result.album, "added");
    assert.equal(rows.length, 1);
    assert.equal(orphans.length, 0);
  });

  it("the audit row of an orphan failing to write does not hide the album error: the caller still gets the album's error", async () => {
    const uploader = new FakeUploader();
    uploader.album = new ImmichApiError("forbidden", "no_permission");
    const { repository } = fakeRepository(true);
    const file = await temp(await jpegWithGps());
    await assert.rejects(
      new MediaUploadService(uploader, null, repository).upload("u1", file),
      (e: Error) => e instanceof ImmichApiError && e.code === "forbidden",
    );
  });

  it("REFUSES at the call when the upload album is the tagging album, whatever the start said (barracuda 68789)", async () => {
    const uploader = new FakeUploader(ALBUM.toUpperCase());
    const { repository } = fakeRepository();
    const service = new MediaUploadService(uploader, ALBUM, repository);
    const file = await temp(await jpegWithGps());
    await assert.rejects(
      service.upload("u1", file),
      ServiceUnavailableException,
    );
    assert.throws(() => service.admit("u1"), ServiceUnavailableException);
    assert.equal(uploader.sent.length, 0);
    assert.ok(await gone(file.path));
    assert.equal(
      service.status().enabled,
      true,
      "the status is the start's; the refusal is the call's",
    );
    assert.equal(
      service.status().albumId,
      ALBUM.toUpperCase(),
      "the screen opens the album the pictures go into",
    );
  });

  it("without an uploader: the status says off, and the gate refuses before a byte is read", () => {
    const { repository } = fakeRepository();
    const service = new MediaUploadService(null, null, repository);
    assert.equal(service.status().enabled, false);
    assert.equal(service.status().albumId, null);
    assert.throws(() => service.admit("u1"), ServiceUnavailableException);
  });

  it("at most two pictures are processed at once; the third waits for a turn", async () => {
    const uploader = new FakeUploader();
    let open: () => void = () => {};
    uploader.gate = new Promise<void>((resolve) => (open = resolve));
    const { repository } = fakeRepository();
    const service = new MediaUploadService(uploader, null, repository);
    const jpeg = await jpegWithGps();
    const runs = await Promise.all([temp(jpeg), temp(jpeg), temp(jpeg)]).then(
      (files) => files.map((file) => service.upload("u1", file)),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const busy = service as unknown as { running: number; waiting: unknown[] };
    assert.equal(busy.running, 2);
    assert.equal(busy.waiting.length, 1);
    open();
    await Promise.all(runs);
    assert.equal(uploader.sent.length, 3);
    assert.equal(busy.running, 0);
  });

  it("the gate counts per person: past the hour's limit, 429", (t) => {
    // the limiter counts in wall-clock hours (IpRateLimiter, fixed window): the clock stands still, so the count
    // cannot start again between two calls
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const { repository } = fakeRepository();
    const service = new MediaUploadService(
      new FakeUploader(),
      null,
      repository,
    );
    for (let i = 0; i < 300; i++) service.admit("u1");
    assert.throws(
      () => service.admit("u1"),
      (error) => error instanceof HttpException && error.getStatus() === 429,
    );
    assert.doesNotThrow(
      () => service.admit("u2"),
      "another person has their own count",
    );
  });
});

describe("generatedName and takenAt", () => {
  it("the name is the upload time and six random hex digits, never the user's", () => {
    assert.match(
      generatedName("heic", new Date("2026-12-08T10:15:30Z")),
      /^acropora-20261208-101530-[0-9a-f]{6}\.heic$/,
    );
  });

  it("the date taken is the browser's last-modified time when sane, otherwise now", () => {
    const now = new Date("2026-12-08T10:00:00Z");
    assert.equal(takenAt("1764000000000", now).getTime(), 1764000000000);
    assert.equal(takenAt(undefined, now), now);
    assert.equal(takenAt("not a date", now), now);
    assert.equal(
      takenAt(String(now.getTime() + 86_400_000), now),
      now,
      "not in the future",
    );
    assert.equal(takenAt("315532800000", now), now, "not before 1990");
  });
});

describe("isTransient", () => {
  it("the library not answering or answering badly may pass; a refusal, an unknown key and a missing album will not", () => {
    for (const code of [
      "unreachable",
      "timeout",
      "upstream_error",
      "bad_response",
    ] as const)
      assert.equal(isTransient(new ImmichApiError(code)), true, code);
    for (const code of ["unauthorized", "forbidden", "not_found"] as const)
      assert.equal(isTransient(new ImmichApiError(code)), false, code);
  });
});
