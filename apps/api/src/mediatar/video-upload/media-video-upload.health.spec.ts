import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  recordVideoTempDirWritable,
  resetVideoTempDirWritable,
  videoUploadTempHealth,
} from "./media-video-upload.health.js";

/*
  THE TEMP FOLDER ON /health (2026-12-10). What turns this red: a folder reported as mounted when the table has no mount for it (the stage's case: the
  chunks were lost at every deploy and nothing said so); a mounted one reported as the layer; a folder shown when the variable is unset or relative (there is
  NO default folder); a table that cannot be read turned into a claim; an exception out of /health.
*/
const layer = "1 0 0:50 / / rw - overlay overlay rw";
const dir = "/data/mediatar-video-tmp";
const mountedTable = `${layer}\n2 1 8:1 /v/_data ${dir} rw - ext4 /dev/sda1 rw\n`;
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  MEDIATAR_VIDEO_UPLOAD_ENABLED: "true",
  MEDIATAR_VIDEO_TEMP_DIR: dir,
  ...extra,
});

const probe = (value: boolean | null) => () => value;

describe("videoUploadTempHealth", () => {
  it("a volume at the folder: mounted (the positive control)", () => {
    assert.deepEqual(
      videoUploadTempHealth(env(), () => mountedTable, probe(true)),
      {
        enabled: true,
        dir,
        storage: "mounted",
        writableAtStart: true,
      },
    );
  });

  it("no volume at the folder: layer, with the actual folder named", () => {
    assert.deepEqual(
      videoUploadTempHealth(env(), () => `${layer}\n`, probe(true)),
      {
        enabled: true,
        dir,
        storage: "layer",
        writableAtStart: true,
      },
    );
  });

  it("the folder is the variable's value, whatever it is: a volume somewhere ELSE does not make it mounted", () => {
    assert.deepEqual(
      videoUploadTempHealth(
        env({ MEDIATAR_VIDEO_TEMP_DIR: "/tmp/video" }),
        () => mountedTable,
        probe(true),
      ),
      {
        enabled: true,
        dir: "/tmp/video",
        storage: "layer",
        writableAtStart: true,
      },
    );
  });

  it("an unset or relative variable: no folder, no claim (there is no default folder)", () => {
    const unset = env();
    delete unset.MEDIATAR_VIDEO_TEMP_DIR;
    assert.deepEqual(
      videoUploadTempHealth(unset, () => mountedTable, probe(true)),
      {
        enabled: true,
        dir: null,
        storage: "unknown",
        writableAtStart: null,
      },
    );
    assert.deepEqual(
      videoUploadTempHealth(
        env({ MEDIATAR_VIDEO_TEMP_DIR: "relative/dir" }),
        () => mountedTable,
        probe(true),
      ),
      { enabled: true, dir: null, storage: "unknown", writableAtStart: null },
    );
  });

  it("the switch is exactly 'true'; the folder is still reported when it is off", () => {
    const off = videoUploadTempHealth(
      env({ MEDIATAR_VIDEO_UPLOAD_ENABLED: "yes" }),
      () => mountedTable,
    );
    assert.equal(off?.enabled, false);
    assert.equal(off?.dir, dir);
  });

  it("a volume the process can READ but not WRITE: the switch says enabled, the probe says false (the case `enabled` alone hides)", () => {
    assert.deepEqual(
      videoUploadTempHealth(env(), () => mountedTable, probe(false)),
      { enabled: true, dir, storage: "mounted", writableAtStart: false },
    );
  });

  it("the start's probe is what the default reads: recorded true, recorded false, and null before and after a reset", () => {
    resetVideoTempDirWritable();
    assert.equal(
      videoUploadTempHealth(env(), () => mountedTable)?.writableAtStart,
      null,
    );
    recordVideoTempDirWritable(null);
    assert.equal(
      videoUploadTempHealth(env(), () => mountedTable)?.writableAtStart,
      true,
    );
    recordVideoTempDirWritable("the temp folder is not writable (EACCES)");
    assert.equal(
      videoUploadTempHealth(env(), () => mountedTable)?.writableAtStart,
      false,
    );
    resetVideoTempDirWritable();
    assert.equal(
      videoUploadTempHealth(env(), () => mountedTable)?.writableAtStart,
      null,
    );
  });

  it("a mount table that cannot be read: unknown, never layer", () => {
    assert.equal(videoUploadTempHealth(env(), () => null)?.storage, "unknown");
  });

  it("a reader that throws gives null, never an exception (/health must not answer 503)", () => {
    assert.equal(
      videoUploadTempHealth(env(), () => {
        throw new Error("boom");
      }),
      null,
    );
  });
});
