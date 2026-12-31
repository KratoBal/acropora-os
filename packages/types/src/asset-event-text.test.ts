import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { assetEventText } from "./asset-management.js";

const placement = (from: string | null, to: string | null) =>
  assetEventText({
    type: "PLACEMENT_CHANGED",
    payload: { from: { aquariumId: from }, to: { aquariumId: to } },
  });

describe("asset history line", () => {
  it("names a removal from an aquarium", () => {
    assert.equal(
      placement("tank-1", null),
      "Elhelyezés módosítva: lekerült az akváriumról",
    );
  });

  it("keeps the generic line for every other placement", () => {
    for (const [from, to] of [
      [null, null],
      [null, "tank-1"],
      ["tank-1", "tank-1"],
      ["tank-1", "tank-2"],
    ])
      assert.equal(placement(from!, to!), "Elhelyezés módosítva");
    // an event whose payload carries no aquarium at all
    assert.equal(
      assetEventText({ type: "PLACEMENT_CHANGED", payload: {} }),
      "Elhelyezés módosítva",
    );
    assert.equal(assetEventText({ type: "UPDATED" }), "Adatok módosítva");
  });
});
