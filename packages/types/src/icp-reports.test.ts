import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { icpRangePosition } from "./icp-reports.js";

/** WHAT TURNS THIS RED: a limit counted as outside (the limit itself is within), a missing limit judged as if it were zero or infinite, a not-detected value given a verdict. */
describe("icpRangePosition", () => {
  const range = { minimum: 10, maximum: 20 };

  it("marks below, within and above the laboratory's limits, the limits themselves within", () => {
    assert.equal(icpRangePosition({ value: 9.99, ...range }), "BELOW");
    assert.equal(icpRangePosition({ value: 10, ...range }), "WITHIN");
    assert.equal(icpRangePosition({ value: 15, ...range }), "WITHIN");
    assert.equal(icpRangePosition({ value: 20, ...range }), "WITHIN");
    assert.equal(icpRangePosition({ value: 20.01, ...range }), "ABOVE");
  });

  it("judges against the one limit there is, and gives no verdict without a value or without any limit", () => {
    assert.equal(
      icpRangePosition({ value: 0, minimum: null, maximum: 1.9 }),
      "WITHIN",
    );
    assert.equal(
      icpRangePosition({ value: 2, minimum: null, maximum: 1.9 }),
      "ABOVE",
    );
    assert.equal(
      icpRangePosition({ value: 0.5, minimum: 1, maximum: null }),
      "BELOW",
    );
    assert.equal(
      icpRangePosition({ value: 5, minimum: null, maximum: null }),
      null,
    );
    assert.equal(
      icpRangePosition({ value: null, minimum: 1, maximum: 2 }),
      null,
    );
  });
});
