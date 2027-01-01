import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  PurchaseProductSearchRepository,
  type PurchaseProductSearchDatabase,
} from "./purchase-product-search.repository.js";

/**
 * THE SCAN'S ANSWER (card 9ce4affc). What must fail: a code that a barcode only CONTAINS marked as that product's barcode (the
 * receiving page adds a marked product without asking), or an exact barcode left unmarked.
 */
const variant = (id: string, codes: string[]) => ({
  id,
  sku: id.toUpperCase(),
  name: null,
  unit: "db",
  product: { name: `Termék ${id}`, origin: "LOCAL" as const },
  extension: null,
  barcodes: codes.map((code) => ({ code })),
});

const database = (
  variants: ReturnType<typeof variant>[],
): PurchaseProductSearchDatabase =>
  ({
    warehouse: {
      findFirst: async () => ({ id: "w1", name: "Fő raktár" }),
      create: async () => ({ id: "w1", name: "Fő raktár" }),
    },
    productVariant: { findMany: async () => variants },
    stockItem: {
      findMany: async () => [{ variantId: "a", onHand: new Prisma.Decimal(3) }],
    },
  }) as unknown as PurchaseProductSearchDatabase;

describe("the purchasing search and a scanned barcode", () => {
  it("marks the product whose barcode the searched text is, and only that one", async () => {
    const repository = new PurchaseProductSearchRepository(
      database([
        variant("a", ["111", "4006381333931"]),
        variant("b", ["94006381333931"]),
        variant("c", []),
      ]),
    );
    const found = await repository.search("  4006381333931 ");
    assert.deepEqual(
      found.map((row) => [row.sku, row.exactBarcode === true]),
      [
        ["A", true],
        ["B", false],
        ["C", false],
      ],
    );
  });
});
