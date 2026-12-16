import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { wellFormedTaxCore } from "./webshop-tax-number.js";

/**
 * The shape and the check digit a tax number must have before any NAV query. WHAT TURNS THIS RED: a check that accepts a core whose last digit does not
 * hold (a typo reaches NAV), one that refuses a real number (the prefill never fires), one that lets a wrong length, letters or a wrong VAT code through,
 * or one that returns the dashes instead of the bare eight digits NAV is asked for.
 */
describe("wellFormedTaxCore", () => {
  it("gives the bare eight-digit core of a well-formed number, with or without the dashes and the VAT and county parts", () => {
    for (const ok of [
      "10773381",
      "10773381-2-44",
      "10773381244",
      "10773381-2",
      "  10773381-2-44 ",
    ])
      assert.equal(wellFormedTaxCore(ok), "10773381", ok);
  });

  it("refuses a core whose check digit does not hold", () => {
    // 10773381 is valid; changing any one digit breaks the sum
    for (const rossz of [
      "10773382",
      "10773391",
      "11773381",
      "12345678",
      "00000001",
    ])
      assert.equal(wellFormedTaxCore(rossz), null, rossz);
  });

  it("refuses a wrong shape: length, letters, a wrong VAT code, junk, a non-string", () => {
    for (const rossz of [
      "1077338",
      "1077338111",
      "1077338a",
      "10773381-6-44",
      "10773381-0-44",
      "10773381-2-4",
      "10773381-2-444",
      "",
      "../etc",
      "10773381?x=1",
    ])
      assert.equal(wellFormedTaxCore(rossz), null, rossz);
    for (const nem of [undefined, null, 10773381, {}, []])
      assert.equal(wellFormedTaxCore(nem), null);
  });
});
