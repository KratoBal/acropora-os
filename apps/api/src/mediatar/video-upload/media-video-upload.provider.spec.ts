import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { Logger } from "@nestjs/common";

import {
  resetVideoTempDirWritable,
  videoUploadTempHealth,
} from "./media-video-upload.health.js";
import { mediaVideoUploadPartsFromEnv } from "./media-video-upload.provider.js";
import { VideoPreparer } from "./media-video-upload.preparer.js";
import { videoTempDirProblem } from "./media-video-upload.storage.js";

/*
  THE VIDEO UPLOAD'S START (the provider) AND ITS TEMP FOLDER. What turns this red: the upload on over a folder the process cannot write (the first chunk would
  die on EACCES in the middle of a person's upload, as the document store's volume did on 2026-09-04); the folder problem not naming the folder; a good
  folder refused; the probe file left behind; the upload on without a cleaner.
*/
class FakePreparer extends VideoPreparer {
  prepare(): never {
    throw new Error("not used here");
  }
}
const picture = {
  IMMICH_API_MODE: "live",
  IMMICH_BASE_URL: "http://nas.example:2283",
  IMMICH_API_KEY: "b".repeat(32),
  IMMICH_UPLOAD_API_KEY: "a".repeat(32),
  IMMICH_UPLOAD_ALBUM_ID: "1a2b3c4d-0000-4000-8000-00000000000a",
};
const envFor = (dir: string) => ({
  ...picture,
  MEDIATAR_VIDEO_UPLOAD_ENABLED: "true",
  MEDIATAR_VIDEO_TEMP_DIR: dir,
});

describe("the video upload's temp folder", () => {
  let root: string;
  before(async () => {
    root = await mkdtemp(join(tmpdir(), "video-provider-spec-"));
  });
  after(async () => {
    await chmod(join(root, "readonly"), 0o700).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  it("a folder that is there and writable: no problem, the folder is made if it is missing, and no probe file is left", async () => {
    const dir = join(root, "made", "deeper");
    assert.equal(videoTempDirProblem(dir), null);
    assert.equal(videoTempDirProblem(dir), null);
    const { readdirSync } = await import("node:fs");
    assert.deepEqual(readdirSync(dir), []);
  });

  it("a folder that cannot be made (a file is in the way) is a problem that NAMES the folder, the error code and the user, and the usual cause", async () => {
    const file = join(root, "a-file");
    await writeFile(file, "x");
    const dir = join(file, "under");
    const problem = videoTempDirProblem(dir);
    assert.ok(problem);
    assert.ok(problem.includes(dir));
    assert.match(problem, /ENOTDIR|ENOENT/);
    assert.match(problem, /uid /);
    assert.match(problem, /chown nestjs:nodejs/);
  });

  it("a read-only folder is a problem too (skipped where the process is root: root writes anywhere)", async (t) => {
    if (process.getuid?.() === 0) return t.skip("running as root");
    const dir = join(root, "readonly");
    await rm(dir, { recursive: true, force: true });
    assert.equal(videoTempDirProblem(dir), null);
    await chmod(dir, 0o500);
    const problem = videoTempDirProblem(dir);
    assert.ok(problem);
    assert.match(problem, /EACCES/);
    await chmod(dir, 0o700);
  });

  it("the start: a writable folder and a cleaner turn the upload ON; an unwritable folder turns it OFF (null), whatever the rest says", async () => {
    const good = join(root, "start-good");
    assert.ok(mediaVideoUploadPartsFromEnv(new FakePreparer(), envFor(good)));
    const file = join(root, "a-file");
    assert.equal(
      mediaVideoUploadPartsFromEnv(
        new FakePreparer(),
        envFor(join(file, "under")),
      ),
      null,
    );
  });

  it("the start's write probe reaches /health: true over a writable folder, false over one the process cannot write", () => {
    resetVideoTempDirWritable();
    const good = join(root, "start-good");
    mediaVideoUploadPartsFromEnv(new FakePreparer(), envFor(good));
    assert.equal(
      videoUploadTempHealth(envFor(good), () => null)?.writableAtStart,
      true,
    );
    const bad = join(join(root, "a-file"), "under");
    assert.equal(
      mediaVideoUploadPartsFromEnv(new FakePreparer(), envFor(bad)),
      null,
    );
    assert.equal(
      videoUploadTempHealth(envFor(bad), () => null)?.writableAtStart,
      false,
    );
    resetVideoTempDirWritable();
  });

  it("no cleaner: OFF even over a good folder", () => {
    assert.equal(
      mediaVideoUploadPartsFromEnv(null, envFor(join(root, "start-good"))),
      null,
    );
  });

  it("a folder that is not on a mounted volume: the upload stays ON, and the start logs an error that names the folder; a mounted one logs none", () => {
    const dir = join(root, "start-good");
    const layer = "1 0 0:50 / / rw - overlay overlay rw";
    const errors: string[] = [];
    const spy = mock.method(Logger.prototype, "error", (message: unknown) => {
      errors.push(String(message));
    });
    try {
      assert.ok(
        mediaVideoUploadPartsFromEnv(
          new FakePreparer(),
          envFor(dir),
          () => `${layer}\n`,
        ),
      );
      assert.equal(errors.length, 1);
      assert.match(errors[0]!, /NOT on a mounted volume/);
      assert.ok(errors[0]!.includes(dir));
      errors.length = 0;
      const mounted = `${layer}\n2 1 8:1 /v/_data ${dir} rw - ext4 /dev/sda1 rw\n`;
      assert.ok(
        mediaVideoUploadPartsFromEnv(
          new FakePreparer(),
          envFor(dir),
          () => mounted,
        ),
      );
      assert.deepEqual(errors, []);
    } finally {
      spy.mock.restore();
    }
  });
});
