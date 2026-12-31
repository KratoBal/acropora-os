import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { main as fromUnas } from "./store-category-from-unas.cli.js";
import { main as load } from "./store-category-load.cli.js";

/*
  THE STORE TREE FROM THE UNAS TREE, THROUGH THE REAL LOADER (slice 4, card adf9ee85). What turns this red: the generated file not
  loadable by the loader (a child before its parent, a product by an unknown SKU); the store slugs not today's shop handles; the
  product not getting its store categories with the primary; the UNAS mapping not written; a second run touching a category renamed
  in the OS, or listing an already assigned product again; a new UNAS category after the first run not taken. The other rows in the
  database are not ours, so every check filters by this spec's prefix.
*/
const gate = integrationDatabaseGate(process.env);
const PREFIX = "SC-FROM-UNAS-";

describe(
  "The store tree from the UNAS tree, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = String(Date.now() % 1_000_000);
    const files = new Map<string, string>();
    const write = async (path: string, content: string) => {
      files.set(path, content);
    };
    const read = async (path: string) => files.get(path) ?? "";
    const quiet = { stdout: () => undefined, stderr: () => undefined };
    const lines: string[] = [];
    const loud = {
      stdout: (v: string) => lines.push(v),
      stderr: (v: string) => lines.push(v),
    };
    // our rows' slugs carry the suffix, because the handle comes from the name
    const name = (s: string) => `${PREFIX}${s} ${suffix}`;
    const ourSlug = (slug: string) =>
      slug.includes(`sc-from-unas-`) && slug.endsWith(suffix);
    let productId = "";
    const ids: Record<string, string> = {};
    /*
    THE GENERATOR READS THE WHOLE TREE, and the database is shared: other specs' and the seed's categories would go into the file, and
    the loader would write store categories for them that this spec never cleans. So the generator gets the real Prisma reads, narrowed
    to this spec's rows after the read: the query shapes are the real ones, the foreign rows are left alone.
  */
    const ourCategory = (c: { name: string }) => c.name.startsWith(PREFIX);
    const scoped = {
      category: {
        findMany: async (a: never) =>
          (await prisma.category.findMany(a)).filter(ourCategory),
      },
      productCategory: {
        findMany: async (a: never) =>
          (await prisma.productCategory.findMany(a)).filter(
            (l) => l.productId === productId,
          ),
      },
      productVariant: {
        findMany: async (a: never) =>
          (await prisma.productVariant.findMany(a)).filter(
            (v) => v.productId === productId,
          ),
      },
      unasCategoryMapping: {
        findMany: async (a: never) =>
          (await prisma.unasCategoryMapping.findMany(a)).filter((m) =>
            Object.values(ids).includes(m.unasCategoryId),
          ),
      },
      storeCategory: {
        findMany: async (a: never) => prisma.storeCategory.findMany(a),
      },
      storeCategoryProduct: {
        findMany: async (a: never) =>
          (await prisma.storeCategoryProduct.findMany(a)).filter(
            (r) => r.productId === productId,
          ),
      },
    } as never;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      const mk = async (key: string, n: string, parent: string | null) => {
        const row = await prisma.category.create({
          data: {
            name: name(n),
            slug: `sc-from-unas-${key}-${suffix}`,
            parentId: parent ? ids[parent] : null,
          },
          select: { id: true },
        });
        ids[key] = row.id;
      };
      await mk("root", "Gyoker", null);
      await mk("led", "LED", "root");
      const product = await prisma.product.create({
        data: { name: `${PREFIX}Termék ${suffix}` },
        select: { id: true },
      });
      productId = product.id;
      await prisma.productVariant.create({
        data: { productId, sku: `${PREFIX}${suffix}` },
      });
      await prisma.productCategory.create({
        data: { productId, categoryId: ids.led!, isPrimary: true },
      });
    });
    after(removeLeftovers);

    async function removeLeftovers() {
      const store = await prisma.storeCategory.findMany({
        where: { name: { startsWith: PREFIX } },
        select: { id: true },
      });
      const storeIds = store.map((s) => s.id);
      await prisma.unasCategoryMapping.deleteMany({
        where: { unasCategory: { name: { startsWith: PREFIX } } },
      });
      await prisma.storeCategoryProduct.deleteMany({
        where: { storeCategoryId: { in: storeIds } },
      });
      await prisma.urlRedirect.deleteMany({
        where: { entityId: { in: storeIds } },
      });
      await prisma.slugHistory.deleteMany({
        where: { entityType: "STORE_CATEGORY", entityId: { in: storeIds } },
      });
      await prisma.storeCategory.updateMany({
        where: { id: { in: storeIds } },
        data: { parentId: null },
      });
      await prisma.storeCategory.deleteMany({
        where: { id: { in: storeIds } },
      });
      await prisma.productCategory.deleteMany({
        where: { category: { name: { startsWith: PREFIX } } },
      });
      await prisma.category.updateMany({
        where: { name: { startsWith: PREFIX } },
        data: { parentId: null },
      });
      await prisma.category.deleteMany({
        where: { name: { startsWith: PREFIX } },
      });
      await prisma.productVariant.deleteMany({
        where: { sku: { startsWith: PREFIX } },
      });
      await prisma.product.deleteMany({
        where: { name: { startsWith: PREFIX } },
      });
      nincsMaradek([
        {
          nev: "StoreCategory (from-unas test)",
          darab: await prisma.storeCategory.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
      ]);
    }

    it("the first run loads through the real loader; a second run leaves an OS edit alone and takes only a new UNAS category", async () => {
      const generated = await fromUnas(["/elso.json"], quiet, scoped, write);
      const plan = await load(["/elso.json"], quiet, prisma, read);
      const applied = await load(
        ["/elso.json", "--apply"],
        quiet,
        prisma,
        read,
      );
      const store = await prisma.storeCategory.findMany({
        where: { name: { startsWith: PREFIX } },
        select: {
          id: true,
          slug: true,
          name: true,
          parent: { select: { slug: true } },
        },
        orderBy: { slug: "asc" },
      });
      const led = store.find((s) => s.name === name("LED"))!;
      const assigned = await prisma.storeCategoryProduct.findMany({
        where: { productId },
        select: { storeCategory: { select: { slug: true } }, isPrimary: true },
      });
      const mappings = await prisma.unasCategoryMapping.count({
        where: { unasCategoryId: { in: [ids.root!, ids.led!] } },
      });

      // an edit in the OS, then a new UNAS category, then the second run
      await prisma.storeCategory.update({
        where: { id: led.id },
        data: { name: `${PREFIX}LED átnevezve ${suffix}` },
      });
      const uj = await prisma.category.create({
        data: {
          name: name("Uj"),
          slug: `sc-from-unas-uj-${suffix}`,
          parentId: ids.led!,
        },
        select: { id: true },
      });
      ids.uj = uj.id;
      const second = await fromUnas(["/masodik.json"], loud, scoped, write);
      const secondFile = JSON.parse(files.get("/masodik.json") ?? "{}") as {
        categories: { slug: string; name: string; parent: string | null }[];
        products: { sku: string }[];
      };
      const ours = secondFile.categories.filter((c) => ourSlug(c.slug));
      await load(["/masodik.json", "--apply"], quiet, prisma, read);
      const ledAfter = await prisma.storeCategory.findUnique({
        where: { id: led.id },
        select: { name: true },
      });
      const ujStore = await prisma.unasCategoryMapping.findUnique({
        where: { unasCategoryId: uj.id },
        select: {
          storeCategory: {
            select: { slug: true, parent: { select: { slug: true } } },
          },
        },
      });

      assert.deepEqual(
        {
          codes: [generated, plan, applied, second],
          store: store.map((s) => [s.slug, s.parent?.slug ?? null]),
          assigned: assigned.map((a) => [a.storeCategory.slug, a.isPrimary]),
          mappings,
          secondOurs: ours.map((c) => [c.slug, c.parent]),
          secondProducts: secondFile.products.filter((p) =>
            p.sku.startsWith(PREFIX),
          ).length,
          ledAfter: ledAfter?.name,
          ujStore: [
            ujStore?.storeCategory?.slug,
            ujStore?.storeCategory?.parent?.slug,
          ],
        },
        {
          codes: [0, 0, 0, 0],
          store: [
            [`sc-from-unas-gyoker-${suffix}`, null],
            [`sc-from-unas-led-${suffix}`, `sc-from-unas-gyoker-${suffix}`],
          ],
          assigned: [[`sc-from-unas-led-${suffix}`, true]],
          mappings: 2,
          secondOurs: [
            [`sc-from-unas-uj-${suffix}`, `sc-from-unas-led-${suffix}`],
          ],
          secondProducts: 0,
          ledAfter: `${PREFIX}LED átnevezve ${suffix}`,
          ujStore: [`sc-from-unas-uj-${suffix}`, `sc-from-unas-led-${suffix}`],
        },
      );
    });
  },
);
