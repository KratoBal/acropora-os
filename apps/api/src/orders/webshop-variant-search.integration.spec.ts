import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { catalogSkus } from "./webshop-variant-search.js";

/*
  THE CATALOG'S ANSWER, ON A REAL DATABASE. WHAT TURNS IT RED: a product that only mentions the word in its description is named; a word is
  enough where all of them were typed; an inactive variant is offered.
*/
const gate = integrationDatabaseGate(process.env);
const SKU = "IT-VARIANT-SEARCH-";

describe("catalogSkus", { skip: gate.mode === "skip" }, () => {
  const removeLeftovers = () =>
    prisma.product.deleteMany({
      where: { variants: { some: { sku: { startsWith: SKU } } } },
    });

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    for (const [sku, name, more] of [
      ["2", "Zzkrill táblás  500 g", {}],
      ["1", "Aakrill kocka ZZKRILL 100 g", {}],
      ["3", "Zzhal", { description: "zzkrill a kedvence" }],
      ["4", "Zzkrill régi", { isActive: false }],
    ] as const) {
      const { isActive = true, ...product } = more as {
        isActive?: boolean;
        description?: string;
      };
      await prisma.product.create({
        data: {
          name,
          ...product,
          variants: { create: { sku: SKU + sku, isActive } },
        },
      });
    }
  });

  after(async () => {
    if (gate.mode !== "run") return;
    await removeLeftovers();
    nincsMaradek([
      {
        nev: "ProductVariant by test sku",
        darab: await prisma.productVariant.count({
          where: { sku: { startsWith: SKU } },
        }),
      },
    ]);
  });

  it("the products named so, by name, whatever the case; not the one that only mentions it, nor the inactive", async () => {
    assert.deepEqual(await catalogSkus("zzkrill"), [SKU + "1", SKU + "2"]);
  });

  it("every typed word counts, in the name or the SKU", async () => {
    assert.deepEqual(await catalogSkus("500 zzkrill"), [SKU + "2"]);
    assert.deepEqual(await catalogSkus("zzkrill it-variant-search-1"), [
      SKU + "1",
    ]);
    assert.deepEqual(await catalogSkus("zzkrill nincsilyen"), []);
    assert.deepEqual(await catalogSkus("  "), []);
  });
});
