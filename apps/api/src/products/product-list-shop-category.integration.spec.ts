import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { ProductRepository } from "./product.repository.js";

/**
 * THE LIST FILTER OF SELLABLE PRODUCTS WITHOUT A SHOP CATEGORY, on a real Postgres (card b926aeaa). The rule itself is
 * measured in `sellable-without-shop-category.spec.ts`; here the query has to hand it the right rows. WHAT TURNS THIS RED:
 * a select the database refuses, a category relation that is not read (every product would be listed), the filter replaced
 * by another `id` condition, or a product under an inactive parent left out.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = `SHOPCAT-${Date.now() % 1_000_000}`;
const ids: Record<string, string> = {};
const repository = new ProductRepository();

describe(
  "the product list's filter of sellable products without a shop category",
  { skip: gate.mode === "skip" },
  () => {
    const cleanup = async () => {
      await prisma.product.deleteMany({
        where: { name: { startsWith: "SHOPCAT-" } },
      });
      // the child first: a parent cannot go while it has one
      for (const suffix of ["child", "visible", "parent-off"])
        await prisma.storeCategory.deleteMany({
          where: {
            slug: { startsWith: "shopcat-", endsWith: `-${suffix}` },
          },
        });
      await prisma.category.deleteMany({
        where: { slug: { startsWith: "shopcat-" } },
      });
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await cleanup();
      const slug = (suffix: string) => `${PREFIX.toLowerCase()}-${suffix}`;
      const visible = await prisma.storeCategory.create({
        data: { name: "Látható", slug: slug("visible") },
      });
      const off = await prisma.storeCategory.create({
        data: { name: "Kikapcsolt", slug: slug("parent-off"), isActive: false },
      });
      const child = await prisma.storeCategory.create({
        data: { name: "Gyerek", slug: slug("child"), parentId: off.id },
      });
      const unas = await prisma.category.create({
        data: { name: "UNAS", slug: slug("unas") },
      });
      const product = async (
        key: string,
        data: {
          webshopSellable?: boolean;
          storeCategoryId?: string;
          categoryId?: string;
        } = {},
      ) => {
        const row = await prisma.product.create({
          data: {
            name: `${PREFIX} ${key}`,
            isActive: true,
            catalogAuthority: "ACROPORA",
            webshopSellable: data.webshopSellable ?? true,
            variants: { create: { sku: `${PREFIX}-${key}` } },
            ...(data.storeCategoryId
              ? {
                  storeCategories: {
                    create: {
                      storeCategoryId: data.storeCategoryId,
                      isPrimary: true,
                    },
                  },
                }
              : {}),
            ...(data.categoryId
              ? { categories: { create: { categoryId: data.categoryId } } }
              : {}),
          },
          select: { id: true },
        });
        ids[key] = row.id;
      };
      await product("bare");
      await product("underOff", { storeCategoryId: child.id });
      await product("visible", { storeCategoryId: visible.id });
      await product("unasOnly", { categoryId: unas.id });
      await product("notSellable", { webshopSellable: false });
    });

    after(async () => {
      if (gate.mode === "run") await cleanup();
    });

    const listed = async (extra: Record<string, unknown>) =>
      (
        await repository.list({
          page: 1,
          pageSize: 100,
          search: PREFIX,
          ...extra,
        } as never)
      ).items
        .map((item) => item.id)
        .sort();

    it("lists only the sellable products that would go out with no category", async () => {
      assert.equal((await listed({})).length, 5);
      assert.deepEqual(
        await listed({ noShopCategory: true }),
        [ids.bare, ids.underOff].sort(),
      );
    });

    it("stays on beside the UNAS-difference filter, which narrows by id too", async () => {
      assert.deepEqual(
        await listed({ noShopCategory: true, shipping: "unasDiff" }),
        [],
      );
    });
  },
);
