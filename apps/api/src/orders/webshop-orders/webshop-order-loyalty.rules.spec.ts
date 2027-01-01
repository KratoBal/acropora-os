import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MedusaLoyaltyEntry } from "../../integrations/medusa/medusa-admin.client.js";
import { takeBackOf, withSentBack } from "./webshop-order-loyalty.rules.js";

const row = (reference: string | null, points: number) =>
  ({
    reference,
    points,
    created_at: "2026-12-10T12:00:00.000Z",
  }) as MedusaLoyaltyEntry;

const BEFORE = "2026-12-09T12:00:00.000Z";
const AFTER = "2026-12-11T12:00:00.000Z";
const before = (amount: number) => ({ amount, created_at: BEFORE });
const after = (amount: number) => ({ amount, created_at: AFTER });

/** A confirmed order change, as the shop's history lists it. */
const change = (at: string, action: string, over: object = {}) => ({
  status: "confirmed",
  confirmed_at: at,
  actions: [{ action, ...over }],
});
const credit = (at: string, amount: number) =>
  change(at, "CREDIT_LINE_ADD", { amount });
const received = (at: string, quantity: number) =>
  change(at, "RECEIVE_RETURN_ITEM", {
    details: { reference_id: "item_1", quantity },
  });

const of = (over: Partial<Parameters<typeof takeBackOf>[0]> = {}) =>
  takeBackOf({
    orderId: "order_1",
    entries: [row("accrue:order_1", 100)],
    balance: 500,
    cancelled: false,
    withdrawal: false,
    total: 10_000,
    captured: 10_000,
    refunded: 0,
    refunds: [],
    items: [{ id: "item_1", unit_price: 10_000, is_tax_inclusive: true }],
    changes: [],
    ...over,
  });

/** Money given back after the closing: the refund, its credit line, and the total it leaves. */
const laterRefund = (amount: number) => ({
  refunded: amount,
  refunds: [after(amount)],
  changes: [credit(AFTER, amount)],
  total: 10_000 - amount,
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

  it("all of it for a cancelled order or a withdrawal, the share for a later refund", () => {
    assert.equal(of({ cancelled: true })?.due, 100);
    assert.equal(of({ withdrawal: true })?.due, 100);
    assert.equal(of(laterRefund(2_500))?.due, 25);
    assert.equal(of({ ...laterRefund(2_500), withdrawal: true })?.due, 25);
    assert.equal(of(laterRefund(10_000))?.due, 100);
  });

  it("only a withdrawal without a later refund lets the colleague take less", () => {
    assert.equal(of({ withdrawal: true })?.adjustable, true);
    assert.equal(of({ cancelled: true })?.adjustable, false);
    assert.equal(
      of({ ...laterRefund(2_500), withdrawal: true })?.adjustable,
      false,
    );
  });

  it("what went back before the closing is already left out of the points", () => {
    // a goodwill refund, then the closing: the points were computed on what was left
    const goodwill = {
      captured: 20_000,
      refunded: 5_000,
      refunds: [before(5_000)],
      changes: [credit(BEFORE, 5_000)],
      total: 15_000,
    };
    assert.equal(of(goodwill), null);
    assert.equal(
      of({ ...goodwill, withdrawal: true })?.refundedBeforeClosing,
      5_000,
    );
    // and a second one after it counts against what was left at closing
    const both = of({
      captured: 20_000,
      refunded: 8_000,
      refunds: [before(5_000), after(3_000)],
      changes: [credit(BEFORE, 5_000), credit(AFTER, 3_000)],
      total: 12_000,
    });
    assert.equal(both?.refunded, 3_000);
    assert.equal(both?.refundedBeforeClosing, 5_000);
    assert.equal(both?.due, 20);
  });

  it("paying back after the closing what was owed at it is not a reason", () => {
    // a line removed before the closing: the total is lower, no credit line, the money goes back later
    assert.equal(
      of({
        captured: 20_000,
        total: 15_000,
        refunded: 5_000,
        refunds: [after(5_000)],
      }),
      null,
    );
  });

  it("goods that come back after the closing count, though they leave no credit line", () => {
    const back = of({
      captured: 20_000,
      total: 10_000,
      refunded: 10_000,
      refunds: [after(10_000)],
      changes: [received(AFTER, 1)],
    });
    assert.equal(back?.refunded, 10_000);
    assert.equal(back?.due, 50);
    // received before the closing: already left out
    assert.equal(
      of({
        captured: 20_000,
        total: 10_000,
        refunded: 10_000,
        refunds: [after(10_000)],
        changes: [received(BEFORE, 1)],
      }),
      null,
    );
  });

  it("goods taken in as damaged count as the intact ones do", () => {
    const damaged = (quantity: number) =>
      change(AFTER, "RECEIVE_DAMAGED_RETURN_ITEM", {
        details: { reference_id: "item_1", quantity },
      });
    const one = {
      captured: 20_000,
      total: 10_000,
      refunded: 10_000,
      refunds: [after(10_000)],
    };
    assert.equal(of({ ...one, changes: [damaged(1)] })?.due, 50);
    const mixed = of({
      captured: 30_000,
      total: 10_000,
      refunded: 20_000,
      refunds: [after(20_000)],
      changes: [received(AFTER, 1), damaged(1)],
    });
    assert.equal(mixed?.due, 67);
  });

  it("a change that leaves the total alone does not stand in the way", () => {
    for (const action of [
      "FULFILL_ITEM",
      "DELIVER_ITEM",
      "RETURN_ITEM",
      "WRITE_OFF_ITEM",
      "UPDATE_ORDER_PROPERTIES",
    ]) {
      const signal = of({
        ...laterRefund(2_500),
        changes: [change(AFTER, action), credit(AFTER, 2_500)],
      });
      assert.equal(signal?.undated, false);
      assert.equal(signal?.due, 25);
    }
  });

  it("says a refund it cannot place, and computes no amount from it", () => {
    const base = { refunded: 2_500, total: 7_500 };
    const unplaced = [
      { refunds: [] },
      { refunds: [{ amount: 2_500 }] },
      { refunds: [after(1_000)] },
      { refunds: [after(2_500)], changes: null },
      { refunds: [after(2_500)], changes: [change(AFTER, "ITEM_UPDATE")] },
      {
        refunds: [after(2_500)],
        changes: [change(AFTER, "ITEM_ADJUSTMENTS_REPLACE")],
      },
      {
        refunds: [after(2_500)],
        changes: [change(AFTER, "SHIPPING_ADJUSTMENTS_REPLACE")],
      },
      { refunds: [after(2_500)], changes: [change(AFTER, "A_LATER_ACTION")] },
      { refunds: [after(2_500)], items: [], changes: [received(AFTER, 1)] },
    ];
    for (const over of unplaced) {
      const signal = of({ ...base, ...over });
      assert.equal(signal?.undated, true);
      assert.equal(signal?.due, 0);
      assert.equal(signal?.adjustable, false);
      assert.equal(signal?.refunded, 2_500);
    }
    // a cancelled order needs no date: all of it
    assert.equal(of({ cancelled: true, refunded: 2_500 })?.due, 100);
  });

  it("only what is not taken back yet, and gone once nothing is left", () => {
    const entries = [
      row("accrue:order_1", 100),
      row("os:accrual-back:order_1:0", -25),
      row("os:accrual-back:order_2:0", -10),
    ];
    assert.deepEqual(of({ entries, ...laterRefund(5_000) }), {
      earned: 100,
      taken: 25,
      due: 25,
      cancelled: false,
      refunded: 5_000,
      refundedBeforeClosing: 0,
      withdrawal: false,
      adjustable: false,
      undated: false,
    });
    assert.equal(of({ entries, ...laterRefund(2_500) }), null);
  });

  it("never more than the balance holds, and still says so when it holds nothing", () => {
    assert.equal(of({ cancelled: true, balance: 40 })?.due, 40);
    assert.equal(of({ cancelled: true, balance: 0 })?.due, 0);
  });

  it("says how much of the refunds it counts the bank sent back", () => {
    const bounced = { ...after(2_500), sentBack: true };
    const one = of({ ...laterRefund(2_500), refunds: [bounced] });
    assert.equal(one?.refunded, 2_500);
    assert.equal(one?.sentBack, 2_500);
    assert.equal(one?.due, 25);
    assert.equal(
      of({ cancelled: true, refunded: 2_500, refunds: [bounced] })?.sentBack,
      2_500,
    );
    // one from before the closing is not among the refunds the figure counts
    const earlier = of({
      ...laterRefund(2_500),
      refunded: 3_500,
      refunds: [{ ...before(1_000), sentBack: true }, after(2_500)],
    });
    assert.equal(earlier?.refunded, 2_500);
    assert.equal(earlier?.sentBack, undefined);
    assert.equal(earlier?.sentBackBeforeClosing, 1_000);
    assert.equal(one?.sentBackBeforeClosing, undefined);
  });

  it("a bounced refund is marked until it is put right, and dropped where the shop refunded it again", () => {
    const refunds = [
      { id: "ref_1", ...after(2_500) },
      { id: "ref_2", ...after(1_000) },
    ];
    const marked = withSentBack(refunds, [{ refundId: "ref_1" }]);
    assert.deepEqual(
      marked.refunds.map((one) => !!one.sentBack),
      [true, false],
    );
    assert.equal(marked.repeated, 0);
    const again = withSentBack(refunds, [
      { refundId: "ref_1", settled: { how: "in_shop" } },
    ]);
    assert.deepEqual(
      again.refunds.map((one) => one.id),
      ["ref_2"],
    );
    assert.equal(again.repeated, 2_500);
    // the note turned after that: its settlement moved aside, the money stands in two rows all the same
    for (const settled of [undefined, { how: "transferred" }]) {
      const turned = withSentBack(refunds, [
        {
          refundId: "ref_1",
          ...(settled && { settled }),
          settledBefore: [{ how: "in_shop" }],
        },
      ]);
      assert.deepEqual(
        turned.refunds.map((one) => one.id),
        ["ref_2"],
      );
      assert.equal(turned.repeated, 2_500);
    }
    // put right another way, the row stands for money the customer did get
    for (const how of ["transferred", "at_stripe", "customer_has_it"]) {
      const settled = withSentBack(refunds, [
        { refundId: "ref_1", settled: { how } },
      ]);
      assert.deepEqual(settled, { refunds, repeated: 0 });
    }
  });
});
