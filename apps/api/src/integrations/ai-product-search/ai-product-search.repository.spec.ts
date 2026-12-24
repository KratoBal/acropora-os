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

/*
  TWO STEPS (card 9a183cf4). WHAT TURNS IT RED: the second step also asked when the first one found something (today's answers would
  change), or asked with nothing left to ask for.
*/
describe("AiProductSearchRepository: the second step", () => {
  async function asked(query: string, firstFinds: boolean) {
    const totals: string[][] = [];
    const repository = new AiProductSearchRepository();
    Object.defineProperty(repository, "database", {
      value: {
        $queryRaw: async (
          parts: TemplateStringsArray,
          ...values: unknown[]
        ) => {
          const counts = parts.join("").includes("count(*)");
          if (counts) totals.push((values[0] as { values: string[] }).values);
          const hit = firstFinds && totals.length <= 1;
          if (counts) return [{ total: hit ? 1n : 0n }];
          return hit ? [{ productId: "product-1", score: 1 }] : [];
        },
        warehouse: { findFirst: async () => null },
        product: { findMany: async () => [] },
        attributeDefinition: { findMany: async () => [] },
      },
    });
    const { totalMatched } = await repository.search(query, 5);
    return { totals, totalMatched };
  }

  it("is not asked when every word was found together", async () => {
    assert.deepEqual(await asked("Van Mag-Float?", true), {
      totals: [["Van:* & MagFloat:*"]],
      totalMatched: 1,
    });
  });

  it("asks without the asking words, in the index's own pieces, when nothing was", async () => {
    assert.deepEqual((await asked("Van Mag-Float?", false)).totals, [
      ["Van:* & MagFloat:*"],
      ["Mag-Float", "Mag:* & Float:*"],
    ]);
  });

  it("neither step is asked for a question about the shop's services alone (the first would find: barracuda, #3670)", async () => {
    for (const query of [
      "Van személyes átvétel?",
      "Mennyi a szállítási költség?",
      "Van garancia?",
      "Van 2 év garancia?",
    ])
      assert.deepEqual(await asked(query, true), {
        totals: [],
        totalMatched: 0,
      });
  });

  it("with any other word in the question the first step is today's, to the letter", async () => {
    for (const query of [
      "Van személyes átvétel a Tunze hűtőre?",
      "Mikor érkezik meg a rendelésem?",
      "6045 garancia",
      "Mag-Float garancia 2 év",
      "személyes ingyenes díj",
      "Van raktáron?",
      "Van csere?",
      "20",
    ]) {
      // written out here on purpose: the expression the search has always sent
      const today = query
        .split(/\s+/)
        .map((word) => `${word.replace(/[^\p{L}\p{N}]+/gu, "")}:*`)
        .join(" & ");
      assert.deepEqual(
        await asked(query, true),
        { totals: [[today]], totalMatched: 1 },
        query,
      );
    }
  });

  it("is not asked when only asking words were typed", async () => {
    assert.deepEqual(await asked("Van raktáron?", false), {
      totals: [["Van:* & raktáron:*"]],
      totalMatched: 0,
    });
  });
});
