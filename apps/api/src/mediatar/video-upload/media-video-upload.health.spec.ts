import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { videoUploadTempHealth } from "./media-video-upload.health.js";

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

describe("videoUploadTempHealth", () => {
  it("a volume at the folder: mounted (the positive control)", () => {
    assert.deepEqual(
      videoUploadTempHealth(env(), () => mountedTable),
      {
        enabled: true,
        dir,
        storage: "mounted",
      },
    );
  });

  it("no volume at the folder: layer, with the actual folder named", () => {
    assert.deepEqual(
      videoUploadTempHealth(env(), () => `${layer}\n`),
      {
        enabled: true,
        dir,
        storage: "layer",
      },
    );
  });

  it("the folder is the variable's value, whatever it is: a volume somewhere ELSE does not make it mounted", () => {
    assert.deepEqual(
      videoUploadTempHealth(
        env({ MEDIATAR_VIDEO_TEMP_DIR: "/tmp/video" }),
        () => mountedTable,
      ),
      { enabled: true, dir: "/tmp/video", storage: "layer" },
    );
  });

  it("an unset or relative variable: no folder, no claim (there is no default folder)", () => {
    const unset = env();
    delete unset.MEDIATAR_VIDEO_TEMP_DIR;
    assert.deepEqual(
      videoUploadTempHealth(unset, () => mountedTable),
      {
        enabled: true,
        dir: null,
        storage: "unknown",
      },
    );
    assert.deepEqual(
      videoUploadTempHealth(
        env({ MEDIATAR_VIDEO_TEMP_DIR: "relative/dir" }),
        () => mountedTable,
      ),
      { enabled: true, dir: null, storage: "unknown" },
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
