import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isFileReferenced } from "./picked-files";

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
