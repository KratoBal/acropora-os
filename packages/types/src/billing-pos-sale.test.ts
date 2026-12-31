import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { posSalePaidLineGross } from "./billing-pos-sale.js";

/**
 * THE PAID GROSS PER LINE (card 159ffef1). WHAT TURNS IT RED: the receipt's discount is left out; the lines are rounded one by one
 * and their sum is off the receipt; the difference lands on a small line.
 */
const paid = (
  gross: string[],
  discount: string | null,
  total: string,
): string[] =>
  posSalePaidLineGross(
    gross.map((lineGross) => ({ lineGross })),
    discount,
    total,
  );

describe("posSalePaidLineGross", () => {
  it("is the line's gross without a receipt discount, and the reduced one with it", () => {
    assert.deepEqual(paid(["10000", "2500"], null, "12500"), ["10000", "2500"]);
    assert.deepEqual(paid(["10000", "2500"], "10", "11250"), ["9000", "2250"]);
  });

  it("sums to what was paid, the forint of the rounding on the largest line", () => {
    // line by line: 1001 + 1001 + 5001 = 7003; the receipt is 7001.5 -> 7002
    assert.deepEqual(paid(["1000.5", "1000.5", "5000.5"], null, "7001.5"), [
      "1001",
      "1001",
      "5000",
    ]);
    // 15% off three lines of 333: 283.05 each, 849.15 paid
    assert.deepEqual(paid(["333", "333", "333"], "15", "849.15"), [
      "283",
      "283",
      "283",
    ]);
  });

  it("keeps a free line free, and an empty list empty", () => {
    assert.deepEqual(paid(["0", "1990"], null, "1990"), ["0", "1990"]);
    assert.deepEqual(paid([], null, "0"), []);
  });
});
