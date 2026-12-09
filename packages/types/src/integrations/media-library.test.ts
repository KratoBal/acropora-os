import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEDIA_ERASURE_REFERENCE_PATTERN,
  MEDIA_LIBRARY_ASSET_TYPES,
} from "../index.js";

describe("the media library shared types", () => {
  it("the asset types are Immich's AssetTypeEnum (v3.4.2), in its order, and the package index exports them", () => {
    assert.deepEqual(
      [...MEDIA_LIBRARY_ASSET_TYPES],
      ["IMAGE", "VIDEO", "AUDIO", "OTHER"],
    );
  });
});

describe("the erasure request's reference (card 20c3dbe9)", () => {
  it("a ticket or a date id passes", () => {
    for (const ok of [
      "JEGY-4512",
      "LEVEL-2026/12.08",
      "2026-12-08",
      "T-17",
      "GDPR-2026-001",
      "7",
    ])
      assert.ok(MEDIA_ERASURE_REFERENCE_PATTERN.test(ok), ok);
  });

  it("a name, with or without accents, and anything over 40 characters is refused", () => {
    for (const name of [
      "Kovacs.Janos",
      "kovacs-janos",
      "KovacsJanos",
      "Kovács Béla",
      "JEGY-4512-Kovacs",
      "LEVEL-2026/12.08_a",
      "STAGE-PROBA-839361",
      "jegy-4512",
      "",
      `T-${"1".repeat(39)}`,
    ])
      assert.ok(!MEDIA_ERASURE_REFERENCE_PATTERN.test(name), name);
  });
});
