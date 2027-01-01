import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@acropora/database";
import {
  szamlazzDocumentTotals,
  szamlazzLineAmounts,
  szamlazzUnitNetFromGross,
  type AuthenticatedUser,
} from "@acropora/types";

import {
  billingPosSaleOf,
  posSaleDraftProblem,
  posSaleRefusal,
  type PosSaleDraftFacts,
  type PosSaleInvoiceFact,
  type PosSaleRow,
} from "./billing-pos-sale.js";
import type { LoyaltyInvoiceShape } from "../orders/webshop-orders/webshop-order-credits.rules.js";
import type { BillingDocumentsRepository } from "./billing-documents.repository.js";
import { BillingDocumentsService } from "./billing-documents.service.js";
import type { BillingDocumentDraftDto } from "./dto/billing-document-draft.dto.js";

const d = (value: string) => new Prisma.Decimal(value);

/** The start of the invoice with the points as a discount, the shape in use. */
const startOf = (
  row: PosSaleRow,
  invoices: PosSaleInvoiceFact[],
  draft: { id: string } | null,
  shape: LoyaltyInvoiceShape = "discount",
) => billingPosSaleOf(row, invoices, draft, shape);

function sale(over: Partial<PosSaleRow> = {}): PosSaleRow {
  return {
    id: "sale-1",
    orderNumber: "POS-1",
    channel: "POS",
    status: "COMPLETED",
    customerId: "cust-1",
    paymentMethod: "CARD",
    discountPercent: d("10"),
    totalGross: d("10800"),
    loyaltyRedeemedPoints: null,
    loyaltyRedeemedHuf: null,
    posReturns: [],
    createdAt: new Date("2026-12-20T10:00:00Z"),
    // 23:30 UTC is the next day in Budapest
    completedAt: new Date("2026-12-20T23:30:00Z"),
    lines: [
      {
        variantId: "v-1",
        sku: "SKU-1",
        description: "Só",
        quantity: d("2"),
        unit: "db",
        taxRate: d("27"),
        lineGross: d("10000"),
        variant: { productId: "p-1" },
        posReturnLines: [],
      },
      {
        variantId: null,
        sku: "KÉZI",
        description: "Tömlő",
        quantity: d("1"),
        unit: "db",
        taxRate: d("27"),
        lineGross: d("2000"),
        variant: null,
        posReturnLines: [],
      },
    ],
    ...over,
  };
}

const live: PosSaleInvoiceFact = {
  id: "inv-1",
  number: "E-1",
  cancelled: false,
  currency: "HUF",
  grossAmount: null,
  lines: [],
};

/**
 * THE INVOICE OF A TILL SALE (card 159ffef1): the source switches the stock movement off, so the server checks the sale. WHAT TURNS
 * IT RED: a sale that is missing, is not a till sale, is not completed or has a live invoice is let through; a cancelled invoice
 * still blocks.
 */
describe("posSaleRefusal", () => {
  it("lets a completed till sale through, also after its invoice was cancelled", () => {
    assert.equal(posSaleRefusal(sale(), []), null);
    assert.equal(posSaleRefusal(sale(), [{ ...live, cancelled: true }]), null);
  });

  it("names why not", () => {
    assert.match(posSaleRefusal(null, [])!, /nem található/);
    assert.match(
      posSaleRefusal(sale({ channel: "UNAS" }), [])!,
      /nem található/,
    );
    assert.match(
      posSaleRefusal(sale({ status: "CANCELLED" }), [])!,
      /nincs lezárva/,
    );
    assert.match(posSaleRefusal(sale(), [live])!, /POS-1.*E-1/);
  });
});

describe("posSaleDraftProblem", () => {
  const item = (
    productId: string | null,
    quantity: string,
    variantId: string | null = null,
  ) => ({
    kind: "ITEM",
    productId,
    variantId,
    description: "tétel",
    quantity,
  });
  const problem = (
    lines: PosSaleDraftFacts["lines"],
    documentType = "INVOICE",
  ) =>
    posSaleDraftProblem(sale(), {
      documentType,
      currency: "HUF",
      grossAmount: "10800",
      lines,
    });

  it("takes the sold goods, fewer of them, and lines without a product", () => {
    assert.equal(problem([item("p-1", "2", "v-1"), item(null, "5")]), null);
    assert.equal(problem([item("p-1", "1")]), null);
  });

  // WHAT TURNS IT RED: a quantity split over two lines is compared line by line; the variant is not compared; a new product passes
  it("refuses more than was sold, on one line or on several, another variant and another product", () => {
    for (const lines of [
      [item("p-1", "3")],
      [item("p-1", "1"), item("p-1", "1.5")],
      [item("p-1", "1", "v-2")],
      [item("p-9", "1")],
    ])
      assert.match(problem(lines)!, /POS-1/, JSON.stringify(lines));
  });

  it("is an invoice only", () => {
    for (const type of ["PROFORMA", "ADVANCE_INVOICE", "DELIVERY_NOTE"])
      assert.match(problem([], type)!, /csak számla/);
  });
});

describe("billingPosSaleOf", () => {
  it("gives the lines at the paid price, the Budapest day and the draft to continue", () => {
    const start = startOf(sale(), [], { id: "draft-1" });
    assert.deepEqual(
      start.lines.map((line) => [
        line.productId,
        line.variantId,
        line.quantity,
        line.vatRatePercent,
        line.lineGross,
      ]),
      [
        ["p-1", "v-1", "2", "27", "9000"],
        [null, null, "1", "27", "1800"],
      ],
    );
    assert.equal(start.soldOn, "2026-12-21");
    assert.deepEqual(
      [start.invoice, start.draft, start.refusal],
      [null, { id: "draft-1" }, null],
    );
  });

  it("names the live invoice, and then offers no draft", () => {
    const start = startOf(sale(), [live], { id: "draft-1" });
    assert.deepEqual(start.invoice, {
      id: "inv-1",
      number: "E-1",
      holdsReturned: false,
    });
    assert.equal(start.draft, null);
    assert.match(start.refusal!, /E-1/);
  });
});

/*
  AFTER A RETURN (card 0beddccf). WHAT TURNS IT RED: the invoice still holds, or still asks money for, what the customer brought back;
  an invoice of a fully returned sale can be started; a product that was never on the sale is blamed on the return.
*/
describe("the invoice after a till return", () => {
  const back = (salt: string, saltGross: string, hose = "0") => {
    const base = sale();
    return sale({
      lines: [
        {
          ...base.lines[0]!,
          posReturnLines: [{ quantity: d(salt), gross: d(saltGross) }],
        },
        {
          ...base.lines[1]!,
          posReturnLines:
            hose === "0" ? [] : [{ quantity: d(hose), gross: d("1800") }],
        },
      ],
    });
  };
  const draft = (productId: string, quantity: string) => ({
    documentType: "INVOICE",
    currency: "HUF",
    grossAmount: "4500",
    lines: [
      { kind: "ITEM", productId, variantId: null, description: "Só", quantity },
    ],
  });

  it("starts from what was kept, at the paid price less the refund", () => {
    assert.deepEqual(
      startOf(back("1", "4500"), [], null).lines.map((line) => [
        line.sku,
        line.quantity,
        line.lineGross,
      ]),
      [
        ["SKU-1", "1", "4500"],
        ["KÉZI", "1", "1800"],
      ],
    );
    assert.deepEqual(
      startOf(back("2", "9000"), [], null).lines.map((line) => line.sku),
      ["KÉZI"],
    );
  });

  it("holds no more than was kept, and says why", () => {
    const row = back("1", "4500");
    assert.equal(posSaleDraftProblem(row, draft("p-1", "1")), null);
    assert.match(posSaleDraftProblem(row, draft("p-1", "2"))!, /visszavették/);
    assert.doesNotMatch(
      posSaleDraftProblem(row, draft("p-9", "1"))!,
      /visszavették/,
    );
  });

  /*
    A LINE WITHOUT A PRODUCT (barracuda, #3666). Paid 9000 + 1800; the hose came back for 1800. WHAT TURNS IT RED: the draft saved
    before the return can still be issued with the hose on it, under its own name, renamed, or hidden in another line's price.
  */
  describe("the typed line came back", () => {
    const hoseBack = () => {
      const base = sale();
      return sale({
        lines: [
          base.lines[0]!,
          {
            ...base.lines[1]!,
            posReturnLines: [{ quantity: d("1"), gross: d("1800") }],
          },
        ],
      });
    };
    const salt = {
      kind: "ITEM",
      productId: "p-1",
      variantId: "v-1",
      description: "Só",
      quantity: "2",
    };
    const typed = (description: string, quantity = "1") => ({
      kind: "ITEM",
      productId: null,
      variantId: null,
      description,
      quantity,
    });
    const asked = (
      grossAmount: string,
      lines: PosSaleDraftFacts["lines"],
      currency = "HUF",
      row = hoseBack(),
    ) =>
      posSaleDraftProblem(row, {
        documentType: "INVOICE",
        currency,
        grossAmount,
        lines,
      });

    it("the draft with both lines is refused, the one without it is not", () => {
      assert.match(
        asked("10800", [salt, typed("Tömlő")])!,
        /„Tömlő”.*visszavették/,
      );
      assert.equal(asked("9000", [salt]), null);
      // the same draft before the return
      assert.equal(asked("10800", [salt, typed("Tömlő")], "HUF", sale()), null);
    });

    it("by its name also when the sum would fit, however it was typed", () => {
      assert.match(asked("1800", [typed(" tömlő ")])!, /visszavették/);
      assert.match(
        asked("900", [{ ...salt, quantity: "1" }, typed("TÖMLŐ")])!,
        /visszavették/,
      );
    });

    it("by the money when it was renamed or hidden in a price", () => {
      assert.match(
        asked("10800", [salt, typed("Szolgáltatás")])!,
        /10\s800 Ft.*9\s?000 Ft/,
      );
      assert.match(asked("10800", [salt])!, /végösszege/);
    });

    it("lets the rounding of the form through, and not more", () => {
      // two pieces: a forint for the line and two for their unit price
      assert.equal(asked("9001", [salt]), null);
      assert.match(asked("9002", [salt])!, /végösszege/);
    });

    it("is in forints, the money that was given back", () => {
      assert.match(asked("23", [salt], "EUR")!, /forintban/);
      assert.equal(asked("23", [salt], "EUR", sale()), null);
    });

    it("half of it came back: the other half stays on the invoice", () => {
      const base = sale();
      const half = sale({
        lines: [
          base.lines[0]!,
          {
            ...base.lines[1]!,
            quantity: d("2"),
            posReturnLines: [{ quantity: d("1"), gross: d("900") }],
          },
        ],
      });
      assert.equal(
        asked("9900", [salt, typed("Tömlő", "1")], "HUF", half),
        null,
      );
      assert.match(
        asked("9900", [salt, typed("Tömlő", "2")], "HUF", half)!,
        /visszavették/,
      );
    });
  });

  // the same rule on what is already out: a typed line has no product to count by here either
  it("an issued invoice with the returned typed line says so, one without it does not", () => {
    const base = sale();
    const row = sale({
      lines: [
        base.lines[0]!,
        {
          ...base.lines[1]!,
          posReturnLines: [{ quantity: d("1"), gross: d("1800") }],
        },
      ],
    });
    const holds = (gross: string, names: string[]) =>
      startOf(
        row,
        [
          {
            ...live,
            grossAmount: d(gross),
            lines: names.map((description) => ({
              kind: "ITEM",
              productId: null,
              variantId: null,
              description,
              quantity: d("1"),
            })),
          },
        ],
        null,
      ).invoice!.holdsReturned;
    assert.equal(holds("1800", ["Tömlő"]), true);
    assert.equal(holds("10800", ["Só és tömlő"]), true);
    assert.equal(holds("9000", ["Só"]), false);
  });

  it("is not made when everything came back", () => {
    assert.equal(posSaleRefusal(back("2", "9000"), []), null);
    assert.match(
      posSaleRefusal(back("2", "9000", "1"), [])!,
      /minden tételét visszavették/,
    );
  });

  it("an invoice from before the return says it still holds what came back; a right one, made any time, does not", () => {
    const holds = (row: PosSaleRow, salt: string, gross: string | null) =>
      startOf(
        row,
        [
          {
            ...live,
            grossAmount: gross === null ? null : d(gross),
            lines: draft("p-1", salt).lines,
          },
        ],
        null,
      ).invoice!.holdsReturned;
    // paid: 9000 for two salts, 1800 for the hand-typed hose
    assert.equal(holds(sale(), "2", "10800"), false);
    // a dearer invoice of a sale nothing came back from is the person's own decision
    assert.equal(holds(sale(), "2", "12000"), false);
    assert.equal(holds(back("1", "4500"), "2", "10800"), true);
    assert.equal(holds(back("1", "4500"), "1", "6300"), false);
    assert.equal(holds(back("1", "4500"), "2", null), true);
    // the hose has no product: only the money shows that it came back
    const hoseBack = back("1", "4500", "1");
    assert.equal(holds(hoseBack, "1", "6300"), true);
    assert.equal(holds(hoseBack, "1", "4500"), false);
  });
});

/*
  PAID WITH POINTS (card 3b24c63d): the points are a discount line at each VAT rate. WHAT TURNS IT RED: the invoice's sum is not the
  money the customer paid for what they kept, to the forint; the points that went back with a return are still taken off; the line
  can be deleted, or be left behind without the goods; a currency other than the forint passes.
*/
describe("the invoice of a sale paid with points", () => {
  const SALE: PosSaleRow = (() => {
    const base = sale();
    return sale({
      discountPercent: null,
      totalGross: d("3000"),
      loyaltyRedeemedPoints: 1001,
      loyaltyRedeemedHuf: d("1001"),
      lines: [
        { ...base.lines[0]!, quantity: d("2"), lineGross: d("2000") },
        {
          ...base.lines[1]!,
          quantity: d("1"),
          lineGross: d("1000"),
          taxRate: d("5"),
        },
      ],
    });
  })();
  /** Salt came back for 1000 Ft: 333 points and 667 Ft. */
  const RETURNED: PosSaleRow = {
    ...SALE,
    posReturns: [{ loyaltyPoints: 333, loyaltyHuf: d("333") }],
    lines: [
      {
        ...SALE.lines[0]!,
        posReturnLines: [{ quantity: d("1"), gross: d("1000") }],
      },
      SALE.lines[1]!,
    ],
  };
  /** The sum Számlázz.hu prints for the invoice as it starts. */
  const printed = (
    row: PosSaleRow,
    shape: LoyaltyInvoiceShape = "discount",
  ) => {
    const start = startOf(row, [], null, shape);
    const amounts = [
      ...start.lines.map((line) => {
        const unit = szamlazzUnitNetFromGross({
          grossAmount: line.lineGross,
          quantity: line.quantity,
          vatRatePercent: line.vatRatePercent,
          currency: "HUF",
        });
        assert.ok(unit.ok);
        return { ...line, unitNet: unit.unitNet };
      }),
      ...start.loyaltyLines.map((line) => ({ ...line, quantity: "1" })),
    ].map((line) => {
      const result = szamlazzLineAmounts({ ...line, currency: "HUF" });
      assert.ok(result.ok);
      return result;
    });
    return Number(szamlazzDocumentTotals(amounts, "HUF").grossAmount);
  };
  const problem = (
    row: PosSaleRow,
    grossAmount: string,
    over: Partial<PosSaleDraftFacts> = {},
  ) =>
    posSaleDraftProblem(row, {
      documentType: "INVOICE",
      currency: "HUF",
      grossAmount,
      lines: [
        {
          kind: "ITEM",
          productId: "p-1",
          variantId: "v-1",
          description: "Só",
          quantity: "1",
        },
      ],
      ...over,
    });

  it("can be made, the goods at their price and the points taken off at each rate", () => {
    assert.equal(posSaleRefusal(SALE, []), null);
    const start = startOf(SALE, [], null);
    assert.deepEqual(
      start.lines.map((line) => line.lineGross),
      ["2000", "1000"],
    );
    assert.deepEqual(
      start.loyaltyLines.map((line) => [
        line.description,
        line.unit,
        line.vatRatePercent,
      ]),
      [
        ["Hűségpont kedvezmény (1001 pont, 5% ÁFA)", "db", "5"],
        ["Hűségpont kedvezmény (1001 pont, 27% ÁFA)", "db", "27"],
      ],
    );
    assert.equal(printed(SALE), 1999);
    assert.equal(start.paymentMethod, "CARD");
    assert.deepEqual(startOf(sale(), [], null).loyaltyLines, []);
  });

  it("after a return only the points that still pay for the kept goods", () => {
    assert.equal(printed(RETURNED), 2000 - 668);
    assert.match(
      startOf(RETURNED, [], null).loyaltyLines[0]!.description,
      /668 pont/,
    );
  });

  it("follows the webshop's switch: as a payment, one line without VAT", () => {
    assert.deepEqual(startOf(SALE, [], null, "payment").loyaltyLines, [
      {
        description: "Hűségpontból kifizetve (1001 pont)",
        unit: "db",
        unitNet: "-1001",
        vatRatePercent: "0",
      },
    ]);
    assert.equal(printed(SALE, "payment"), 1999);
  });

  it("comes to the money paid at every number of points, also when they paid for everything", () => {
    // half the goods at each rate: an odd number of points is two halves of a forint
    const halves = {
      ...SALE,
      lines: SALE.lines.map((line) => ({ ...line, lineGross: d("1500") })),
    };
    for (const row of [SALE, halves])
      for (let points = 1; points <= 3000; points += 7)
        assert.equal(
          printed({
            ...row,
            loyaltyRedeemedPoints: points,
            loyaltyRedeemedHuf: d(String(points)),
          }),
          3000 - points,
          String(points),
        );
    const whole = {
      ...SALE,
      loyaltyRedeemedPoints: 3000,
      loyaltyRedeemedHuf: d("3000"),
    };
    assert.equal(printed(whole), 0);
    // nothing came through the card terminal
    assert.equal(startOf(whole, [], null).paymentMethod, "CASH");
  });

  it("the points' line cannot be left off, with or without a return", () => {
    assert.equal(problem(SALE, "1999"), null);
    assert.match(
      problem(SALE, "3000")!,
      /több, mint.*1\s?999 Ft.*töröld ezt a vázlatot/,
    );
    assert.equal(problem(RETURNED, "1332"), null);
    assert.match(
      problem(RETURNED, "2000")!,
      /több, mint.*1\s?332 Ft.*töröld ezt a vázlatot/,
    );
  });

  it("goods taken off, or brought back since the draft began, leave points that pay for nothing: no smaller invoice goes out", () => {
    // the draft began before the return, its salt was rewritten to one: 1000 + 1000 - 1001
    assert.match(
      problem(RETURNED, "999")!,
      /999 Ft\) kevesebb.*1\s?332 Ft.*töröld ezt a vázlatot.*az eladás lapjáról/,
    );
    // no return, the book was deleted: 2000 - 1001
    assert.match(problem(SALE, "999")!, /999 Ft\) kevesebb.*1\s?999 Ft/);
    // the rounding of the form goes through, and not more
    assert.equal(problem(SALE, "1998"), null);
    assert.match(problem(SALE, "1997")!, /kevesebb/);
  });

  it("a draft with goods that came back says to begin again, not to rewrite the quantity", () => {
    const two = [
      {
        kind: "ITEM",
        productId: "p-1",
        variantId: "v-1",
        description: "Só",
        quantity: "2",
      },
    ];
    const typed = [{ ...two[0]!, productId: null, variantId: null }];
    for (const lines of [two, typed]) {
      const said = problem(RETURNED, "1332", { lines })!;
      assert.match(said, /„Só”.*töröld ezt a vázlatot/);
      assert.doesNotMatch(said, /írd át/i);
    }
  });

  it("a sale paid without points keeps its freedom: fewer goods make a smaller invoice", () => {
    assert.equal(
      problem(
        { ...SALE, loyaltyRedeemedPoints: null, loyaltyRedeemedHuf: null },
        "999",
      ),
      null,
    );
  });

  it("a negative sum without points is refused in a sentence that speaks of no points", () => {
    const said = problem(
      { ...SALE, loyaltyRedeemedPoints: null, loyaltyRedeemedHuf: null },
      "-500",
    )!;
    assert.match(
      said,
      /negatív \(.500\s?Ft\)\. Negatív számla nem állítható ki\.$/,
    );
    assert.doesNotMatch(said, /pont/i);
  });

  it("nor be left alone, and it is in forints", () => {
    assert.match(problem(SALE, "-1001", { lines: [] })!, /negatív/);
    assert.match(problem(SALE, "5", { currency: "EUR" })!, /forintban/);
  });

  it("an invoice from before the return says it still holds what came back; one from after does not", () => {
    const holds = (grossAmount: string) =>
      startOf(
        RETURNED,
        [
          {
            ...live,
            grossAmount: d(grossAmount),
            lines: [
              {
                kind: "ITEM",
                productId: "p-1",
                variantId: "v-1",
                description: "Só",
                quantity: d("1"),
              },
            ],
          },
        ],
        null,
      ).invoice!.holdsReturned;
    assert.equal(holds("1999"), true);
    assert.equal(holds("1332"), false);
    // a smaller one is not about goods that came back
    assert.equal(holds("999"), false);
  });
});

/** SAVING THE DRAFT: the same rule, and the source is fixed. */
describe("the draft of a till sale", () => {
  const USER = { id: "user-1" } as AuthenticatedUser;
  const dto = (over: Partial<BillingDocumentDraftDto> = {}) =>
    ({
      id: "draft-1",
      documentType: "INVOICE",
      invoiceFormat: "ELECTRONIC",
      customerId: "cust-1",
      currency: "HUF",
      language: "hu",
      sourceType: "POS_TRANSACTION",
      sourceId: "sale-1",
      expectedUpdatedAt: "2026-12-23T10:00:00.000Z",
      lines: [
        {
          productId: "p-1",
          variantId: "v-1",
          description: "Só",
          quantity: "2",
          unit: "db",
          unitNet: "3543.31",
          vatRatePercent: "27",
          discountPercent: null,
        },
      ],
      ...over,
    }) as BillingDocumentDraftDto;

  function setup(invoices: (typeof live)[] = [], row = sale()) {
    const excluded: (string | null)[] = [];
    const written: unknown[] = [];
    const repository = {
      posSale: async (id: string) => (id === "sale-1" ? row : null),
      posSaleInvoices: async (_id: string, exclude: string | null) => {
        excluded.push(exclude);
        return invoices;
      },
      // stop after the rule: what is written is another spec's subject
      customer: async () => {
        written.push("customer");
        return null;
      },
      find: async () => ({
        documentType: "INVOICE",
        sourceType: "POS_TRANSACTION",
        sourceId: "sale-1",
      }),
    } as unknown as BillingDocumentsRepository;
    return {
      service: new BillingDocumentsService(repository),
      excluded,
      written,
    };
  }

  it("a second draft beside the live invoice, an unknown sale and a missing sale id are refused", async () => {
    const second = setup([live]);
    await assert.rejects(second.service.create(dto(), USER), ConflictException);
    for (const sourceId of ["sale-9", null]) {
      const s = setup();
      await assert.rejects(
        s.service.create(dto({ sourceId }), USER),
        ConflictException,
      );
      assert.deepEqual(s.written, []);
    }
    assert.deepEqual(second.written, []);
  });

  it("saving a draft that still holds the returned typed line is refused (barracuda, #3666)", async () => {
    const base = sale();
    const after = sale({
      lines: [
        base.lines[0]!,
        {
          ...base.lines[1]!,
          posReturnLines: [{ quantity: d("1"), gross: d("1800") }],
        },
      ],
    });
    const hose = {
      productId: null,
      variantId: null,
      description: "Tömlő",
      quantity: "1",
      unit: "db",
      unitNet: "1417.32",
      vatRatePercent: "27",
      discountPercent: null,
    };
    const lines = [...dto().lines, hose] as BillingDocumentDraftDto["lines"];
    const s = setup([], after);
    await assert.rejects(
      s.service.update("draft-1", dto({ lines })),
      /„Tömlő”.*visszavették/,
    );
    assert.deepEqual(s.written, []);
    // the same draft without it, and the same one before the return, go on to the customer
    await assert.rejects(s.service.update("draft-1", dto()), /partner/);
    await assert.rejects(
      setup().service.update("draft-1", dto({ lines })),
      /partner/,
    );
  });

  it("saving leaves its own id out of the sale's invoices, and does not let the source go", async () => {
    const s = setup();
    // the rule let it through: it stopped at the customer
    await assert.rejects(s.service.update("draft-1", dto()), /partner/);
    assert.deepEqual(s.excluded, ["draft-1"]);
    for (const over of [
      { sourceType: "MANUAL", sourceId: null },
      { sourceId: "sale-2" },
    ] as const)
      await assert.rejects(
        s.service.update("draft-1", dto(over)),
        BadRequestException,
      );
    assert.deepEqual(s.written, ["customer"]);
  });
});
