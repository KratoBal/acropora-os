import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import {
  billingPosSaleOf,
  posSaleDraftProblem,
  posSaleRefusal,
  type PosSaleDraftFacts,
  type PosSaleInvoiceFact,
  type PosSaleRow,
} from "./billing-pos-sale.js";
import type { BillingDocumentsRepository } from "./billing-documents.repository.js";
import { BillingDocumentsService } from "./billing-documents.service.js";
import type { BillingDocumentDraftDto } from "./dto/billing-document-draft.dto.js";

const d = (value: string) => new Prisma.Decimal(value);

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
    loyaltyRedeemedHuf: null,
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
 * IT RED: a sale that is missing, is not a till sale, is not completed, has a live invoice or was partly paid with points is let
 * through; a cancelled invoice still blocks.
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
    assert.match(
      posSaleRefusal(sale({ loyaltyRedeemedHuf: d("500") }), [])!,
      /hűségponttal/,
    );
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
    const start = billingPosSaleOf(sale(), [], { id: "draft-1" });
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
    const start = billingPosSaleOf(sale(), [live], { id: "draft-1" });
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
      billingPosSaleOf(back("1", "4500"), [], null).lines.map((line) => [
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
      billingPosSaleOf(back("2", "9000"), [], null).lines.map(
        (line) => line.sku,
      ),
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
      billingPosSaleOf(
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
      billingPosSaleOf(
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
