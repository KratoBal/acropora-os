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

const live = { id: "inv-1", number: "E-1", cancelled: false };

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
  ) => posSaleDraftProblem(sale(), { documentType, lines });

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
    assert.deepEqual(start.invoice, { id: "inv-1", number: "E-1" });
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

  it("is not made when everything came back", () => {
    assert.equal(posSaleRefusal(back("2", "9000"), []), null);
    assert.match(
      posSaleRefusal(back("2", "9000", "1"), [])!,
      /minden tételét visszavették/,
    );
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

  function setup(invoices: (typeof live)[] = []) {
    const excluded: (string | null)[] = [];
    const written: unknown[] = [];
    const repository = {
      posSale: async (id: string) => (id === "sale-1" ? sale() : null),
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
