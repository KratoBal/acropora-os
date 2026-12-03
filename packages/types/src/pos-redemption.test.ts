import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  checkPosRedemption,
  maxPosRedeemablePoints,
} from "./pos-redemption.js";

/**
 * The store redemption rule (e295215d, slice 4) is the webshop's rule. What turns this red: a ceiling that is not the payable's percent rounded
 * down, a minimum order or minimum points that no longer forbids, a points value above the payable, or a "Mind" button offering points the rule refuses.
 */
const rules = {
  pointValueHuf: 1,
  minPoints: 100,
  minOrderHuf: 5000,
  maxPercent: 50,
};

function reasonOf(result: ReturnType<typeof checkPosRedemption>): string {
  assert.equal(result.ok, false);
  return result.ok ? "" : result.reason;
}

describe("checkPosRedemption", () => {
  it("a valid redemption is the points and their value", () => {
    assert.deepEqual(checkPosRedemption(1000, 10000, rules), {
      ok: true,
      points: 1000,
      valueHuf: 1000,
    });
    assert.deepEqual(
      checkPosRedemption(300, 10000, { ...rules, pointValueHuf: 5 }),
      { ok: true, points: 300, valueHuf: 1500 },
    );
  });

  it("the ceiling is the payable's percent rounded DOWN to whole forints, and the edge itself is allowed", () => {
    assert.equal(checkPosRedemption(5000, 10000, rules).ok, true);
    assert.match(
      reasonOf(checkPosRedemption(5001, 10000, rules)),
      /legfeljebb 50%/,
    );
    // 50% of 9999.99 is 4999.995: the ceiling is 4999
    assert.equal(checkPosRedemption(4999, 9999.99, rules).ok, true);
    assert.equal(checkPosRedemption(5000, 9999.99, rules).ok, false);
  });

  it("refuses a whole number below one, a fraction, the minimum order, the minimum points and a value over the payable", () => {
    assert.equal(checkPosRedemption(0, 10000, rules).ok, false);
    assert.equal(checkPosRedemption(1.5, 10000, rules).ok, false);
    assert.match(
      reasonOf(checkPosRedemption(500, 4999, rules)),
      /legalább 5000 Ft/,
    );
    assert.match(
      reasonOf(checkPosRedemption(99, 10000, rules)),
      /Legalább 100 pont/,
    );
    assert.match(
      reasonOf(
        checkPosRedemption(200, 10000, {
          ...rules,
          maxPercent: 100,
          pointValueHuf: 100,
        }),
      ),
      /nem lehet több/,
    );
    assert.equal(checkPosRedemption(500, 0, rules).ok, false);
  });
});

describe("maxPosRedeemablePoints: the Mind button", () => {
  it("is the balance or the ceiling, whichever is less, and what it offers always passes the rule", () => {
    assert.equal(maxPosRedeemablePoints(10_000, 10000, rules), 5000);
    assert.equal(maxPosRedeemablePoints(700, 10000, rules), 700);
    for (const balance of [150, 700, 4999, 20_000]) {
      for (const payable of [5000, 7777, 10000, 99999]) {
        const points = maxPosRedeemablePoints(balance, payable, rules);
        if (points > 0)
          assert.equal(
            checkPosRedemption(points, payable, rules).ok,
            true,
            `${balance}/${payable}`,
          );
      }
    }
  });

  it("is zero when nothing can be redeemed: a small balance, a small order, a ceiling under the minimum, no payable", () => {
    assert.equal(maxPosRedeemablePoints(99, 10000, rules), 0);
    assert.equal(maxPosRedeemablePoints(1000, 4999, rules), 0);
    assert.equal(
      maxPosRedeemablePoints(1000, 5000, { ...rules, maxPercent: 1 }),
      0,
    );
    assert.equal(maxPosRedeemablePoints(1000, 0, rules), 0);
  });
});
