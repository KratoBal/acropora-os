import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  VIDEO_IMMICH_TIMEOUT_CAP_MS,
  mediaVideoUploadConfig,
  videoImmichTimeoutMs,
} from "./media-video-upload.config.js";

/*
  THE VIDEO UPLOAD'S SETTINGS. What turns this red: the upload on without its own flag, without the picture upload, or without an absolute temp
  folder (a video must not silently fill the container's own disk); the Immich time not growing with the size or not capped.
*/
const KEY = "a".repeat(32);
const ALBUM = "1a2b3c4d-0000-4000-8000-00000000000a";
const picture = {
  IMMICH_API_MODE: "live",
  IMMICH_BASE_URL: "http://nas.example:2283",
  IMMICH_API_KEY: "b".repeat(32),
  IMMICH_UPLOAD_API_KEY: KEY,
  IMMICH_UPLOAD_ALBUM_ID: ALBUM,
};

describe("mediaVideoUploadConfig", () => {
  it("is on only with the flag exactly true, the picture upload, and an absolute temp folder", () => {
    const on = mediaVideoUploadConfig({
      ...picture,
      MEDIATAR_VIDEO_UPLOAD_ENABLED: "true",
      MEDIATAR_VIDEO_TEMP_DIR: "/data/video-tmp",
    });
    assert.equal(on.enabled, true);
    assert.equal(on.enabled && on.tempDir, "/data/video-tmp");
    assert.equal(on.enabled && on.settings.albumId, ALBUM);
  });

  it("is off, quietly, for a flag that is not exactly true", () => {
    for (const flag of [undefined, "", "TRUE", "1", "yes", "false"]) {
      const config = mediaVideoUploadConfig({
        ...picture,
        MEDIATAR_VIDEO_UPLOAD_ENABLED: flag,
        MEDIATAR_VIDEO_TEMP_DIR: "/data/video-tmp",
      });
      assert.deepEqual(
        [config.enabled, !config.enabled && config.loud],
        [false, false],
        String(flag),
      );
    }
  });

  it("is off, loudly, without the temp folder or with a relative one: there is no default folder", () => {
    for (const dir of [undefined, "", "tmp/video", "./video"]) {
      const config = mediaVideoUploadConfig({
        ...picture,
        MEDIATAR_VIDEO_UPLOAD_ENABLED: "true",
        MEDIATAR_VIDEO_TEMP_DIR: dir,
      });
      assert.deepEqual(
        [config.enabled, !config.enabled && config.loud],
        [false, true],
        String(dir),
      );
    }
  });

  it("is off when the picture upload is off (no key, the stub mode, the tagging album as the target)", () => {
    const flag = {
      MEDIATAR_VIDEO_UPLOAD_ENABLED: "true",
      MEDIATAR_VIDEO_TEMP_DIR: "/data/video-tmp",
    };
    assert.equal(mediaVideoUploadConfig({ ...flag }).enabled, false);
    assert.equal(
      mediaVideoUploadConfig({ ...picture, ...flag, IMMICH_API_MODE: "stub" })
        .enabled,
      false,
    );
    assert.equal(
      mediaVideoUploadConfig({
        ...picture,
        ...flag,
        MEDIA_TAGGING_ALBUM_ID: ALBUM,
      }).enabled,
      false,
    );
  });
});

describe("videoImmichTimeoutMs", () => {
  it("grows with the size at the slowest rate we accept, and has a cap", () => {
    assert.ok(
      videoImmichTimeoutMs(10 * 1024 * 1024) <
        videoImmichTimeoutMs(1024 * 1024 * 1024),
    );
    assert.equal(videoImmichTimeoutMs(1), 61_000);
    // the largest video we accept (4 GiB) needs 820 s at 5 MB/s plus the minute; the cap is for a size past that
    assert.equal(videoImmichTimeoutMs(4 * 1024 * 1024 * 1024), 880_000);
    assert.equal(
      videoImmichTimeoutMs(40 * 1024 * 1024 * 1024),
      VIDEO_IMMICH_TIMEOUT_CAP_MS,
    );
  });
});
