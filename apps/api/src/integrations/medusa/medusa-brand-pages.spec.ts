import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MedusaAdminHttpError,
  type MedusaAdminClient,
} from "./medusa-admin.client.js";
import { brandRecord } from "./medusa-brand-module.policy.js";
import { MedusaBrandModuleService } from "./medusa-brand-module.service.js";
import {
  brandShopPage,
  carryBrandPage,
  carryBrandPages,
  type BrandPageReference,
  type BrandPagesClient,
  type BrandPagesDatabase,
} from "./medusa-brand-pages.js";

/*
  A BRAND'S PAGE CARRIED TO THE SHOP ON ITS OWN (card 5f75af52). What turns this red: a brand sent whose saved version is out already, or a waiting one left;
  a save that was still being stored during a run lost; a shop that does not answer asked brand by brand, or its failure not written down; one refused record
  stopping the others; two runs at once; the shop asked when nothing waits; the editor told that a page is out when it is not.
  The query (shown brands with a product) and the row itself are measured on the database (`brand-shop-pages.integration.spec.ts`).
*/
type Record_ = Awaited<ReturnType<MedusaAdminClient["fetchBrand"]>>;
const T1 = new Date("2026-12-31T08:00:00.000Z");
const T2 = new Date("2026-12-31T09:00:00.000Z");
const NOW = new Date("2026-12-31T10:00:00.000Z");

const brand = (id: string, updatedAt: Date, over: object = {}) => ({
  id,
  name: `Brand ${id}`,
  slug: `brand-${id}`,
  description: null,
  intro: `about ${id}`,
  seoTitle: null,
  metaDescription: null,
  logoUrl: null,
  websiteUrl: null,
  accentColor: null,
  heroImageUrl: null,
  heroImageMobileUrl: null,
  tagline: null,
  facts: null,
  gallery: null,
  categoryImages: null,
  showTileSection: true,
  isActive: true,
  archivedAt: null,
  updatedAt,
  ...over,
});

function world(
  brands: ReturnType<typeof brand>[],
  held: Record<string, Record_> = {},
) {
  const rows = new Map<string, BrandPageReference>();
  const asked: string[] = [];
  const sent: string[] = [];
  let connected = 0;
  const clock = { now: NOW };
  const answers = {
    fetch: async (id: string): Promise<Record_> => held[id] ?? null,
    set: async (_id: string): Promise<void> => undefined,
  };
  const database: BrandPagesDatabase = {
    // like the database: a copy, so what was read does not change with the row
    brand: {
      findMany: async (args) => {
        const { id } = (args as { where: { id?: string } }).where;
        return brands
          .filter((row) => (id ? row.id === id && row.isActive : true))
          .map((row) => ({ ...row }));
      },
    },
    externalReference: {
      findMany: async () => [...rows.values()],
      upsert: async (args) => {
        const { where, create, update } = args as {
          where: { system_entityType_entityId: { entityId: string } };
          create: Partial<BrandPageReference>;
          update: Partial<BrandPageReference>;
        };
        const id = where.system_entityType_entityId.entityId;
        const old = rows.get(id);
        rows.set(
          id,
          old
            ? { ...old, ...update }
            : { entityId: id, lastSyncedAt: null, metadata: null, ...create },
        );
      },
    },
  };
  const client: BrandPagesClient = {
    fetchBrand: async (id) => {
      asked.push(id);
      return answers.fetch(id);
    },
    setBrand: async (id, record) => {
      await answers.set(id);
      sent.push(id);
      held[id] = record;
      return record;
    },
  };
  const run = () =>
    carryBrandPages(
      database,
      async () => {
        connected += 1;
        return client;
      },
      () => clock.now,
    );
  const one = (id: string) =>
    carryBrandPage(database, client, id, () => clock.now);
  return {
    rows,
    asked,
    sent,
    answers,
    run,
    one,
    held,
    client,
    clock,
    connections: () => connected,
  };
}

describe("carryBrandPages", () => {
  it("sends every waiting brand once, and not again until it is saved again", async () => {
    const a = brand("a", T1);
    const w = world([a, brand("b", T1)]);

    const first = await w.run();
    assert.deepEqual(w.sent, ["a", "b"]);
    assert.equal(first.written, 2);
    assert.deepEqual(w.rows.get("a")?.lastSyncedAt, NOW);

    assert.deepEqual(await w.run(), {
      waiting: 0,
      written: 0,
      unchanged: 0,
      failed: 0,
      reason: null,
    });
    assert.equal(w.connections(), 1, "nothing waits: the shop is not asked");

    a.updatedAt = T2;
    a.intro = "new text";
    await w.run();
    assert.deepEqual(w.sent, ["a", "b", "a"]);
    assert.equal(w.held.a?.intro, "new text");
  });

  it("a record the shop already holds is not written, and counts as carried", async () => {
    const a = brand("a", T1);
    const w = world([a], { a: brandRecord(a) });
    const report = await w.run();
    assert.deepEqual([report.unchanged, report.written], [1, 0]);
    assert.deepEqual(w.sent, []);
    assert.equal((await w.run()).waiting, 0);
  });

  it("a save with an EARLIER time than the run, stored after its read, still goes", async () => {
    const a = brand("a", T2);
    const w = world([a]);
    await w.run();
    a.updatedAt = T1;
    a.intro = "stored late";
    await w.run();
    assert.equal(w.held.a?.intro, "stored late");
  });

  it("a shop that does not answer is asked once; all are written down as failed, and the next run takes them", async () => {
    const w = world([brand("a", T1), brand("b", T1)]);
    w.answers.fetch = async () => {
      throw new Error("fetch failed");
    };
    const report = await w.run();
    assert.deepEqual(w.asked, ["a"]);
    assert.deepEqual([report.failed, report.reason], [2, "fetch failed"]);
    for (const id of ["a", "b"])
      assert.deepEqual(w.rows.get(id)?.metadata, {
        carriedVersion: null,
        failedVersion: T1.toISOString(),
        failedAt: NOW.toISOString(),
      });

    w.answers.fetch = async () => null;
    assert.equal((await w.run()).written, 2);
    assert.deepEqual(w.rows.get("b")?.metadata, {
      carriedVersion: T1.toISOString(),
    });
  });

  it("no connection (a missing key) is written down too", async () => {
    const w = world([brand("a", T1)]);
    const report = await carryBrandPages(
      {
        brand: { findMany: async () => [brand("a", T1)] },
        externalReference: {
          findMany: async () => [],
          upsert: async (args) => {
            w.rows.set("a", (args as { create: BrandPageReference }).create);
          },
        },
      },
      async () => {
        throw new Error("no key");
      },
    );
    assert.deepEqual([report.failed, report.reason], [1, "no key"]);
    assert.ok(w.rows.has("a"));
  });

  it("one record the shop refuses does not hold back the others; a 503 does", async () => {
    for (const [status, sent] of [
      [400, ["b"]],
      [409, ["b"]],
      [422, ["b"]],
      [503, []],
      [401, []],
      [429, []],
    ] as const) {
      const w = world([brand("a", T1), brand("b", T1)]);
      w.answers.set = async (id) => {
        if (id === "a") throw new MedusaAdminHttpError(status, "secret body");
      };
      const report = await w.run();
      assert.deepEqual(w.sent, sent, String(status));
      assert.equal(report.reason, `HTTP ${status}`);
    }
  });

  it("a failure keeps what was carried before", async () => {
    const a = brand("a", T1);
    const w = world([a]);
    await w.run();
    a.updatedAt = T2;
    w.answers.fetch = async () => {
      throw new Error("down");
    };
    await w.run();
    assert.deepEqual(w.rows.get("a"), {
      entityId: "a",
      externalId: "a",
      system: "MEDUSA",
      entityType: "BrandPage",
      lastSyncedAt: NOW,
      metadata: {
        carriedVersion: T1.toISOString(),
        failedVersion: T2.toISOString(),
        failedAt: NOW.toISOString(),
      },
    });
  });

  it("two runs never go at once, and a broken one does not stop the next", async () => {
    let going = 0;
    let most = 0;
    const w = world([brand("a", T1)]);
    w.answers.fetch = async () => {
      going += 1;
      most = Math.max(most, going);
      await new Promise((resolve) => setImmediate(resolve));
      going -= 1;
      return null;
    };
    const broken = carryBrandPages(
      {
        brand: {
          findMany: async () => {
            throw new Error("no database");
          },
        },
        externalReference: { findMany: async () => [] },
      } as unknown as BrandPagesDatabase,
      async () => assert.fail(),
    );
    const both = [w.run(), w.run()];
    await assert.rejects(broken, /no database/);
    const [first, second] = await Promise.all(both);
    assert.equal(most, 1);
    assert.deepEqual([first!.written, second!.waiting], [1, 0]);
  });
});

/*
  A SAVE THAT LANDS WHILE THE ROUND IS INSIDE A PRODUCT OF THE SAME BRAND (barracuda, #3826). The runner reads the product with its brand first and looks at the
  brand record at the product's end. What turns this red: the product's old copy written over the saved text; the mark saying the new version while the shop
  holds the old one; a page changed in the shop by anything else never looked at again.
*/
describe("one writer of the brand's record", () => {
  type World = ReturnType<typeof world>;
  const productOf = (w: World) =>
    new MedusaBrandModuleService(
      {
        ...w.client,
        fetchProductBrand: async () => "a",
        setProductBrand: async () => undefined,
      } as unknown as MedusaAdminClient,
      w.one,
    );

  for (const [name, order] of [
    [
      "the page goes out before the product's end",
      async (w: World, end: () => Promise<unknown>) => {
        await w.run();
        await end();
      },
    ],
    [
      "the product's end comes first",
      async (w: World, end: () => Promise<unknown>) => {
        await end();
        await w.run();
      },
    ],
    [
      "both at once",
      async (w: World, end: () => Promise<unknown>) => {
        await Promise.all([end(), w.run()]);
      },
    ],
    [
      "both at once, the page first",
      async (w: World, end: () => Promise<unknown>) => {
        await Promise.all([w.run(), end()]);
      },
    ],
  ] as const)
    it(`a product read before the save does not put the old text back: ${name}`, async () => {
      const a = brand("a", T1);
      const w = world([a]);
      await w.run();
      const read = { ...a };
      a.intro = "saved meanwhile";
      a.updatedAt = T2;
      await order(w, () => productOf(w).project("prod_1", read));
      assert.equal(w.held.a?.intro, "saved meanwhile");
      assert.deepEqual(w.rows.get("a")?.metadata, {
        carriedVersion: T2.toISOString(),
      });
      assert.equal((await w.run()).waiting, 0);
    });

  it("a save between the reading of the brand and its write goes out after it", async () => {
    const a = brand("a", T1);
    const w = world([a]);
    w.answers.set = async () => {
      if (a.updatedAt !== T1) return;
      a.intro = "saved during the write";
      a.updatedAt = T2;
    };
    await w.one("a");
    assert.deepEqual(w.rows.get("a")?.metadata, {
      carriedVersion: T1.toISOString(),
    });
    await w.run();
    assert.equal(w.held.a?.intro, "saved during the write");
  });

  it("a slow write of the old text is over before the new one starts", async () => {
    const a = brand("a", T1);
    const w = world([a]);
    let slow = true;
    w.answers.set = async () => {
      if (!slow) return;
      slow = false;
      for (let i = 0; i < 20; i += 1)
        await new Promise((resolve) => setImmediate(resolve));
    };
    const product = w.one("a");
    // the product has read the brand and is writing it; now comes the save
    await new Promise((resolve) => setImmediate(resolve));
    a.intro = "saved during the write";
    a.updatedAt = T2;
    await Promise.all([product, w.run()]);
    assert.equal(w.held.a?.intro, "saved during the write");
    assert.deepEqual(w.rows.get("a")?.metadata, {
      carriedVersion: T2.toISOString(),
    });
  });

  it("a brand archived since the product was read is left alone", async () => {
    const w = world([brand("a", T1, { isActive: false })]);
    assert.equal(await w.one("a"), "unchanged");
    assert.deepEqual([w.asked, w.sent], [[], []]);
  });

  it("a page nobody compared for a day is looked at again, and put right if the shop holds something else", async () => {
    const w = world([brand("a", T1)]);
    await w.run();
    w.held.a = { ...w.held.a!, intro: "written by somebody else" };
    w.clock.now = new Date(NOW.getTime() + 23 * 3_600_000);
    assert.equal((await w.run()).waiting, 0);
    w.clock.now = new Date(NOW.getTime() + 25 * 3_600_000);
    assert.equal((await w.run()).written, 1);
    assert.equal(w.held.a?.intro, "about a");
    assert.equal((await w.run()).waiting, 0);
  });

  it("the daily look takes three in a run, the longest ago first, and never holds back a save", async () => {
    const all = ["a", "b", "c", "d", "e"].map((id) => brand(id, T1));
    const w = world(all);
    await w.run();
    w.rows.get("d")!.lastSyncedAt = new Date(NOW.getTime() - 1_000);
    w.clock.now = new Date(NOW.getTime() + 25 * 3_600_000);
    all[4]!.updatedAt = T2;
    w.asked.length = 0;
    const looked = async () => {
      await w.run();
      return w.asked.splice(0);
    };
    assert.deepEqual(await looked(), ["e", "d", "a", "b"]);
    assert.deepEqual(await looked(), ["c"]);
    assert.deepEqual(await looked(), []);
  });
});

describe("what the editor says", () => {
  const shown = { isActive: true, archivedAt: null, updatedAt: T2 };
  const row = (metadata: object) => ({
    lastSyncedAt: NOW,
    metadata: metadata as never,
  });
  const carried = row({ carriedVersion: T2.toISOString() });

  it("follows the saved version, not the last answer", () => {
    assert.deepEqual(brandShopPage(true, shown, true, carried), {
      state: "carried",
      carriedAt: NOW.toISOString(),
    });
    assert.deepEqual(brandShopPage(true, shown, true, null), {
      state: "waiting",
    });
    assert.deepEqual(
      brandShopPage(
        true,
        shown,
        true,
        row({ carriedVersion: T1.toISOString() }),
      ),
      { state: "waiting" },
    );
  });

  it("a failure counts only for the version it was about", () => {
    const failed = (version: Date) =>
      row({
        carriedVersion: null,
        failedVersion: version.toISOString(),
        failedAt: NOW.toISOString(),
      });
    assert.deepEqual(brandShopPage(true, shown, true, failed(T2)), {
      state: "failed",
      failedAt: NOW.toISOString(),
    });
    assert.deepEqual(brandShopPage(true, shown, true, failed(T1)), {
      state: "waiting",
    });
  });

  it("says it when there is no page to carry", () => {
    assert.equal(brandShopPage(false, shown, true, carried).state, "off");
    assert.equal(
      brandShopPage(true, { ...shown, isActive: false }, true, carried).state,
      "archived",
    );
    assert.equal(
      brandShopPage(true, { ...shown, archivedAt: T1 }, true, carried).state,
      "archived",
    );
    assert.equal(brandShopPage(true, shown, false, null).state, "no-product");
  });
});
