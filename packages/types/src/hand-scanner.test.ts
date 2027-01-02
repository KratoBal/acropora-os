import assert from "node:assert/strict";
import { test } from "node:test";

import {
  huLayoutScanCandidate,
  MAX_STOCK_QUANTITY,
  repairScannedText,
  stockQuantityRefusal,
} from "./hand-scanner.js";

test("a code typed through the wrong keyboard layout reads as it was printed", () => {
  // an American reader on a Hungarian computer
  assert.equal(repairScannedText("426ö11945ö486"), "4260119450486");
  assert.equal(repairScannedText("ACRüLüöööö56"), "ACR-L-000056");
  // a reader set to Hungarian, on a Mac
  assert.equal(repairScannedText("426í11945í486"), "4260119450486");
  // the letter in two code points
  assert.equal(repairScannedText("426o\u030811945"), "426011945");
  assert.equal(repairScannedText("4260119450486"), "4260119450486");
});

test("there is a second form to look for only when one of the letters is there", () => {
  assert.equal(huLayoutScanCandidate("VEVOü2ö26"), "VEVO-2026");
  assert.equal(huLayoutScanCandidate("4260119450486"), null);
  assert.equal(huLayoutScanCandidate("Kovács"), null);
});

test("no barcode is a stock quantity, and a large real one is", () => {
  assert.equal(stockQuantityRefusal(MAX_STOCK_QUANTITY), null);
  assert.equal(stockQuantityRefusal(0), null);
  // the shortest code: eight digits, leading zeros gone
  assert.match(stockQuantityRefusal(96385074)!, /^A\(z\) 96385074 nem lehet/);
  assert.match(stockQuantityRefusal(2900202701027)!, /vonalkódot/);
});
