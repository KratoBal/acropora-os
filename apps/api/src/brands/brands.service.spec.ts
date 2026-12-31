import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { BrandsRepository } from "./brands.repository.js";
import type { BrandShopPages } from "./brand-shop-pages.js";
import { BrandsService } from "./brands.service.js";

const brand = {
  id: "brand-1",
  name: "OASE",
  normalizedName: "oase",
  slug: "oase",
  isActive: true,
  aliases: [],
  externalMappings: [],
  usage: { productCount: 2, reviewReferenceCount: 1 },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
};
const repository = (overrides: Record<string, unknown> = {}) =>
  ({
    list: async () => ({
      items: [brand],
      pagination: { page: 1, pageSize: 25, totalItems: 1, totalPages: 1 },
    }),
    detail: async () => brand,
    create: async () => brand,
    update: async () => brand,
    setArchived: async (_id: string, archived: boolean) => ({
      ...brand,
      isActive: !archived,
    }),
    addAlias: async () => ({
      ...brand,
      aliases: [{ id: "alias-1", alias: "Oase GmbH" }],
    }),
    updateAlias: async () => brand,
    removeAlias: async () => brand,
    ...overrides,
  }) as unknown as BrandsRepository;

/** The page's state is the pages' business (`brand-shop-pages.spec.ts`); here only that it is asked, and when a run is. */
const shopPages = (calls: string[] = []) =>
  ({
    carry: (addressMoved = false) =>
      void calls.push(addressMoved ? "carry, address moved" : "carry"),
    of: async (saved: { updatedAt: string }) => {
      calls.push(`of ${saved.updatedAt}`);
      return { state: "waiting" };
    },
  }) as unknown as BrandShopPages;
const serviceOf = (
  repo: BrandsRepository,
  pages: BrandShopPages = shopPages(),
) => new BrandsService(repo, pages);

describe("BrandsService", () => {
  it("creates a valid Brand", async () =>
    assert.equal(
      (
        await serviceOf(repository()).create(
          { name: "OASE", aliases: [] },
          "owner",
        )
      ).id,
      "brand-1",
    ));
  it("maps normalized duplicate conflicts", async () => {
    const error = new Prisma.PrismaClientKnownRequestError("duplicate", {
      code: "P2002",
      clientVersion: "6",
    });
    await assert.rejects(
      () =>
        serviceOf(
          repository({
            create: async () => {
              throw error;
            },
          }),
        ).create({ name: "oase", aliases: [] }, "owner"),
      ConflictException,
    );
  });
  it("updates with optimistic concurrency", async () =>
    assert.equal(
      (
        await serviceOf(repository()).update(
          "brand-1",
          { name: "Oase", expectedUpdatedAt: brand.updatedAt },
          "owner",
        )
      ).name,
      "OASE",
    ));
  it("maps stale updates to conflict", async () =>
    await assert.rejects(
      () =>
        serviceOf(
          repository({
            update: async () => {
              throw new Error("STALE_UPDATE");
            },
          }),
        ).update("brand-1", { expectedUpdatedAt: brand.updatedAt }, "owner"),
      ConflictException,
    ));
  it("archives while preserving usage information", async () => {
    const result = await serviceOf(repository()).archive("brand-1", "owner");
    assert.equal(result.isActive, false);
    assert.equal(result.usage.productCount, 2);
  });
  it("restores archived Brand records", async () => {
    const service = serviceOf(
      repository({ detail: async () => ({ ...brand, isActive: false }) }),
    );
    assert.equal((await service.restore("brand-1", "owner")).isActive, true);
  });
  it("adds, updates and removes aliases", async () => {
    const service = serviceOf(repository());
    assert.equal(
      (
        await service.addAlias(
          "brand-1",
          { alias: "Oase GmbH", source: "UNAS", isPreferred: false },
          "owner",
        )
      ).aliases.length,
      1,
    );
    await service.updateAlias(
      "brand-1",
      "alias-1",
      { alias: "Oase", source: "UNAS", isPreferred: true },
      "owner",
    );
    await service.removeAlias("brand-1", "alias-1", "owner");
  });
  /* What turns it red: a save or a restore that starts no run; a refused save, an archive or an alias that does; a run asked before the save; an answer without the state. */
  it("a stored save and a restore start a run, then the answer says where the page stands", async () => {
    const saved = { ...brand, updatedAt: "2026-01-03T00:00:00.000Z" };
    const calls: string[] = [];
    const repo = repository({
      update: async () => (calls.push("save"), saved),
      setArchived: async (_id: string, archived: boolean) => (
        calls.push(archived ? "archive" : "restore"),
        saved
      ),
    });
    const service = serviceOf(repo, shopPages(calls));
    const answer = await service.update(
      "brand-1",
      { expectedUpdatedAt: brand.updatedAt },
      "owner",
    );
    assert.deepEqual(answer.shopPage, { state: "waiting" });
    assert.deepEqual(calls.splice(0), [
      "save",
      "carry",
      `of ${saved.updatedAt}`,
    ]);

    await serviceOf(
      repository({ update: async () => ({ ...saved, slug: "oase-gmbh" }) }),
      shopPages(calls),
    ).update("brand-1", { expectedUpdatedAt: brand.updatedAt }, "owner");
    assert.deepEqual(calls.splice(0), [
      "carry, address moved",
      `of ${saved.updatedAt}`,
    ]);

    await service.archive("brand-1", "owner");
    assert.deepEqual(calls.splice(0), ["archive", `of ${saved.updatedAt}`]);

    await serviceOf(
      repository({
        detail: async () => ({ ...brand, isActive: false }),
        setArchived: async () => (calls.push("restore"), saved),
      }),
      shopPages(calls),
    ).restore("brand-1", "owner");
    assert.deepEqual(calls.splice(0), [
      "restore",
      "carry",
      `of ${saved.updatedAt}`,
    ]);

    await service.removeAlias("brand-1", "alias-1", "owner");
    assert.deepEqual(calls.splice(0), [`of ${brand.updatedAt}`]);

    await assert.rejects(() =>
      serviceOf(
        repository({
          update: async () => {
            throw new Error("STALE_UPDATE");
          },
        }),
        shopPages(calls),
      ).update("brand-1", { expectedUpdatedAt: brand.updatedAt }, "owner"),
    );
    assert.deepEqual(calls, []);
  });
  it("rejects missing Brands", async () =>
    await assert.rejects(
      () =>
        serviceOf(repository({ detail: async () => null })).detail("missing"),
      NotFoundException,
    ));
  it("returns deterministic repository pagination", async () => {
    const result = await serviceOf(repository()).list({
      page: 1,
      pageSize: 25,
      status: "ACTIVE",
    });
    assert.deepEqual(
      result.items.map((item) => item.name),
      ["OASE"],
    );
  });

  /*
    THE BRAND PAGE TEMPLATE'S RULES AT SAVE (card 15b5ad54). What turns these red: a weak colour or an http picture saved; a rule violation reaching the repository;
    a good record refused; the webshop's own image address (`BRAND_IMAGE_URL_PREFIX`) ignored; an absent key judged.
  */
  describe("the template fields on update", () => {
    const update = (input: Record<string, unknown>, calls: unknown[] = []) =>
      serviceOf(
        repository({
          update: async (_id: string, data: unknown) => (
            calls.push(data),
            brand
          ),
        }),
      ).update(
        "brand-1",
        { expectedUpdatedAt: brand.updatedAt, ...input } as never,
        "owner",
      );

    it("refuses a colour that does not carry white text at 4.5:1, with the Hungarian sentence, and writes nothing", async () => {
      const calls: unknown[] = [];
      await assert.rejects(
        () => update({ accentColor: "#ff9500" }, calls),
        (e: Error) => /túl világos/.test(e.message),
      );
      assert.deepEqual(calls, []);
    });

    it("refuses an http picture and a gallery picture without alt text", async () => {
      await assert.rejects(
        () => update({ heroImageUrl: "http://img.example/h.jpg" }),
        /https/,
      );
      await assert.rejects(
        () =>
          update({ gallery: [{ url: "https://img.example/g.jpg", alt: "" }] }),
        /alt/,
      );
    });

    it("saves a good record, and an update with none of the template keys is not judged", async () => {
      const calls: unknown[] = [];
      await update(
        {
          accentColor: "#6b2f8f",
          tagline: "Egy mondat.",
          facts: [{ value: "2000", label: "alapítva" }],
          showTileSection: false,
        },
        calls,
      );
      await update({ intro: "Bevezető." }, calls);
      assert.equal(calls.length, 2);
    });

    it("with the webshop's image address set, only an image under it passes", async () => {
      const before = process.env.BRAND_IMAGE_URL_PREFIX;
      process.env.BRAND_IMAGE_URL_PREFIX = "https://commerce.example/static";
      try {
        await update({ heroImageUrl: "https://commerce.example/static/h.jpg" });
        await assert.rejects(
          () => update({ heroImageUrl: "https://img.evil.example/h.jpg" }),
          /webshopra/,
        );
      } finally {
        if (before === undefined) delete process.env.BRAND_IMAGE_URL_PREFIX;
        else process.env.BRAND_IMAGE_URL_PREFIX = before;
      }
    });
  });
});
