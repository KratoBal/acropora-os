import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MEDIA_LIBRARY_ASSET_TYPES } from "../index.js";

describe("the media library shared types", () => {
  it("the asset types are Immich's AssetTypeEnum (v3.4.2), in its order, and the package index exports them", () => {
    assert.deepEqual(
      [...MEDIA_LIBRARY_ASSET_TYPES],
      ["IMAGE", "VIDEO", "AUDIO", "OTHER"],
    );
  });
});
