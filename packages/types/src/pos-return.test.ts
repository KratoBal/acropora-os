import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { posReturnBack, posReturnLineGross } from "./pos-return.js";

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

/**
 * WHAT TURNS IT RED: the parts of a return give back more or fewer points than were used; money and points together are not what the
 * goods are worth; the customer is given money for what was paid with points; the last piece leaves a point behind a free line.
 */
describe("posReturnBack", () => {
  const sale = (paidGross: number, redeemedPoints: number) => ({
    paidGross,
    redeemedPoints,
    pointValueHuf: 1,
    returnedGross: 0,
    returnedPoints: 0,
    atOnce: false,
  });
  /** The pieces one after the other, each worth `grosses[i]`. */
  const parts = (redeemed: number, grosses: readonly number[]) => {
    const state = sale(
      grosses.reduce((sum, gross) => sum + gross, 0),
      redeemed,
    );
    return grosses.map((gross, index) => {
      const back = posReturnBack(state, {
        gross,
        everythingBack: index === grosses.length - 1,
      });
      state.returnedGross += gross;
      state.returnedPoints += back.points;
      return back;
    });
  };

  it("the points' share of the goods goes back in points, the rest in money", () => {
    assert.deepEqual(
      posReturnBack(sale(30_000, 10_000), {
        gross: 9_000,
        everythingBack: false,
      }),
      { money: 6_000, points: 3_000 },
    );
    assert.deepEqual(
      posReturnBack(null, { gross: 900, everythingBack: true }),
      {
        money: 900,
        points: 0,
      },
    );
    // paid with points only: no money in any part
    assert.deepEqual(parts(1_000, [333, 334, 333]), [
      { money: 0, points: 333 },
      { money: 0, points: 334 },
      { money: 0, points: 333 },
    ]);
  });

  it("in any parts: exactly the used points come back, and every part is worth its goods", () => {
    for (let a = 0; a <= 12; a += 1)
      for (let b = 0; b <= 12; b += 1)
        for (let c = 0; c <= 12; c += 1) {
          const total = a + b + c;
          for (let redeemed = 1; redeemed <= total; redeemed += 1) {
            const backs = parts(redeemed, [a, b, c]);
            assert.equal(
              backs.reduce((sum, back) => sum + back.points, 0),
              redeemed,
            );
            backs.forEach((back, index) => {
              assert.equal(back.money + back.points, [a, b, c][index]);
              assert.ok(back.money >= 0 && back.points >= 0);
            });
          }
        }
  });

  it("the last piece is told by the pieces: a free line still out keeps the rounding for itself", () => {
    const state = { ...sale(3, 2), returnedGross: 0, returnedPoints: 0 };
    assert.deepEqual(
      posReturnBack(state, { gross: 1, everythingBack: false }),
      {
        money: 1,
        points: 0,
      },
    );
  });

  it("a point worth more than a forint: the whole sale at once gives back exactly what was paid", () => {
    assert.deepEqual(
      posReturnBack(
        { ...sale(1_001, 300), pointValueHuf: 2, atOnce: true },
        { gross: 1_001, everythingBack: true },
      ),
      { money: 401, points: 300 },
    );
  });
});
