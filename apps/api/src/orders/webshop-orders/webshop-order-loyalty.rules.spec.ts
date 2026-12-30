import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MedusaLoyaltyEntry } from "../../integrations/medusa/medusa-admin.client.js";
import { takeBackOf } from "./webshop-order-loyalty.rules.js";

const row = (reference: string | null, points: number) =>
  ({ reference, points }) as MedusaLoyaltyEntry;

const of = (over: Partial<Parameters<typeof takeBackOf>[0]> = {}) =>
  takeBackOf({
    orderId: "order_1",
    entries: [row("accrue:order_1", 100)],
    balance: 500,
    cancelled: false,
    captured: 10_000,
    refunded: 0,
    withdrawal: false,
    ...over,
  });

describe("what is still to be taken back of an order's earned points", () => {
  it("nothing without a cause, or without points earned by this order", () => {
    assert.equal(of(), null);
    assert.equal(of({ cancelled: true, entries: [] }), null);
    assert.equal(
      of({ cancelled: true, entries: [row("accrue:order_2", 100)] }),
      null,
    );
  });

  it("all of it for a cancelled order or a withdrawal, the share for a card refund", () => {
    assert.equal(of({ cancelled: true })?.due, 100);
    assert.equal(of({ withdrawal: true })?.due, 100);
    assert.equal(of({ refunded: 2_500 })?.due, 25);
    assert.equal(of({ refunded: 2_500, withdrawal: true })?.due, 25);
    assert.equal(of({ refunded: 20_000 })?.due, 100);
  });

  it("only what is not taken back yet, and gone once nothing is left", () => {
    const entries = [
      row("accrue:order_1", 100),
      row("os:accrual-back:order_1:25", -25),
      row("os:accrual-back:order_2:10", -10),
    ];
    assert.deepEqual(of({ entries, refunded: 5_000 }), {
      earned: 100,
      taken: 25,
      due: 25,
      cancelled: false,
      refunded: 5_000,
      withdrawal: false,
    });
    assert.equal(of({ entries, refunded: 2_500 }), null);
  });

  it("never more than the balance holds, and still says so when it holds nothing", () => {
    assert.equal(of({ cancelled: true, balance: 40 })?.due, 40);
    assert.equal(of({ cancelled: true, balance: 0 })?.due, 0);
  });
});
