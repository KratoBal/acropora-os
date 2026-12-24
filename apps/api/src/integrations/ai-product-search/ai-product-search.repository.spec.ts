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
      category: { findMany: async () => [] },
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
  THE ORDER OF THE STEPS (cards 9a183cf4, 6455ae85). WHAT TURNS IT RED: the words that ask are required while the question without
  them was not tried; a later step asked when an earlier one found something; a bare name's first step changed.
*/
describe("AiProductSearchRepository: the order of the steps", () => {
  /** What was asked for, in order; the `finds`th search finds one product. */
  async function asked(query: string, finds: number) {
    const totals: string[][] = [];
    let rowSearches = 0;
    const repository = new AiProductSearchRepository();
    Object.defineProperty(repository, "database", {
      value: {
        $queryRaw: async (
          parts: TemplateStringsArray,
          ...values: unknown[]
        ) => {
          if (parts.join("").includes("count(*)")) {
            totals.push((values[0] as { values: string[] }).values);
            return [{ total: totals.length === finds ? 1n : 0n }];
          }
          rowSearches += 1;
          return rowSearches === finds
            ? [{ productId: `product-${finds}`, score: 1 }]
            : [];
        },
        warehouse: { findFirst: async () => null },
        product: { findMany: async () => [] },
        attributeDefinition: { findMany: async () => [] },
        category: { findMany: async () => [] },
      },
    });
    const { totalMatched } = await repository.search(query, 5);
    return { totals, totalMatched };
  }
  const NEVER = 0;
  const everyWordOf = (query: string) => [
    // written out here on purpose: the expression the search has always sent
    query
      .split(/\s+/)
      .map((word) => `${word.replace(/[^\p{L}\p{N}]+/gu, "")}:*`)
      .join(" & "),
  ];

  it("a question is asked without the words that ask first, and its find is the answer", async () => {
    assert.deepEqual(await asked("Van Mag-Float?", 1), {
      totals: [["Mag-Float", "Mag:* & Float:*"]],
      totalMatched: 1,
    });
  });

  it("when that finds nothing, every word is required, and nothing is asked twice", async () => {
    const totals = [["Mag-Float", "Mag:* & Float:*"], ["Van:* & MagFloat:*"]];
    assert.deepEqual(await asked("Van Mag-Float?", 2), {
      totals,
      totalMatched: 1,
    });
    assert.deepEqual(await asked("Van Mag-Float?", NEVER), {
      totals,
      totalMatched: 0,
    });
  });

  it("a name without a word that asks is asked for as always, to the letter, and in pieces when that finds nothing", async () => {
    for (const query of ["Mag-Float", "Tunze Aquawind", "20", "6045 garancia"])
      assert.deepEqual(
        await asked(query, 1),
        { totals: [everyWordOf(query)], totalMatched: 1 },
        query,
      );
    assert.deepEqual(await asked("Mag-Float", 2), {
      totals: [["MagFloat:*"], ["Mag-Float", "Mag:* & Float:*"]],
      totalMatched: 1,
    });
  });

  it("no step is asked for a question about the shop's services alone, or with only words that ask (every word would find: barracuda, #3670)", async () => {
    for (const query of [
      "Van személyes átvétel?",
      "Mennyi a szállítási költség?",
      "Van garancia?",
      "Van 2 év garancia?",
      "Mennyi az ára?",
      "És hogyan adagoljam?",
      "Van raktáron?",
    ])
      assert.deepEqual(await asked(query, 1), { totals: [], totalMatched: 0 });
  });

  it("a question that names no product requires every word, and nothing else is asked", async () => {
    for (const query of ["Mikor érkezik meg a rendelésem?", "Van csere?"])
      assert.deepEqual(
        (await asked(query, NEVER)).totals.at(-1),
        everyWordOf(query),
        query,
      );
  });
});

/*
  WHAT TURNS IT RED: a one-off piece from below the WYSIWYG branch told as one that can still be ordered, or an ordinary product told as a one-off.
*/
it("AiProductSearchRepository: a one-off piece is known by its category's branch, as the shop knows it", async () => {
  const repository = new AiProductSearchRepository();
  const inCategory = (id: string, category: string) => ({
    id,
    categories: [{ category: { id: category, name: category } }],
  });
  Object.defineProperty(repository, "database", {
    value: {
      $queryRaw: async (parts: TemplateStringsArray) =>
        parts.join("").includes("count(*)")
          ? [{ total: 2n }]
          : [
              { productId: "salt", score: 2 },
              { productId: "coral", score: 1 },
            ],
      warehouse: { findFirst: async () => null },
      product: {
        findMany: async () => [
          inCategory("coral", "acropora"),
          inCategory("salt", "salts"),
        ],
      },
      attributeDefinition: { findMany: async () => [] },
      category: {
        findMany: async () => [
          { id: "pieces", name: "WYSIWYG", parentId: null },
          { id: "acropora", name: "Acropora", parentId: "pieces" },
          { id: "salts", name: "Sók", parentId: null },
        ],
      },
    },
  });
  const { rows } = await repository.search("Trace", 5);
  assert.deepEqual(
    rows.map(({ id, uniquePiece }) => [id, uniquePiece]),
    [
      ["salt", false],
      ["coral", true],
    ],
  );
});
