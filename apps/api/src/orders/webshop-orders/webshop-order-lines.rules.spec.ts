import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  lineEditRefusal,
  lineIncreaseRefusal,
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
  MAY THE ORDER COST MORE (card 551c792e). WHAT TURNS IT RED: an order whose money is in takes a dearer line nobody collects; one that
  still waits for its money, or only holds it, does not take it.
*/
describe("lineIncreaseRefusal", () => {
  const payment = {
    method: "Stripe",
    state: "AUTHORIZED" as const,
    authorized: 5000,
    toCapture: 5000,
    captured: 0,
    refunded: 0,
    stripePaymentIntentId: null,
  };
  const waiting = { payment, transferReceipt: null, externalPaid: false };

  it("the money is in: a transfer, a paid invoice, a captured card, or credits that cover it all", () => {
    for (const [input, reason] of [
      [{ ...waiting, transferReceipt: { amount: 5000 } }, /utalása/],
      [{ ...waiting, externalPaid: true }, /utalása/],
      [{ ...waiting, payment: { ...payment, captured: 5000 } }, /le van vonva/],
      [{ ...waiting, payment: { ...payment, paidByCredits: 5000 } }, /pont/],
    ] as const)
      assert.match(lineIncreaseRefusal(input) ?? "", reason);
  });

  it("held, or to be paid on receipt or by transfer: it may", () => {
    for (const input of [
      waiting,
      { ...waiting, payment: null },
      {
        ...waiting,
        payment: { ...payment, state: "AWAITING" as const, authorized: 0 },
      },
    ])
      assert.equal(lineIncreaseRefusal(input), null);
  });
});
