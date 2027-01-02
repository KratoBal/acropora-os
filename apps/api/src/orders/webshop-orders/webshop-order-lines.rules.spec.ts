import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { webshopLineChange, webshopLineTotalRefusal } from "@acropora/types";

import {
  customLineVatRateOf,
  lineEditRefusal,
  lineTotalLimits,
} from "./webshop-order-lines.rules.js";

/*
  MIKOR MÓDOSÍTHATÓK A TÉTELEK. MI PIROSÍT: Kiszállítás után vagy lezárt
  rendelésen módosítható; kiállított (vagy kiállítás alatti) számla vagy
  feladott csomag mellett módosítható; a számla-vázlat megakasztja.
*/
describe("lineEditRefusal", () => {
  const open = { invoice: null, parcel: null };

  it("before Kiszállítás the lines can change; a draft invoice is no obstacle", () => {
    for (const status of [
      "pending_processing",
      "confirmed",
      "stocking",
    ] as const)
      assert.equal(lineEditRefusal({ ...open, status }), null);
    assert.equal(
      lineEditRefusal({
        status: "stocking",
        invoice: { id: "i", status: "DRAFT", number: null },
        parcel: null,
      }),
      null,
    );
  });

  it("from Kiszállítás on, and on a closed order, they cannot", () => {
    for (const status of [
      "out_for_delivery",
      "ready_for_pickup",
      "closed",
      "closed_unsuccessfully",
      null,
    ] as const)
      assert.match(
        lineEditRefusal({ ...open, status }) ?? "",
        /Kiszállítás előtt/,
      );
  });

  it("an issued or issuing invoice, or a parcel, stops them with the reason", () => {
    for (const invoiceStatus of ["ISSUED", "ISSUING"] as const)
      assert.match(
        lineEditRefusal({
          status: "stocking",
          invoice: { id: "i", status: invoiceStatus, number: "E-1" },
          parcel: null,
        }) ?? "",
        /nem módosítható/,
      );
    // after the storno the next invoice carries the same lines, so they stay as they are
    assert.match(
      lineEditRefusal({
        status: "stocking",
        invoice: null,
        parcel: null,
        cancelledInvoice: { id: "i", number: "E-1" },
      }) ?? "",
      /sztornózták/,
    );
    assert.match(
      lineEditRefusal({
        status: "stocking",
        invoice: null,
        parcel: {
          carrier: "FOXPOST",
          reference: "38",
          parcelNumber: "CLFOX1",
          stub: false,
          size: null,
          codHuf: null,
          createdAt: "2026-10-05T12:00:00.000Z",
          trackingUrl: null,
        },
      }) ?? "",
      /csomag lemondása után/,
    );
  });
});

/*
  WHAT THE TOTAL MAY BECOME (card 551c792e). WHAT TURNS IT RED: an order whose money is in takes a dearer line nobody collects; a slipped
  price cannot be put back; a fully paid transfer gets cheaper, and no invoice can be issued for it; or an order that still waits for its
  money is held back.
*/
describe("lineTotalLimits", () => {
  const payment = {
    method: "Stripe",
    state: "AUTHORIZED" as const,
    authorized: 5000,
    toCapture: 5000,
    captured: 0,
    refunded: 0,
    stripePaymentIntentId: null,
  };
  const waiting = {
    total: 5000,
    payment,
    transferReceipt: null,
    balanceReceipt: null,
    externalPaid: false,
  };
  /** The sentence for a change to `next`, or null. */
  const to = (input: Parameters<typeof lineTotalLimits>[0], next: number) =>
    webshopLineTotalRefusal(lineTotalLimits(input), input.total, {
      difference: next - input.total,
    });

  it("a transfer paid in full: not a forint more, not a forint less, and an order already below it may go back up", () => {
    const paid = {
      ...waiting,
      transferReceipt: { amount: "5000.0000", advance: false },
    };
    assert.match(
      to(paid, 5001) ?? "",
      /megérkezett \(5\u00a0000 Ft\).*ennél több/,
    );
    assert.match(to(paid, 4999) ?? "", /számla nem állítható ki/);
    const slipped = { ...paid, total: 1000 };
    assert.equal(to(slipped, 5000), null);
    assert.match(to(slipped, 5001) ?? "", /ennél több/);
    // the advance and the balance are together the whole sum
    const both = {
      ...waiting,
      transferReceipt: { amount: "3000", advance: true },
      balanceReceipt: { amount: "2000" },
    };
    assert.match(to(both, 4999) ?? "", /5\u00a0000 Ft/);
  });

  it("a captured card: down freely, back up to what was taken and not returned, no further", () => {
    const taken = {
      ...waiting,
      payment: { ...payment, state: "CAPTURED" as const, captured: 5000 },
    };
    assert.equal(to(taken, 1000), null);
    assert.equal(lineTotalLimits(taken)?.paid, 5000);
    assert.equal(to({ ...taken, total: 1000 }, 5000), null);
    assert.match(to({ ...taken, total: 1000 }, 5001) ?? "", /le van vonva/);
    const returned = {
      ...taken,
      total: 1000,
      payment: {
        ...taken.payment,
        state: "PARTIALLY_REFUNDED" as const,
        refunded: 4000,
      },
    };
    assert.match(to(returned, 1001) ?? "", /1\u00a0000 Ft/);
  });

  it("a waiting hold with a difference paid on top: the order may still be raised", () => {
    const topped = {
      ...waiting,
      total: 7100,
      payment: { ...payment, authorized: 4700, captured: 2400 },
    };
    assert.equal(lineTotalLimits(topped), undefined);
    assert.equal(to(topped, 9000), null);
  });

  it("an advance, or credits that paid it all: no more than now, in its own words; less goes", () => {
    for (const [input, reason] of [
      [
        { ...waiting, transferReceipt: { amount: "3000", advance: true } },
        /előlege már megérkezett/,
      ],
      [{ ...waiting, payment: { ...payment, paidByCredits: 5000 } }, /pont/],
    ] as const) {
      assert.match(to(input, 5001) ?? "", reason);
      assert.equal(to(input, 4999), null);
    }
  });

  it("a paid invoice without a recorded receipt: the total stays", () => {
    const paid = { ...waiting, externalPaid: true };
    assert.match(to(paid, 5001) ?? "", /nem nőhet/);
    assert.match(to(paid, 4999) ?? "", /nem csökkenthető/);
  });

  it("held, or to be paid on receipt or by transfer: either way", () => {
    for (const input of [
      waiting,
      { ...waiting, payment: null },
      {
        ...waiting,
        payment: { ...payment, state: "AWAITING" as const, authorized: 0 },
      },
    ])
      assert.equal(lineTotalLimits(input), undefined);
    assert.equal(to(waiting, 9000), null);
  });
});

describe("webshopLineChange", () => {
  const line = { quantity: 2, unitPrice: 1000, total: 1800 };

  it("a discounted line keeps its share and is an estimate; removing it is exact", () => {
    assert.deepEqual(webshopLineChange(line, { unitPrice: 1500 }), {
      difference: 900,
      estimate: true,
    });
    assert.deepEqual(webshopLineChange(line, { quantity: 0 }), {
      difference: -1800,
      estimate: false,
    });
    assert.deepEqual(
      webshopLineChange({ ...line, total: 2000 }, { quantity: 3 }),
      { difference: 1000, estimate: false },
    );
  });

  it("the estimate may miss by the one forint of its rounding, no more", () => {
    const limits = { max: 1000, over: "x" };
    const by = (difference: number, estimate: boolean) =>
      webshopLineTotalRefusal(limits, 900, { difference, estimate });
    assert.equal(by(101, true), null);
    assert.equal(by(102, true), "x");
    assert.equal(by(101, false), "x");
  });
});

describe("customLineVatRateOf", () => {
  // WHAT TURNS IT RED: a mixed order, or one whose rates are not known, names a rate.
  it("the goods' one rate; two rates or none is not guessed", () => {
    const at = (...rates: number[]) => ({
      tax_lines: rates.map((rate) => ({ rate })),
    });
    assert.equal(customLineVatRateOf([at(27), at(27), {}]), 27);
    assert.equal(customLineVatRateOf([at(27), at(5)]), undefined);
    assert.equal(customLineVatRateOf([{ tax_lines: null }]), undefined);
    assert.equal(customLineVatRateOf([]), undefined);
  });
});
