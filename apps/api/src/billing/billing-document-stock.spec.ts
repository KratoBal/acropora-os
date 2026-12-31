import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  planInvoiceStock,
  type StockComponentVariant,
  type StockProduct,
} from "./billing-document-stock.js";

const D = (value: string) => new Prisma.Decimal(value);

const product = (overrides: Partial<StockProduct> = {}): StockProduct => ({
  id: "p-unas",
  type: "PHYSICAL",
  catalogAuthority: "UNAS",
  variants: [{ id: "v-unas", sku: "UNAS-1", unit: "db" }],
  isPackageProduct: false,
  packageComponents: null,
  ...overrides,
});

const PRODUCTS = new Map<string, StockProduct>([
  ["p-unas", product()],
  [
    "p-local",
    product({
      id: "p-local",
      catalogAuthority: "ACROPORA",
      variants: [{ id: "v-local", sku: "ACR-1", unit: "db" }],
    }),
  ],
  ["p-service", product({ id: "p-service", type: "SERVICE" })],
  // fizikai, de készlet nélküli (ozmózisvíz): a számlán nem mozgat készletet
  [
    "p-untracked",
    product({
      id: "p-untracked",
      catalogAuthority: "ACROPORA",
      stockTracked: false,
      variants: [{ id: "v-untracked", sku: "ACR-L-000200", unit: "l" }],
    }),
  ],
  [
    "p-multi",
    product({
      id: "p-multi",
      variants: [
        { id: "v-a", sku: "M-A", unit: "db" },
        { id: "v-b", sku: "M-B", unit: "db" },
      ],
    }),
  ],
  ["p-none", product({ id: "p-none", variants: [] })],
  [
    "p-package",
    product({
      id: "p-package",
      variants: [{ id: "v-package", sku: "PKG", unit: "db" }],
      isPackageProduct: true,
      packageComponents: [
        { sku: "C-1", qty: 2 },
        { sku: "C-2", qty: 1 },
      ],
    }),
  ],
]);

const COMPONENTS = new Map<string, StockComponentVariant>([
  [
    "C-1",
    {
      id: "v-c1",
      sku: "C-1",
      unit: "db",
      catalogAuthority: "UNAS",
      isPackageProduct: false,
    },
  ],
  [
    "C-2",
    {
      id: "v-c2",
      sku: "C-2",
      unit: "db",
      catalogAuthority: "UNAS",
      isPackageProduct: false,
    },
  ],
]);

const line = (
  id: string,
  productId: string | null,
  quantity = "1",
  kind = "ITEM",
  variantId: string | null = null,
) => ({
  id,
  kind,
  productId,
  variantId,
  quantity: D(quantity),
});

const plan = (
  lines: ReturnType<typeof line>[],
  overrides: { documentType?: string; sourceType?: string | null } = {},
  componentsBySku = COMPONENTS,
) =>
  planInvoiceStock({
    documentType: overrides.documentType ?? "INVOICE",
    sourceType:
      overrides.sourceType === undefined ? "MANUAL" : overrides.sourceType,
    lines,
    products: PRODUCTS,
    componentsBySku,
  });

const moves = (result: ReturnType<typeof plan>) =>
  result.movement.map((m) => [m.sku, m.quantityDelta.toString(), m.syncToUnas]);

describe("planInvoiceStock", () => {
  it("books a single-variant product out, UNAS-mastered to UNAS and local only locally", () => {
    const result = plan([
      line("a", "p-unas", "2"),
      line("b", "p-local", "1.5"),
    ]);
    assert.deepEqual(moves(result), [
      ["UNAS-1", "-2", true],
      ["ACR-1", "-1.5", false],
    ]);
    assert.deepEqual([...result.outcomes.values()], ["MOVED", "MOVED"]);
  });

  // card 243c26b7: the invoice line's unit ("10 ml") is text; the stock moves by the line's count of the variant
  it("moves the line's count, whatever unit the variant is sold in", () => {
    const products = new Map(PRODUCTS);
    const single = products.get("p-unas")!;
    products.set("p-unas", {
      ...single,
      variants: single.variants.map((v) => ({ ...v, unit: "10 ml" })),
    });
    const result = planInvoiceStock({
      documentType: "INVOICE",
      sourceType: "WEBSHOP_ORDER",
      lines: [line("a", "p-unas", "3")],
      products,
      componentsBySku: COMPONENTS,
    });
    assert.deepEqual(
      result.movement.map((m) => [m.unit, m.quantityDelta.toString()]),
      [["10 ml", "-3"]],
    );
  });

  it("merges two lines of the same variant into one movement line", () => {
    assert.deepEqual(
      moves(plan([line("a", "p-unas", "2"), line("b", "p-unas", "3")])),
      [["UNAS-1", "-5", true]],
    );
  });

  it("gives every line not moved its own reason", () => {
    const result = plan([
      line("custom", null),
      line("discount", "p-unas", "1", "DISCOUNT"),
      line("service", "p-service"),
      line("untracked", "p-untracked"),
      line("multi", "p-multi"),
      line("none", "p-none"),
    ]);
    assert.deepEqual(Object.fromEntries(result.outcomes), {
      custom: "NOT_STOCKED",
      discount: "NOT_STOCKED",
      service: "NOT_STOCKED",
      untracked: "NOT_STOCKED",
      multi: "VARIANT_NOT_CHOSEN",
      none: "NO_VARIANT",
    });
    assert.deepEqual(result.movement, []);
  });

  /*
    A SZÁMLASOR VÁLTOZATA (kártya 705768fc, Balázs 2026-09-30-i kérése). MI
    PIROSÍT: ha a több változatú termék sora a megnevezett változat helyett
    másikat vagy semmit nem mozgatna; ha egy idegen (más terméké) vagy inaktív
    változat is mozogna; ha a megnevezés nélküli több változatú sor találgatna.
  */
  it("moves the variant the line names, and only an active one of its own product", () => {
    const result = plan([
      line("chosen", "p-multi", "2", "ITEM", "v-b"),
      line("again", "p-multi", "1", "ITEM", "v-b"),
      line("other", "p-multi", "1", "ITEM", "v-a"),
      line("foreign", "p-multi", "1", "ITEM", "v-unas"),
      line("inactive", "p-multi", "1", "ITEM", "v-gone"),
      line("unnamed", "p-multi"),
      // egyváltozatúnál a megnevezett is mozog, egy idegen nem
      line("single", "p-unas", "1", "ITEM", "v-unas"),
      line("single-foreign", "p-unas", "1", "ITEM", "v-a"),
    ]);
    assert.deepEqual(moves(result), [
      ["M-B", "-3", true],
      ["M-A", "-1", true],
      ["UNAS-1", "-1", true],
    ]);
    assert.deepEqual(Object.fromEntries(result.outcomes), {
      chosen: "MOVED",
      again: "MOVED",
      other: "MOVED",
      foreign: "VARIANT_NOT_CHOSEN",
      inactive: "VARIANT_NOT_CHOSEN",
      unnamed: "VARIANT_NOT_CHOSEN",
      single: "MOVED",
      "single-foreign": "VARIANT_NOT_CHOSEN",
    });
  });

  it("moves nothing on a source that already moved the stock", () => {
    for (const sourceType of ["SALES_ORDER", "POS_TRANSACTION"]) {
      const result = plan([line("a", "p-unas")], { sourceType });
      assert.deepEqual(result.movement, [], sourceType);
      assert.equal(result.outcomes.get("a"), "MOVED_BY_SOURCE");
    }
    for (const sourceType of ["SERVICE_JOB", "PROJECT", "MANUAL", null]) {
      const result = plan([line("a", "p-unas")], { sourceType });
      assert.equal(result.outcomes.get("a"), "MOVED", String(sourceType));
    }
  });

  it("moves stock on a final invoice too, by the invoice's source rule (acrobot 28782)", () => {
    assert.equal(
      plan([line("a", "p-unas")], {
        documentType: "FINAL_INVOICE",
      }).outcomes.get("a"),
      "MOVED",
    );
    assert.equal(
      plan([line("a", "p-unas")], {
        documentType: "FINAL_INVOICE",
        sourceType: "SALES_ORDER",
      }).outcomes.get("a"),
      "MOVED_BY_SOURCE",
    );
  });

  it("moves stock only on an invoice, not on a proforma, an advance or a delivery note", () => {
    for (const documentType of [
      "PROFORMA",
      "ADVANCE_INVOICE",
      "DELIVERY_NOTE",
    ]) {
      const result = plan([line("a", "p-unas")], { documentType });
      assert.deepEqual(result.movement, [], documentType);
      assert.equal(result.outcomes.get("a"), "NOT_A_STOCK_DOCUMENT");
    }
  });

  it("books a package out through its components, and not at all when one is missing", () => {
    assert.deepEqual(moves(plan([line("a", "p-package", "3")])), [
      ["C-1", "-6", true],
      ["C-2", "-3", true],
    ]);
    const partial = plan(
      [line("a", "p-package", "3")],
      {},
      new Map([["C-1", COMPONENTS.get("C-1")!]]),
    );
    assert.deepEqual(partial.movement, []);
    assert.equal(partial.outcomes.get("a"), "PACKAGE_UNRESOLVED");
  });

  // Kártya 1010c2ee: az átvétel után minden összetevő Acropora-gazdájú. MI PIROSÍT: ha akkor a csomag nem mozgatná a
  // készletet; ha az ilyen összetevőről szám menne a régi boltba; ha a "nincs mit mozgatni" "fel nem oldott"-nak látszana.
  it("moves Acropora-mastered components too, and syncs only the UNAS-mastered ones", () => {
    const mixed = new Map(COMPONENTS);
    mixed.set("C-2", {
      ...COMPONENTS.get("C-2")!,
      catalogAuthority: "ACROPORA",
    });
    assert.deepEqual(moves(plan([line("a", "p-package", "3")], {}, mixed)), [
      ["C-1", "-6", true],
      ["C-2", "-3", false],
    ]);

    const stockless = new Map(
      [...COMPONENTS].map(([sku, row]) => [
        sku,
        { ...row, stockTracked: false },
      ]),
    );
    const nothing = plan([line("a", "p-package", "3")], {}, stockless);
    assert.deepEqual(nothing.movement, []);
    assert.equal(nothing.outcomes.get("a"), "NOT_STOCKED");
    // named apart from a line that could not be booked: the webshop says nothing and releases its reservation
    assert.deepEqual([...nothing.nothingToMove], ["a"]);
    assert.deepEqual(
      [...plan([line("a", "p-package", "3")], {}, mixed).nothingToMove],
      [],
    );
    assert.deepEqual(
      [...plan([line("a", "p-package", "3")], {}, new Map()).nothingToMove],
      [],
    );
  });
});
