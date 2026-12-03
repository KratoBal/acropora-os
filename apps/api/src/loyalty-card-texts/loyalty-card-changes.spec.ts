import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LoyaltyCardChanges } from "./loyalty-card-changes.js";

/**
 * A KÁRTYA VÁLTOZÁSAINAK JELZÉSE (kártya ec749b25). MI PIROSÍT: ha a figyelő nem kapja meg a változás fajtáját, ha egy figyelő hibája (szinkron vagy
 * aszinkron) kivételként a mentés hívójába érne, ha a leszedett figyelő még kap jelzést, vagy ha egy hibás figyelő a többit is elnyeli.
 */
describe("LoyaltyCardChanges", () => {
  it("tells every listener what changed", () => {
    const changes = new LoyaltyCardChanges();
    const seen: string[] = [];
    changes.onChange((change) => void seen.push(`a:${change}`));
    changes.onChange((change) => void seen.push(`b:${change}`));
    changes.emit("texts");
    changes.emit("images");
    assert.deepEqual(seen, ["a:texts", "b:texts", "a:images", "b:images"]);
  });

  it("a listener that throws, or rejects, does not reach the caller and does not stop the others", async () => {
    const changes = new LoyaltyCardChanges();
    const seen: string[] = [];
    changes.onChange(() => {
      throw new Error("sync");
    });
    changes.onChange(async () => {
      throw new Error("async");
    });
    changes.onChange((change) => void seen.push(change));
    assert.doesNotThrow(() => changes.emit("texts"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(seen, ["texts"]);
  });

  it("a removed listener hears nothing more", () => {
    const changes = new LoyaltyCardChanges();
    const seen: string[] = [];
    const off = changes.onChange((change) => void seen.push(change));
    changes.emit("texts");
    off();
    changes.emit("images");
    assert.deepEqual(seen, ["texts"]);
  });
});
