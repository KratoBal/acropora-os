import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  pickupCloseDecision,
  pickupMoneyOf,
  pickupUnpaidOf,
  receiptPossible,
} from "./webshop-order-pickup-close.rules.js";

/*
  A BOLTI ÁTVÉTEL LEZÁRÁSA (acrobot 85698, 85963; barracuda 85961, 85969). MI PIROSÍT: ha számla vagy pénz nélkül kérdés nélkül lezár; ha tilt a
  kimondott választás ellenére; ha a nyugta ott is választható, ahol a pénz nem a pénztárgépen megy át; ha rendezett rendelésnél is kérdez.
*/
const asked = {
  to: "closed" as const,
  storePickup: true,
  invoiceNumber: null as string | null,
  issuing: false,
  money: "at_counter" as const,
  closeUnpaid: false,
};
const sentence = (input: Parameters<typeof pickupCloseDecision>[0]) => {
  const decision = pickupCloseDecision(input);
  assert.equal(decision.kind, "ask");
  return (decision as { sentence: string }).sentence;
};

describe("closing a store pickup", () => {
  it("asks when there is no invoice; the receipt is offered only where it was paid at the counter", () => {
    assert.match(
      sentence(asked),
      /^Ehhez a rendeléshez nincs kiállított számla\. Állítsd ki a számlát, vagy jelöld, hogy a vevő nyugtát kapott/,
    );
    assert.match(
      sentence({ ...asked, money: "settled" }),
      /Nyugta csak a boltban fizetett rendelésnél választható/,
    );
    assert.match(
      sentence({ ...asked, issuing: true }),
      /A kiállítása folyamatban van, vagy az eredménye bizonytalan/,
    );
  });

  it("goes with the operator's choice, the receipt's number trimmed or left out", () => {
    for (const [given, kept] of [
      [" 2876/00003 ", "2876/00003"],
      ["  ", null],
      [undefined, null],
    ] as const)
      assert.deepEqual(
        pickupCloseDecision({
          ...asked,
          choice: "receipt",
          receiptNumber: given,
        }),
        {
          kind: "trace",
          invoice: "receipt",
          receiptNumber: kept,
          unpaid: null,
        },
      );
    // a number typed before the other choice is not a receipt
    assert.deepEqual(
      pickupCloseDecision({
        ...asked,
        choice: "later",
        receiptNumber: "2876/00003",
      }),
      { kind: "trace", invoice: "later", receiptNumber: null, unpaid: null },
    );
  });

  it("refuses the receipt where the money did not go through the till, and beside an invoice on its way", () => {
    for (const other of [
      { money: "settled" as const },
      { money: "transfer" as const, closeUnpaid: true },
      { issuing: true },
    ]) {
      assert.match(
        sentence({ ...asked, ...other, choice: "receipt" }),
        /^Ehhez a rendeléshez nincs kiállított számla/,
      );
      assert.equal(
        pickupCloseDecision({ ...asked, ...other, choice: "later" }).kind,
        "trace",
      );
    }
    assert.deepEqual(
      [
        receiptPossible("at_counter", false),
        receiptPossible("at_counter", true),
        receiptPossible("settled", false),
        receiptPossible("transfer", false),
      ],
      [true, false, false, false],
    );
  });

  it("the money that is not in is asked by itself, with an invoice too, and the invoice's choice does not answer it", () => {
    const unpaid = { ...asked, money: "shared_card" as const };
    const invoiced = { ...unpaid, invoiceNumber: "ACRW-1" };
    assert.match(
      sentence(invoiced),
      /^Ennek a rendelésnek a pénze még nincs nálunk\. A kártyát a kosár másik rendelésének Kiszállítása terheli meg/,
    );
    assert.deepEqual(pickupCloseDecision({ ...invoiced, closeUnpaid: true }), {
      kind: "trace",
      invoice: null,
      receiptNumber: null,
      unpaid: "shared_card",
    });
    // both missing: both sentences, the money first; answering one leaves the other
    assert.match(sentence(unpaid), /pénze még nincs nálunk.*nincs kiállított/);
    assert.doesNotMatch(
      sentence({ ...unpaid, choice: "later" }),
      /nincs kiállított/,
    );
    assert.doesNotMatch(
      sentence({ ...unpaid, closeUnpaid: true }),
      /pénze még nincs/,
    );
    assert.deepEqual(
      pickupCloseDecision({ ...unpaid, choice: "later", closeUnpaid: true }),
      {
        kind: "trace",
        invoice: "later",
        receiptNumber: null,
        unpaid: "shared_card",
      },
    );
  });

  it("neither asks nor leaves a trace when all is in order, on another step, or for a shipped order", () => {
    for (const other of [
      { invoiceNumber: "ACRW-1" },
      { invoiceNumber: "ACRW-1", money: "settled" as const },
      { to: "closed_unsuccessfully" as const, money: "transfer" as const },
      { to: "ready_for_pickup" as const },
      { storePickup: false, money: "transfer" as const },
    ])
      for (const choice of [undefined, "receipt", "later"] as const)
        for (const closeUnpaid of [false, true])
          assert.deepEqual(
            pickupCloseDecision({ ...asked, ...other, choice, closeUnpaid }),
            { kind: "go" },
          );
  });
});

describe("where the money of a store pickup is when it is closed", () => {
  type Order = Parameters<typeof pickupMoneyOf>[0];
  const collection = (
    provider: string,
    status: string,
    more: { captured?: number; refunded?: number; authorized?: number } = {},
  ) => ({
    status,
    amount: 5000,
    captured_amount: more.captured ?? 0,
    refunded_amount: more.refunded ?? 0,
    authorized_amount: more.authorized ?? 0,
    payments: [{ provider_id: provider, data: { id: "pi_1" } }],
  });
  const order = (collections: unknown[], more: object = {}) =>
    ({
      total: 5000,
      status: "pending",
      discount_total: 0,
      credit_lines: [],
      metadata: null,
      payment_collections: collections,
      ...more,
    }) as unknown as Order;
  const STRIPE = "pp_stripe_stripe";
  const TRANSFER = "pp_acropora_transfer";
  const PICKUP_OF = { metadata: { acropora_parent_order_id: "order_1" } };
  const hold = collection(STRIPE, "authorized", { authorized: 5000 });

  it("paid at the counter, whatever the shop has booked", () => {
    for (const provider of ["pp_system_default", "pp_acropora_cod"])
      assert.equal(
        pickupMoneyOf(
          order([collection(provider, "authorized", { authorized: 5000 })]),
          {},
        ),
        "at_counter",
      );
  });

  it("a plain card's live hold is taken by the closing; the pickup half of a mixed cart's is not, until it is captured", () => {
    assert.equal(pickupMoneyOf(order([hold]), {}), "settled");
    assert.equal(pickupMoneyOf(order([hold], PICKUP_OF), {}), "shared_card");
    assert.equal(
      pickupMoneyOf(
        order([collection(STRIPE, "completed", { captured: 5000 })], PICKUP_OF),
        {},
      ),
      "settled",
    );
  });

  it("a card without a live hold is not paid: a released hold, the new half of a split order", () => {
    for (const collections of [
      [collection(STRIPE, "canceled")],
      [collection(STRIPE, "not_paid")],
      [collection(STRIPE, "canceled"), collection(STRIPE, "awaiting")],
    ])
      assert.equal(pickupMoneyOf(order(collections), {}), "card");
    // nothing says how it will be paid
    assert.equal(
      pickupMoneyOf(order([{ ...hold, status: "not_paid", payments: [] }]), {}),
      "unknown",
    );
  });

  it("paid through the link it is settled, on whichever payment the money stands", () => {
    const paid = collection(STRIPE, "completed", { captured: 5000 });
    for (const first of ["canceled", "not_paid", "awaiting"])
      assert.equal(
        pickupMoneyOf(order([collection(STRIPE, first), paid]), {}),
        "settled",
        first,
      );
    // a part of it is not the whole
    assert.equal(
      pickupMoneyOf(
        order([
          collection(STRIPE, "not_paid"),
          collection(STRIPE, "completed", { captured: 1200 }),
        ]),
        {},
      ),
      "card",
    );
  });

  it("nothing to pay is nothing to ask: credits cover it all", () => {
    assert.equal(
      pickupMoneyOf(
        order([collection(STRIPE, "not_paid")], {
          total: 0,
          credit_lines: [
            {
              id: "c",
              amount: 5000,
              reference: "gift_card",
              reference_id: null,
              metadata: null,
            },
          ],
        }),
        {},
      ),
      "settled",
    );
  });

  it("a transfer is in when the OS or the shop says so; the advance alone leaves the balance", () => {
    const waiting = order([collection(TRANSFER, "awaiting")]);
    for (const [known, expected] of [
      [{}, "transfer"],
      [{ receipt: null, external: { paid: false } }, "transfer"],
      [{ receipt: { advance: false } }, "settled"],
      [{ external: { paid: true } }, "settled"],
      [{ receipt: { advance: true } }, "balance"],
      [{ receipt: { advance: true }, balance: {} }, "settled"],
    ] as const)
      assert.equal(pickupMoneyOf(waiting, known), expected);
    assert.equal(
      pickupMoneyOf(
        order([collection(TRANSFER, "authorized", { captured: 2000 })]),
        {},
      ),
      "balance",
    );
    assert.equal(
      pickupMoneyOf(
        order([collection(TRANSFER, "completed", { captured: 5000 })]),
        {},
      ),
      "settled",
    );
  });

  it("money given back is not money still to come", () => {
    for (const refunded of [5000, 1000])
      assert.equal(
        pickupMoneyOf(
          order([
            collection(STRIPE, "completed", { captured: 5000, refunded }),
          ]),
          {},
        ),
        "settled",
      );
    assert.deepEqual(
      (["at_counter", "settled", "card"] as const).map(pickupUnpaidOf),
      [null, null, "card"],
    );
  });
});
