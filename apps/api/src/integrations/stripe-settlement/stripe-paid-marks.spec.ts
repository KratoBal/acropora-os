import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { PAID_MARK_SOURCES } from "../../billing/paid-marks/paid-marks-auto.scheduler.js";
import {
  stripePaidMarkPlanFrom,
  type StripeLiveInvoiceInput,
  type StripePaidMarkLineInput,
} from "./stripe-paid-marks.js";

const D = (value: string | number) => new Prisma.Decimal(value);

const line = (
  over: Partial<StripePaidMarkLineInput> = {},
): StripePaidMarkLineInput => ({
  transactionId: "txn_1",
  paymentIntentId: "pi_1",
  currency: "huf",
  amount: D(12_700),
  // 23:30 UTC on 12-21 is already 12-22 in Budapest
  stripeCreatedAt: new Date("2026-12-21T23:30:00Z"),
  invoiceNumbers: ["E-ACR-2026-100"],
  refunded: false,
  ...over,
});

const live = (
  entries: Record<string, number | null>,
  currency = "HUF",
): Map<string, StripeLiveInvoiceInput> =>
  new Map(
    Object.entries(entries).map(([number, gross]) => [
      number,
      { grossAmount: gross === null ? null : D(gross), currency },
    ]),
  );

describe("stripePaidMarkPlanFrom", () => {
  it("marks the invoice with its gross, dated the Budapest day Stripe took the money", () => {
    const plan = stripePaidMarkPlanFrom({
      lines: [line()],
      liveInvoices: live({ "E-ACR-2026-100": 12_700 }),
    });
    assert.equal(plan.source, "STRIPE");
    assert.deepEqual(plan.exceptions, []);
    assert.deepEqual(plan.marks, [
      {
        invoiceNumber: "E-ACR-2026-100",
        date: "2026-12-22",
        amount: "12700",
        title: "bankkártya",
        note: "Stripe, 2026-12-22, PaymentIntent: pi_1",
        sourceRef: "txn_1",
      },
    ]);
  });

  it("a mixed cart: one payment, two invoices, each marked with its own gross", () => {
    const plan = stripePaidMarkPlanFrom({
      lines: [line({ amount: D(20_000), invoiceNumbers: ["E-2", "E-1"] })],
      liveInvoices: live({ "E-1": 12_000, "E-2": 8_000 }),
    });
    assert.deepEqual(
      plan.marks.map((m) => [m.invoiceNumber, m.amount, m.sourceRef]),
      [
        ["E-1", "12000", "txn_1"],
        ["E-2", "8000", "txn_1"],
      ],
    );
  });

  it("the gross not adding up to the amount taken is a line for a person, nothing is marked", () => {
    const plan = stripePaidMarkPlanFrom({
      lines: [line({ amount: D(12_699) })],
      liveInvoices: live({ "E-ACR-2026-100": 12_700 }),
    });
    assert.deepEqual(plan.marks, []);
    assert.equal(plan.exceptions[0]?.reason, "AMOUNT_MISMATCH");
    assert.equal(plan.exceptions[0]?.attention, true);
  });

  it("a refunded PaymentIntent is a line for a person; one that names no invoice is only counted", () => {
    const plan = stripePaidMarkPlanFrom({
      lines: [
        line({ refunded: true }),
        line({
          transactionId: "txn_2",
          paymentIntentId: "pi_2",
          refunded: true,
          invoiceNumbers: [],
        }),
      ],
      liveInvoices: live({ "E-ACR-2026-100": 12_700 }),
    });
    assert.deepEqual(plan.marks, []);
    assert.deepEqual(
      plan.exceptions.map((e) => [e.reference, e.reason, e.attention]),
      [
        ["pi_1", "REFUNDED", true],
        ["pi_2", "NO_INVOICE", false],
      ],
    );
  });

  it("an invoice stornoed since the payout was resolved is not marked", () => {
    const plan = stripePaidMarkPlanFrom({
      lines: [line()],
      liveInvoices: live({}),
    });
    assert.deepEqual(plan.marks, []);
    assert.equal(plan.exceptions[0]?.reason, "INVOICE_NOT_LIVE");
  });

  it("an invoice named by two payment lines is marked by neither", () => {
    const plan = stripePaidMarkPlanFrom({
      lines: [
        line(),
        line({ transactionId: "txn_2", paymentIntentId: "pi_2" }),
      ],
      liveInvoices: live({ "E-ACR-2026-100": 12_700 }),
    });
    assert.deepEqual(plan.marks, []);
    assert.deepEqual(
      plan.exceptions.map((e) => e.reason),
      ["SEVERAL_PAYMENTS", "SEVERAL_PAYMENTS"],
    );
  });

  it("a foreign currency or an unknown gross is a line for a person", () => {
    const foreign = stripePaidMarkPlanFrom({
      lines: [line({ currency: "eur" })],
      liveInvoices: live({ "E-ACR-2026-100": 12_700 }),
    });
    assert.equal(foreign.exceptions[0]?.reason, "FOREIGN_CURRENCY");
    const unknown = stripePaidMarkPlanFrom({
      lines: [line()],
      liveInvoices: live({ "E-ACR-2026-100": null }),
    });
    assert.equal(unknown.exceptions[0]?.reason, "INVOICE_AMOUNT_UNKNOWN");
    assert.deepEqual([...foreign.marks, ...unknown.marks], []);
  });

  it("the daily run carries the source behind its own switch", () => {
    const source = PAID_MARK_SOURCES.find((s) => s.source === "STRIPE");
    assert.equal(source?.switchName, "STRIPE_MARK_PAID");
    assert.equal(source?.run, undefined);
  });
});
