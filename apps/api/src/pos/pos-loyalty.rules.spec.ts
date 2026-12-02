import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  posAccrualPoints,
  posAccrualReason,
  posAccrualReference,
} from "./pos-loyalty.rules.js";

describe("posAccrualPoints: the webshop's rule at the till", () => {
  it("3 percent of the gross, 1 point = 1 Ft, rounded DOWN to whole points", () => {
    assert.equal(posAccrualPoints("14850", 3, 1), 445); // the webshop's measured case: 3% of 14 850
    assert.equal(posAccrualPoints("14850.99", 3, 1), 445);
    assert.equal(posAccrualPoints("33", 3, 1), 0); // 0.99 of a point is no point
    assert.equal(posAccrualPoints("34", 3, 1), 1);
  });

  it("the point value divides: 3 percent of 10 000 Ft at 5 Ft a point is 60", () => {
    assert.equal(posAccrualPoints("10000", 3, 5), 60);
    assert.equal(posAccrualPoints("10000", 3, 0), 300); // a value below 1 counts as 1
  });

  it("nothing earned on a zero or negative basis, or a zero, negative or invalid percent", () => {
    assert.equal(posAccrualPoints("0", 3, 1), 0);
    assert.equal(posAccrualPoints("-500", 3, 1), 0);
    assert.equal(posAccrualPoints("10000", 0, 1), 0);
    assert.equal(posAccrualPoints("10000", -3, 1), 0);
    assert.equal(posAccrualPoints("10000", Number.NaN, 1), 0);
  });

  it("the ledger reference is one per sale, the reason names the sale", () => {
    assert.equal(posAccrualReference("sale-1"), "pos:sale-1");
    assert.equal(
      posAccrualReason("POS-20261202-0001"),
      "Bolti vásárlás POS-20261202-0001",
    );
  });
});
