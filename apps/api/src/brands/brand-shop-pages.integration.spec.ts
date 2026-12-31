import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import {
  BRAND_PAGE_REFERENCE,
  carryBrandPage,
  carryBrandPages,
  type BrandPagesDatabase,
} from "../integrations/medusa/medusa-brand-pages.js";
import { BrandShopPages } from "./brand-shop-pages.js";
import { BrandsRepository } from "./brands.repository.js";

/*
  A SAVED BRAND'S PAGE, ON THE DATABASE (card 5f75af52): the brand is saved by the editor's own repository, and the run reads and marks the real rows. What turns
  this red: a brand without a product for the shop, or an archived one, sent; a saved one not sent, or sent twice; the answer to the save already saying "carried";
  the event without the address, so that a text edit would send the products again.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "a saved brand's page in the shop",
  { skip: gate.mode === "skip" },
  () => {
    const started = new Date();
    const TAG = `Lapkivitel ${Date.now() % 1_000_000}`;
    const actorId = `brand-page-${Date.now()}`;
    const repository = new BrandsRepository();
    const pages = new BrandShopPages({
      environment: { MEDUSA_PROJECTION_SCHEDULE_ENABLED: "true" },
      carry: async () => assert.fail("no save goes through it here"),
      redirects: async () => assert.fail("nor a redirect"),
    });
    const ids: Record<string, string> = {};
    const sent: { id: string; intro: string | null }[] = [];
    let answers = true;
    /** The table may hold other brands: they go too, and only ours are looked at. */
    const run = async () => {
      sent.length = 0;
      await carryBrandPages(
        prisma as unknown as BrandPagesDatabase,
        async () => ({
          fetchBrand: async () => {
            if (!answers) throw new Error("no answer");
            return null;
          },
          setBrand: async (id, record) => {
            sent.push({ id, intro: record.intro });
            return record;
          },
        }),
      );
      return Object.entries(ids)
        .filter(([, id]) => sent.some((one) => one.id === id))
        .map(([name]) => name)
        .sort();
    };
    const state = async (name: string) =>
      (await pages.of((await repository.detail(ids[name]!))!)).state;
    const save = async (name: string, input: object) =>
      repository.update(
        ids[name]!,
        {
          expectedUpdatedAt: (await repository.detail(ids[name]!))!.updatedAt,
          ...input,
        },
        actorId,
      );

    const cleanup = async () => {
      const mine = Object.values(ids);
      await prisma.externalReference.deleteMany({
        where: { ...BRAND_PAGE_REFERENCE, createdAt: { gte: started } },
      });
      await prisma.domainEvent.deleteMany({
        where: { aggregateType: "Brand", aggregateId: { in: mine } },
      });
      // the rename left the old address behind, and its redirect
      await prisma.slugHistory.deleteMany({
        where: { entityType: "BRAND", entityId: { in: mine } },
      });
      await prisma.urlRedirect.deleteMany({
        where: { entityType: "BRAND", entityId: { in: mine } },
      });
      await prisma.product.deleteMany({
        where: { name: { startsWith: TAG } },
      });
      await prisma.brand.deleteMany({ where: { id: { in: mine } } });
      await prisma.user.deleteMany({ where: { id: actorId } });
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await prisma.user.create({
        data: {
          id: actorId,
          email: `${actorId}@acropora.local`,
          displayName: "Brand Page",
          role: "OWNER",
        },
      });
      for (const [name, product] of [
        ["shown", {}],
        ["archived", {}],
        ["empty", null],
        ["excluded", { webshopExcluded: true }],
        ["inactive", { isActive: false }],
      ] as const) {
        const { id } = await repository.create(
          { name: `${TAG} ${name}`, aliases: [] },
          actorId,
        );
        ids[name] = id;
        if (product)
          await prisma.product.create({
            data: {
              name: `${TAG} ${name}`,
              type: "PHYSICAL",
              brandId: id,
              variants: { create: { sku: `${TAG}-${name}` } },
              ...product,
            },
          });
      }
      await repository.setArchived(ids.archived!, true, actorId);
    });
    after(async () => {
      await cleanup();
      await nincsMaradek([
        {
          nev: "a suite márkaoldal-sorai bent maradtak",
          darab: await prisma.externalReference.count({
            where: { ...BRAND_PAGE_REFERENCE, createdAt: { gte: started } },
          }),
        },
        {
          nev: "a suite márkái bent maradtak",
          darab: await prisma.brand.count({
            where: { name: { startsWith: TAG } },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    it("only a shown brand with a product for the shop goes, once", async () => {
      assert.equal(await state("shown"), "waiting");
      assert.deepEqual(await run(), ["shown"]);
      assert.deepEqual(await run(), []);
      assert.equal(await state("shown"), "carried");
      assert.equal(await state("archived"), "archived");
      for (const name of ["empty", "excluded", "inactive"])
        assert.equal(await state(name), "no-product", name);
    });

    it("a saved text waits, survives a shop that does not answer, and goes with the next run", async () => {
      const saved = await save("shown", { intro: "Új bevezető" });
      assert.deepEqual(await pages.of(saved), { state: "waiting" });

      answers = false;
      assert.deepEqual(await run(), []);
      assert.equal(await state("shown"), "failed");

      answers = true;
      assert.deepEqual(await run(), ["shown"]);
      assert.equal(
        sent.find((one) => one.id === ids.shown)?.intro,
        "Új bevezető",
      );
      assert.equal(await state("shown"), "carried");
    });

    it("a product on its way out carries the brand as it stands, and an archived one not at all", async () => {
      await save("shown", { intro: "A termék végén" });
      const written: (string | null)[] = [];
      const client = {
        fetchBrand: async () => null,
        setBrand: async (_id: string, record: { intro: string | null }) => {
          written.push(record.intro);
          return record as never;
        },
      };
      const database = prisma as unknown as BrandPagesDatabase;
      assert.equal(
        await carryBrandPage(database, client, ids.shown!),
        "applied",
      );
      assert.equal(await state("shown"), "carried");
      assert.equal(
        await carryBrandPage(database, client, ids.archived!),
        "unchanged",
      );
      assert.deepEqual(written, ["A termék végén"]);
    });

    it("the save's event says whether the name and the address moved", async () => {
      await save("shown", { name: `${TAG} renamed` });
      const events = await prisma.domainEvent.findMany({
        where: { aggregateId: ids.shown!, eventType: "brand.updated" },
        orderBy: { occurredAt: "asc" },
        select: { payload: true },
      });
      const slug = TAG.toLowerCase().replace(" ", "-");
      assert.deepEqual(
        events.map((event) => event.payload),
        [
          // the two text saves above
          {
            previousName: `${TAG} shown`,
            name: `${TAG} shown`,
            previousSlug: `${slug}-shown`,
            slug: `${slug}-shown`,
          },
          {
            previousName: `${TAG} shown`,
            name: `${TAG} shown`,
            previousSlug: `${slug}-shown`,
            slug: `${slug}-shown`,
          },
          {
            previousName: `${TAG} shown`,
            name: `${TAG} renamed`,
            previousSlug: `${slug}-shown`,
            slug: `${slug}-renamed`,
          },
        ],
      );
    });
  },
);
