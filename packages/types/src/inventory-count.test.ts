import assert from "node:assert/strict";
import { test } from "node:test";

import { isSuspiciousCount, suspiciousLineKey } from "./inventory-count.js";

test("a count is suspicious from 20 pieces and ten times the stock before", () => {
  const cases: [number, number, boolean][] = [
    [19, 0, false],
    [20, 0, true],
    [20, 2, true],
    [29, 3, false],
    [30, 3, true],
    [400, 50, false],
    [2900202701027, 0, true],
    // a stock under zero counts as one piece too
    [20, -5, true],
    [0, 100, false],
  ];
  for (const [counted, expected, suspicious] of cases)
    assert.equal(
      isSuspiciousCount(counted, expected),
      suspicious,
      `${counted} over ${expected}`,
    );
});

test("a tick is about the number, not only the line", () => {
  assert.notEqual(
    suspiciousLineKey({ lineId: "a", countedQty: "500" }),
    suspiciousLineKey({ lineId: "a", countedQty: "5000" }),
  );
});
