import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mediaTaggingStopReasonText } from "./media-tagging-status.js";

/** What must fail: a stop reason the batch service writes left without a Hungarian sentence, or a library error losing its code. */
describe("mediaTaggingStopReasonText", () => {
  it("has a sentence for every reason the batch service writes", () => {
    // the literals of apps/api/src/mediatar/tags/media-tagging-batch.service.ts
    for (const reason of [
      "BUDGET",
      "CEILING",
      "RATE_LIMITED",
      "NOTHING_NEW",
      "LIBRARY_END",
      "SCAN_LIMIT",
      "NOT_CONFIGURED",
      "NO_ALBUM",
      "ERROR",
    ])
      assert.doesNotMatch(
        mediaTaggingStopReasonText(reason),
        /Ismeretlen/,
        reason,
      );
  });

  it("names the library's error code, says when a round is still open, and shows an unknown code as it is", () => {
    assert.equal(
      mediaTaggingStopReasonText("IMMICH_UNAVAILABLE"),
      "A fotótár nem válaszolt (unavailable).",
    );
    assert.equal(
      mediaTaggingStopReasonText(null),
      "Még fut, vagy nem zárult le.",
    );
    // the library answered: the album is not there (barracuda 68618)
    assert.equal(
      mediaTaggingStopReasonText("IMMICH_ALBUM_NOT_FOUND"),
      "A címkézendő album nem található a fotótárban.",
    );
    assert.equal(
      mediaTaggingStopReasonText("SOMETHING"),
      "Ismeretlen ok: SOMETHING.",
    );
  });
});
