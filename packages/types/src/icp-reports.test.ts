import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { icpRangePosition } from "./icp-reports.js";

/** WHAT TURNS THIS RED: a limit counted as outside (the limit itself is within), a missing limit judged as if it were zero or infinite, a not-detected value given a verdict. */
describe("icpRangePosition", () => {
  const range = { minimum: 10, maximum: 20 };

  it("marks below, within and above the laboratory's limits, the limits themselves within", () => {
    assert.equal(
      icpRangePosition({ elementCode: "Ca", value: 9.99, ...range }),
      "BELOW",
    );
    assert.equal(
      icpRangePosition({ elementCode: "Ca", value: 10, ...range }),
      "WITHIN",
    );
    assert.equal(
      icpRangePosition({ elementCode: "Ca", value: 15, ...range }),
      "WITHIN",
    );
    assert.equal(
      icpRangePosition({ elementCode: "Ca", value: 20, ...range }),
      "WITHIN",
    );
    assert.equal(
      icpRangePosition({ elementCode: "Ca", value: 20.01, ...range }),
      "ABOVE",
    );
  });

  it("judges against the one limit there is, and gives no verdict without a value or without any limit", () => {
    assert.equal(
      icpRangePosition({
        elementCode: "Ca",
        value: 0,
        minimum: null,
        maximum: 1.9,
      }),
      "WITHIN",
    );
    assert.equal(
      icpRangePosition({
        elementCode: "Ca",
        value: 2,
        minimum: null,
        maximum: 1.9,
      }),
      "ABOVE",
    );
    assert.equal(
      icpRangePosition({
        elementCode: "Ca",
        value: 0.5,
        minimum: 1,
        maximum: null,
      }),
      "BELOW",
    );
    assert.equal(
      icpRangePosition({
        elementCode: "Ca",
        value: 5,
        minimum: null,
        maximum: null,
      }),
      null,
    );
  });

  it("a not detected pollutant gets no mark even with a lower limit; not detected iodine is low", () => {
    const limits = { value: null, minimum: 2, maximum: 10 };
    assert.equal(icpRangePosition({ elementCode: "La", ...limits }), null);
    assert.equal(icpRangePosition({ elementCode: "I", ...limits }), "BELOW");
    for (const elementCode of ["Bi", "U", "Tl"])
      assert.equal(icpRangePosition({ elementCode, ...limits }), null);
    // a MEASURED pollutant is still judged against what the laboratory prints
    assert.equal(
      icpRangePosition({
        elementCode: "La",
        value: 1,
        minimum: 2,
        maximum: 10,
      }),
      "BELOW",
    );
  });

  it("a not detected value is below a lower limit above zero, and gets no mark without one", () => {
    assert.equal(
      icpRangePosition({
        elementCode: "Ca",
        value: null,
        minimum: 1,
        maximum: 2,
      }),
      "BELOW",
    );
    assert.equal(
      icpRangePosition({
        elementCode: "Ca",
        value: null,
        minimum: 0.03,
        maximum: null,
      }),
      "BELOW",
    );
    for (const limits of [
      { minimum: null, maximum: null },
      { minimum: null, maximum: 0.5 },
      { minimum: 0, maximum: 5 },
    ])
      assert.equal(
        icpRangePosition({ elementCode: "Ca", value: null, ...limits }),
        null,
      );
  });
});
