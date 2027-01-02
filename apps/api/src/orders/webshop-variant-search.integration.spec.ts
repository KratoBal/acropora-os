import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma, type Prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { catalogSkus } from "./webshop-variant-search.js";

/*
  THE CATALOG'S ANSWER, ON A REAL DATABASE. WHAT TURNS IT RED: a product that only mentions the word in its description is named; a word is
  enough where all of them were typed; what can never be in the shop is named; the SKU or barcode given whole is not the first.
*/
const gate = integrationDatabaseGate(process.env);
const SKU = "IT-VARIANT-SEARCH-";
const BARCODE = "IT-5990000000011";

describe("catalogSkus", { skip: gate.mode === "skip" }, () => {
  const removeLeftovers = () =>
    prisma.product.deleteMany({
      where: { variants: { some: { sku: { startsWith: SKU } } } },
    });

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    const product = (
      sku: string,
      name: string,
      more: Partial<Prisma.ProductCreateInput> = {},
      variant: Partial<Prisma.ProductVariantCreateWithoutProductInput> = {},
    ) =>
      prisma.product.create({
        data: {
          name,
          ...more,
          variants: { create: { sku: SKU + sku, ...variant } },
        },
      });
    await product("2", "Zzkrill táblás  500 g");
    await product("1", "Aakrill kocka ZZKRILL 100 g");
    await product("3", "Zzhal", { description: "zzkrill a kedvence" });
    await product("4", "Zzkrill régi", {}, { isActive: false });
    await product("5", "Zzkrill A", { isActive: false });
    await product("6", "Zzkrill B", { archivedAt: new Date() });
    await product("7", "Zzkrill C", { webshopExcluded: true });
    await product(
      "11",
      "Aaa zz",
      {},
      { barcodes: { create: { code: BARCODE } } },
    );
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

  it("the SKU typed whole stands first, whatever the names say; a scanned barcode finds its product", async () => {
    assert.deepEqual(await catalogSkus(` ${SKU.toLowerCase()}1 `), [
      SKU + "1",
      SKU + "11",
    ]);
    assert.deepEqual(await catalogSkus(BARCODE), [SKU + "11"]);
  });
});
