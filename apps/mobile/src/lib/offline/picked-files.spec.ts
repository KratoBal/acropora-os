import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isFileReferenced,
  isRecentlyPicked,
  PICKED_FILE_GRACE_MS,
} from "./picked-files";

describe("a picked file stays while something still needs it", () => {
  const queued = JSON.stringify({
    uri: "file:///data/user/0/app/cache/ImagePicker/1f0a.jpg",
  });

  it("a file named by a queue row or a draft stays", () => {
    assert.equal(isFileReferenced("1f0a.jpg", [queued]), true);
  });

  it("a file nothing names may go", () => {
    assert.equal(isFileReferenced("9b2c.jpg", [queued]), false);
    assert.equal(isFileReferenced("9b2c.jpg", []), false);
  });

  it("finds a name the stored address has percent-encoded", () => {
    assert.equal(
      isFileReferenced("két kép.jpg", [
        "file:///cache/DocumentPicker/k%C3%A9t%20k%C3%A9p.jpg",
      ]),
      true,
    );
  });
});

describe("a freshly picked file is left for a save still on its way", () => {
  const NOW = 1_800_000_000_000;

  it("keeps a recent one and one whose time is unknown", () => {
    assert.equal(isRecentlyPicked(NOW - 1000, NOW), true);
    assert.equal(isRecentlyPicked(null, NOW), true);
    assert.equal(isRecentlyPicked(undefined, NOW), true);
  });

  it("lets an older one go", () => {
    assert.equal(isRecentlyPicked(NOW - PICKED_FILE_GRACE_MS, NOW), false);
  });
});
