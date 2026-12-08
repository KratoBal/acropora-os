import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mediaUploadConfig } from "./media-upload.config.js";

/** THE UPLOAD'S SETTINGS (card 56d7a410, barracuda 68789): its own key and album, off without them, and never the tagging album. */
const ALBUM = "1a2b3c4d-0000-4000-8000-00000000000a";
const OTHER_ALBUM = "1a2b3c4d-0000-4000-8000-00000000000b";
const base = {
  IMMICH_API_MODE: "live",
  IMMICH_BASE_URL: "http://immich.internal:2283",
  IMMICH_API_KEY: "reading-key",
  IMMICH_UPLOAD_API_KEY: "upload-key",
  IMMICH_UPLOAD_ALBUM_ID: ALBUM,
  MEDIA_TAGGING_ALBUM_ID: OTHER_ALBUM,
} as NodeJS.ProcessEnv;

describe("mediaUploadConfig", () => {
  it("is on with its own key and album, in the live mode", () => {
    const config = mediaUploadConfig(base);
    assert.equal(config.enabled, true);
    if (config.enabled) {
      assert.equal(config.settings.apiUrl, "http://immich.internal:2283/api");
      assert.equal(config.settings.apiKey, "upload-key");
      assert.equal(config.settings.albumId, ALBUM);
    }
  });

  it("is quietly off when neither is set", () => {
    const config = mediaUploadConfig({
      ...base,
      IMMICH_UPLOAD_API_KEY: "",
      IMMICH_UPLOAD_ALBUM_ID: undefined,
    });
    assert.deepEqual(config, {
      enabled: false,
      reason: "the upload is not set up",
      loud: false,
    });
  });

  it("is off in the stub mode", () => {
    const config = mediaUploadConfig({ ...base, IMMICH_API_MODE: "stub" });
    assert.equal(config.enabled, false);
  });

  it("REFUSES the tagging album, in any letter case, loudly (barracuda 68789)", () => {
    for (const tagging of [ALBUM, ALBUM.toUpperCase(), ` ${ALBUM} `]) {
      const config = mediaUploadConfig({
        ...base,
        MEDIA_TAGGING_ALBUM_ID: tagging,
      });
      assert.equal(config.enabled, false);
      if (!config.enabled) {
        assert.equal(config.loud, true);
        assert.match(config.reason, /tagging album/);
      }
    }
  });

  it("refuses the reading key as the upload key: the upload needs its own user", () => {
    const config = mediaUploadConfig({
      ...base,
      IMMICH_UPLOAD_API_KEY: "reading-key",
    });
    assert.equal(config.enabled, false);
    if (!config.enabled) assert.equal(config.loud, true);
  });

  it("is loudly off when one of the two is missing, the album is not a UUID, or the key cannot be a header", () => {
    for (const environment of [
      { ...base, IMMICH_UPLOAD_ALBUM_ID: "" },
      { ...base, IMMICH_UPLOAD_API_KEY: "" },
      { ...base, IMMICH_UPLOAD_ALBUM_ID: "the-album" },
      { ...base, IMMICH_UPLOAD_API_KEY: "kulcs ékezettel" },
      { ...base, IMMICH_BASE_URL: "" },
    ]) {
      const config = mediaUploadConfig(environment);
      assert.equal(config.enabled, false, JSON.stringify(environment));
      if (!config.enabled) assert.equal(config.loud, true);
    }
  });
});
