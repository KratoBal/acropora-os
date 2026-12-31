import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  creditTotalOf,
  loyaltyInvoiceShapeOf,
  orderCreditsOf,
} from "./webshop-order-credits.rules.js";

/*
  A RENDELÉS JÓVÁÍRÁSAI (kártya e62a1a64). MI PIROSÍT: a hűségpont vagy az ajándékkártya sora nem ismerődik fel (a nézet nem mutatja, a
  számla nem viszi); a pontok száma nem a sor metaadatából jön; egy ismeretlen hivatkozás hűségpontként vagy ajándékkártyaként jelenik meg;
  nulla vagy negatív összegű sor számít; az összeg összege kerekítési hibával jön; a számla alakjának kapcsolója bármi másra `discount`.
*/
const line = (over: Record<string, unknown>) => ({
  id: "cl_1",
  amount: 400,
  reference: "loyalty_points",
  reference_id: "cus_1",
  metadata: { points: 400 },
  ...over,
});

describe("orderCreditsOf", () => {
  it("a hűségpont a metaadatából mondja a pontok számát", () => {
    assert.deepEqual(orderCreditsOf({ credit_lines: [line({})] }), [
      {
        id: "cl_1",
        kind: "loyalty",
        label: "Hűségpont",
        amount: 400,
        points: 400,
      },
    ]);
  });

  it("az ajándékkártya külön fajta, pont nélkül", () => {
    assert.deepEqual(
      orderCreditsOf({
        credit_lines: [
          line({
            id: "cl_2",
            reference: "gift_card",
            metadata: null,
            amount: 5000,
          }),
        ],
      }),
      [
        {
          id: "cl_2",
          kind: "gift_card",
          label: "Ajándékkártya",
          amount: 5000,
          points: null,
        },
      ],
    );
  });

  it("az ismeretlen hivatkozás `other`, és a neve a feliratban áll, nem hűségpontnak látszik", () => {
    const [credit] = orderCreditsOf({
      credit_lines: [line({ reference: "valami" })],
    });
    assert.equal(credit!.kind, "other");
    assert.match(credit!.label, /valami/);
  });

  // card 75f31f5b. MI PIROSÍT: a Medusa belső hivatkozás-neve áll a lapon a jóváírás neveként
  it("a visszatérítés könyvelt jóváírása magyar nevet kap", () => {
    const [credit] = orderCreditsOf({
      credit_lines: [line({ reference: "payment_collection" })],
    });
    assert.equal(credit!.label, "Befizetés jóváírása");
  });

  it("a nulla és a negatív összegű sor nem jóváírás; a hiányzó lista üres", () => {
    assert.deepEqual(
      orderCreditsOf({
        credit_lines: [line({ amount: 0 }), line({ amount: -5 })],
      }),
      [],
    );
    assert.deepEqual(orderCreditsOf({}), []);
    assert.deepEqual(orderCreditsOf({ credit_lines: null }), []);
  });

  it("a Medusa szöveges és nyers összege is szám", () => {
    const credits = orderCreditsOf({
      credit_lines: [
        line({ amount: "400" }),
        line({ id: "cl_3", amount: { value: "250", precision: 20 } }),
      ],
    } as never);
    assert.deepEqual(
      credits.map((credit) => credit.amount),
      [400, 250],
    );
  });

  it("a pontok száma csak pozitív egész: tört és szöveg nem pont", () => {
    for (const bad of [1.5, "x", 0, -3, null]) {
      const [credit] = orderCreditsOf({
        credit_lines: [line({ metadata: { points: bad } })],
      });
      assert.equal(credit!.points, null);
    }
  });

  it("az összeg két tizedesre kerekített", () => {
    assert.equal(
      creditTotalOf([
        { id: "a", kind: "loyalty", label: "x", amount: 0.1, points: null },
        { id: "b", kind: "loyalty", label: "x", amount: 0.2, points: null },
      ]),
      0.3,
    );
  });
});

describe("loyaltyInvoiceShapeOf", () => {
  it("alapból `discount` (A, Balázs döntése 2026-11-24: az UNAS „kedvezmény” sorként írta a pontot a számlára)", () => {
    assert.equal(loyaltyInvoiceShapeOf({}), "discount");
    for (const other of ["", "discount", "arengedmeny", "1", "true", "talan"])
      assert.equal(
        loyaltyInvoiceShapeOf({ WEBSHOP_LOYALTY_INVOICE_SHAPE: other }),
        "discount",
      );
  });

  it("csak a pontos `payment` (kis- és nagybetűtől és szóköztől függetlenül) kapcsol B-re", () => {
    assert.equal(
      loyaltyInvoiceShapeOf({ WEBSHOP_LOYALTY_INVOICE_SHAPE: "payment" }),
      "payment",
    );
    assert.equal(
      loyaltyInvoiceShapeOf({ WEBSHOP_LOYALTY_INVOICE_SHAPE: "  PAYMENT " }),
      "payment",
    );
  });
});

/*
  THE SURPLUS WRITTEN BACK TO THE CARD (card d305e78a): the shop records it as a NEGATIVE gift card line on the order. MI PIROSÍT:
  the negative line is dropped (the order reads as having taken the whole 12 000 off), it comes off another card, or the netted
  order is not a fully covered one any more.
*/
describe("orderCreditsOf: written back to the card", () => {
  const card = (id: string, amount: number, reference_id = "gcard_1") =>
    line({
      id,
      amount,
      reference: "gift_card",
      reference_id,
      metadata: null,
    });

  it("takes what was written back off the card's line, and says how much", () => {
    const credits = orderCreditsOf({
      credit_lines: [card("cl_1", 12000), card("cl_2", -500)],
    });
    assert.deepEqual(credits, [
      {
        id: "cl_1",
        kind: "gift_card",
        label: "Ajándékkártya",
        amount: 11500,
        points: null,
        returned: 500,
      },
    ]);
    assert.equal(creditTotalOf(credits), 11500);
  });

  it("adds up several write-backs, on their own card only", () => {
    assert.deepEqual(
      orderCreditsOf({
        credit_lines: [
          card("cl_1", 5000, "gcard_1"),
          card("cl_2", 3000, "gcard_2"),
          card("cl_3", -500, "gcard_2"),
          card("cl_4", -250, "gcard_2"),
        ],
      }).map((credit) => [credit.id, credit.amount, credit.returned]),
      [
        ["cl_1", 5000, undefined],
        ["cl_2", 2250, 750],
      ],
    );
  });

  it("drops a card whose whole share went back", () => {
    assert.deepEqual(
      orderCreditsOf({
        credit_lines: [card("cl_1", 500), card("cl_2", -500)],
      }),
      [],
    );
  });

  /* card b5677bad. What turns red: the invoice and the order's page carry points the customer got back */
  const points = (id: string, amount: number, metadata: unknown = null) =>
    line({ id, amount, metadata });

  it("takes the points written back off the points' line, the amount and the count alike", () => {
    assert.deepEqual(
      orderCreditsOf({
        credit_lines: [
          points("cl_1", 16500, { points: 16500 }),
          points("cl_2", -8000),
          points("cl_3", -500),
        ],
      }),
      [
        {
          id: "cl_1",
          kind: "loyalty",
          label: "Hűségpont",
          amount: 8000,
          points: 8000,
          returned: 8500,
        },
      ],
    );
  });

  it("counts the points by what they were worth, not one by one", () => {
    const [credit] = orderCreditsOf({
      credit_lines: [
        points("cl_1", 5000, { points: 1000 }),
        points("cl_2", -2000),
      ],
    });
    assert.deepEqual([credit!.amount, credit!.points], [3000, 600]);
  });

  it("a write-back belongs to its own payer: points never lower a gift card with the same id", () => {
    assert.deepEqual(
      orderCreditsOf({
        credit_lines: [
          card("cl_1", 500, "same"),
          line({ id: "cl_2", amount: -500, reference_id: "same" }),
        ],
      }).map((credit) => [credit.kind, credit.amount]),
      [["gift_card", 500]],
    );
  });

  it("drops the points when all of them went back", () => {
    assert.deepEqual(
      orderCreditsOf({
        credit_lines: [
          points("cl_1", 400, { points: 400 }),
          points("cl_2", -400),
        ],
      }),
      [],
    );
  });
});
