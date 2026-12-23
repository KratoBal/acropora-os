import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AiProductSearchRepository } from "./ai-product-search.repository.js";

/*
  THE STOCK THE HIT READS (T7a, card ec5ba51e): the main warehouse's own row, the one the till and the shop read. WHAT
  TURNS IT RED: another warehouse, a location or a lot counted in; a search that creates a warehouse.
*/
async function variantSelect(warehouse: { id: string; name: string } | null) {
  const selects: Array<{
    variants: {
      select: {
        stockItems: { where: unknown };
        inventoryCountLines: { where: unknown };
      };
    };
  }> = [];
  let ranked = false;
  const repository = new AiProductSearchRepository();
  Object.defineProperty(repository, "database", {
    value: {
      $queryRaw: async () => {
        if (ranked) return [{ total: 1n }];
        ranked = true;
        return [{ productId: "product-1", score: 1 }];
      },
      // no `create` here: a write would throw
      warehouse: { findFirst: async () => warehouse },
      product: {
        findMany: async (args: { select: (typeof selects)[number] }) => {
          selects.push(args.select);
          return [];
        },
      },
      attributeDefinition: { findMany: async () => [] },
    },
  });
  await repository.search("só", 5);
  assert.equal(selects.length, 1);
  return selects[0]!.variants.select;
}

describe("AiProductSearchRepository: the own stock it reads", () => {
  it("the main warehouse's row, with no location and no lot", async () => {
    const select = await variantSelect({ id: "wh-1", name: "Fő raktár" });
    assert.deepEqual(select.stockItems.where, {
      warehouseId: "wh-1",
      locationId: null,
      lotId: null,
    });
    // a count still open, or a line nobody has filled in, does not make a zero known
    assert.deepEqual(select.inventoryCountLines.where, {
      countedQty: { not: null },
      inventoryCount: { status: "CORRECTED" },
    });
  });

  it("with no warehouse yet: matches no row, and creates nothing", async () => {
    assert.deepEqual((await variantSelect(null)).stockItems.where, {
      warehouseId: "",
      locationId: null,
      lotId: null,
    });
  });
});
