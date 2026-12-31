import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { posReturnLineGross } from "./pos-return.js";

/** WHAT TURNS IT RED: the parts of a line do not add up to what was paid for it; a refund goes below zero. */
describe("posReturnLineGross", () => {
  const parts = (paidGross: number, sold: number, quantities: number[]) => {
    let returnedQuantity = 0;
    let returnedGross = 0;
    return quantities.map((quantity) => {
      const gross = posReturnLineGross({
        paidGross,
        soldQuantity: sold,
        returnedQuantity,
        returnedGross,
        quantity,
      });
      returnedQuantity += quantity;
      returnedGross += gross;
      return gross;
    });
  };

  it("the whole line is what was paid, and so are its parts together", () => {
    assert.deepEqual(parts(1000, 3, [3]), [1000]);
    assert.deepEqual(parts(1000, 3, [1, 1, 1]), [333, 334, 333]);
    assert.deepEqual(parts(1, 3, [1, 1, 1]), [0, 1, 0]);
    // 0.1 + 0.7 is below 0.8 in binary
    assert.deepEqual(parts(999, 0.8, [0.1, 0.7]), [125, 874]);
    assert.deepEqual(parts(0, 2, [1, 1]), [0, 0]);
  });
});
