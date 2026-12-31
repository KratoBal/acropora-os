import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { main } from "./redirect-backfill.cli.js";
import { planRedirectBackfill } from "./redirect-backfill.js";

/**
 * A RÉGI UNAS-TERMÉKCÍMEK BACKFILLJE (SEO P0 PR 6). MI PIROSIT: a /spd/ vagy a
 * perjeles cím csonkán megy át; a régi cím nélküli termék szabályt kap; egy
 * második futás újra ír; egy más célú meglévő szabály felülíródik; a szárazfutás
 * ír; láncnál vagy elutasításnál az `--apply` mégis ír.
 */
const SHOP = "https://shop.acropora.hu";

describe("planRedirectBackfill", () => {
  it("a /spd/ cím és a perjeles SefUrl a teljes útjával; a régi cím nélküli kimarad", async () => {
    const { store, report } = await planRedirectBackfill(
      [
        { id: "c1", unasUrl: `${SHOP}/Tropic-Pro-Reef`, webshopSlug: "tp" },
        {
          id: "c2",
          unasUrl: `${SHOP}/spd/156161/Nyos-Reef-Putty-200g`,
          webshopSlug: "nyos",
        },
        { id: "c3", unasUrl: `${SHOP}/Pumpa-3000-liter/ora`, webshopSlug: "p" },
        { id: "c4", unasUrl: null, webshopSlug: "nincs" },
        { id: "c5", unasUrl: `${SHOP}/Slug-Nelkul`, webshopSlug: null },
      ],
      [],
    );
    assert.deepEqual(
      store.created().map((r) => `${r.sourcePath} -> ${r.destinationPath}`),
      [
        "/Tropic-Pro-Reef -> /hu/termek/tp",
        "/spd/156161/Nyos-Reef-Putty-200g -> /hu/termek/nyos",
        "/Pumpa-3000-liter/ora -> /hu/termek/p",
      ],
    );
    assert.equal(store.created()[0]!.reason, "UNAS_PRODUCT");
    assert.equal(store.created()[0]!.entityId, "c1");
    assert.equal(report.created, 3);
    assert.equal(report.spdPaths, 1);
    assert.equal(report.withoutOldUrl, 1);
    assert.deepEqual(report.withoutWebshopSlug, ["c5"]);
    assert.deepEqual(report.invariantViolations, []);
  });

  it("idempotens: a már ugyanoda mutató szabály nem íródik újra", async () => {
    const { store, report } = await planRedirectBackfill(
      [{ id: "c1", unasUrl: `${SHOP}/Pumpa/`, webshopSlug: "pumpa" }],
      [
        {
          id: "r1",
          sourcePath: "/Pumpa",
          destinationPath: "/hu/termek/pumpa",
          isActive: true,
        },
      ],
    );
    assert.equal(report.unchanged, 1);
    assert.deepEqual(store.created(), []);
    assert.deepEqual(store.updated(), []);
  });

  it("a /spd/ számláló csak az ÚJ szabályokat számolja (a második futás 0)", async () => {
    const { report } = await planRedirectBackfill(
      [{ id: "c1", unasUrl: `${SHOP}/spd/1/Nyos`, webshopSlug: "nyos" }],
      [
        {
          id: "r1",
          sourcePath: "/spd/1/Nyos",
          destinationPath: "/hu/termek/nyos",
          isActive: true,
        },
      ],
    );
    assert.equal(report.unchanged, 1);
    assert.equal(report.spdPaths, 0);
  });

  it("egy más célú meglévő szabály a jelentésbe megy, felülírás nélkül", async () => {
    const { store, report } = await planRedirectBackfill(
      [{ id: "c1", unasUrl: `${SHOP}/Pumpa`, webshopSlug: "pumpa" }],
      [
        {
          id: "r1",
          sourcePath: "/Pumpa",
          destinationPath: "/hu/kategoria/pumpak",
          isActive: true,
        },
      ],
    );
    assert.deepEqual(report.conflicts, [
      { productId: "c1", source: "/Pumpa", existing: "/hu/kategoria/pumpak" },
    ]);
    assert.deepEqual(store.updated(), []);
  });

  it("két, csak betűméretben eltérő régi cím: az egyik elutasítva", async () => {
    const { report } = await planRedirectBackfill(
      [
        { id: "c1", unasUrl: `${SHOP}/Pumpa`, webshopSlug: "a" },
        { id: "c2", unasUrl: `${SHOP}/pumpa`, webshopSlug: "b" },
      ],
      [],
    );
    assert.equal(report.created, 1);
    assert.deepEqual(
      report.refused.map((r) => [r.productId, r.kind]),
      [["c2", "case-collision"]],
    );
  });
});

describe("a redirect-backfill parancs", () => {
  function adatbazis(
    termekek: { id: string; unas: string | null; slug: string | null }[],
    meglevo: {
      id: string;
      sourcePath: string;
      destinationPath: string;
      isActive: boolean;
    }[] = [],
  ) {
    const irasok: unknown[] = [];
    return {
      irasok,
      db: {
        product: {
          findMany: async () =>
            termekek.map((t) => ({
              id: t.id,
              channelListings: [
                { channel: "UNAS", productUrl: t.unas, slug: null },
                { channel: "WEBSHOP", productUrl: null, slug: t.slug },
              ],
            })),
        },
        urlRedirect: {
          findMany: async () => meglevo,
          createMany: (args: unknown) => (
            irasok.push(["createMany", args]),
            args
          ),
          update: (args: unknown) => (irasok.push(["update", args]), args),
        },
        $transaction: async (ops: unknown[]) => {
          irasok.push(["transaction", ops.length]);
          return ops;
        },
      },
    };
  }
  const csend = { stdout: () => {}, stderr: () => {} };

  it("alapból szárazfutás: nem ír", async () => {
    const { db, irasok } = adatbazis([
      { id: "c1", unas: `${SHOP}/Pumpa`, slug: "pumpa" },
    ]);
    assert.equal(await main([], csend, db as never), 0);
    assert.deepEqual(irasok, []);
  });

  it("--apply egy tranzakcióban írja az új szabályt és a lánc átírását", async () => {
    const { db, irasok } = adatbazis(
      [{ id: "c1", unas: `${SHOP}/Pumpa`, slug: "pumpa" }],
      [
        {
          id: "r1",
          sourcePath: "/regi-link",
          destinationPath: "/Pumpa",
          isActive: true,
        },
      ],
    );
    assert.equal(await main(["--apply"], csend, db as never), 0);
    assert.deepEqual(irasok, [
      [
        "createMany",
        {
          data: [
            {
              sourcePath: "/Pumpa",
              sourcePathLower: "/pumpa",
              destinationPath: "/hu/termek/pumpa",
              destinationPathLower: "/hu/termek/pumpa",
              reason: "UNAS_PRODUCT",
              entityType: "PRODUCT",
              entityId: "c1",
              isActive: true,
              createdById: null,
            },
          ],
        },
      ],
      [
        "update",
        {
          where: { id: "r1" },
          data: {
            destinationPath: "/hu/termek/pumpa",
            destinationPathLower: "/hu/termek/pumpa",
          },
        },
      ],
      ["transaction", 2],
    ]);
  });

  it("egy második futás nem ír új sort", async () => {
    const { db, irasok } = adatbazis(
      [{ id: "c1", unas: `${SHOP}/Pumpa`, slug: "pumpa" }],
      [
        {
          id: "r1",
          sourcePath: "/Pumpa",
          destinationPath: "/hu/termek/pumpa",
          isActive: true,
        },
      ],
    );
    assert.equal(await main(["--apply"], csend, db as never), 0);
    assert.deepEqual(irasok, [["transaction", 0]]);
  });

  it("elutasított szabálynál az --apply nem ír", async () => {
    const { db, irasok } = adatbazis([
      { id: "c1", unas: `${SHOP}/Pumpa`, slug: "a" },
      { id: "c2", unas: `${SHOP}/pumpa`, slug: "b" },
    ]);
    assert.equal(await main(["--apply"], csend, db as never), 1);
    assert.deepEqual(irasok, []);
  });

  /*
    A TESZT --apply BUKASA (2026-12-21): a kezzel felvitt, kisbetus forras (`/pumpa`) mar ugyanoda mutat, ahova a backfill a vegyes betus UNAS-cimet (`/Pumpa`) iranyitana.
    MI PIROSIT: ha ez case-collision elutasitas marad, az --apply nem ir, es nem nullaval lep ki (a cutover napjan ugyanigy); ha mas celnal a hiba elmarad.
  */
  it("a mar ugyanoda mutato kisbetus szabaly nem utkozes: --apply 0-val kilep; mas celnal tovabbra is elutasit", async () => {
    const egyezo = adatbazis(
      [{ id: "c1", unas: `${SHOP}/Pumpa`, slug: "pumpa" }],
      [
        {
          id: "r1",
          sourcePath: "/pumpa",
          destinationPath: "/hu/termek/pumpa",
          isActive: true,
        },
      ],
    );
    assert.equal(await main(["--apply"], csend, egyezo.db as never), 0);
    assert.deepEqual(egyezo.irasok, [["transaction", 0]]);
    const masCel = adatbazis(
      [{ id: "c1", unas: `${SHOP}/Pumpa`, slug: "pumpa" }],
      [
        {
          id: "r1",
          sourcePath: "/pumpa",
          destinationPath: "/hu/kategoria/pumpak",
          isActive: true,
        },
      ],
    );
    assert.equal(await main(["--apply"], csend, masCel.db as never), 1);
    assert.deepEqual(masCel.irasok, []);
  });

  it("ismeretlen kapcsolóra nem fut", async () => {
    const { db, irasok } = adatbazis([]);
    assert.equal(await main(["--aply"], csend, db as never), 1);
    assert.deepEqual(irasok, []);
  });
});

/**
 * A NEM VETÍTETT TERMÉK TARTALÉKA (acrobot 72720, B). MI PIROSIT: ha a nem vetített (Inquire / base 3) termék régi címe a nem létező termékoldalra
 * menne; ha a vetített termék a kategóriára menne; ha a tartalék nélküli hívás (a mezők hiányoznak) megváltozna; ha a termék SAJÁT, termékoldalra mutató
 * szabálya nem íródna át a kategóriára (és vissza, amikor a termék vetítetté válik); ha egy KÉZI vagy más termék szabályát felülírná; ha a kategória
 * nélküli nem vetített termék csendben maradna.
 */
describe("planRedirectBackfill: a nem vetített termék tartaléka", () => {
  const KAT = "/hu/categories/eledelek";
  const termek = (over: Record<string, unknown> = {}) => ({
    id: "p1",
    unasUrl: `${SHOP}/Eheim-Skim`,
    webshopSlug: "eheim-skim",
    ...over,
  });

  it("a nem vetített termék régi címe a kategóriára mutat, a vetítetté nem", async () => {
    const { store, report } = await planRedirectBackfill(
      [
        termek({ webshopSellable: false, categoryPath: KAT }),
        termek({
          id: "p2",
          unasUrl: `${SHOP}/Masik`,
          webshopSlug: "masik",
          webshopSellable: true,
          categoryPath: KAT,
        }),
      ],
      [],
    );
    assert.deepEqual(
      store.created().map((r) => `${r.sourcePath} -> ${r.destinationPath}`),
      ["/Eheim-Skim -> /hu/categories/eledelek", "/Masik -> /hu/termek/masik"],
    );
    assert.equal(report.categoryFallback, 1);
  });

  it("a mezők nélkül (nincs tartalék) a régi terv: a nem vetített is a termékoldalra", async () => {
    const { store, report } = await planRedirectBackfill([termek()], []);
    assert.deepEqual(
      store.created().map((r) => r.destinationPath),
      ["/hu/termek/eheim-skim"],
    );
    assert.equal(report.categoryFallback, 0);
  });

  it("a termék SAJÁT szabálya a termékoldalról a kategóriára íródik át, és vissza, ha a termék vetítetté válik", async () => {
    const sajat = (destinationPath: string) => ({
      id: "r1",
      sourcePath: "/Eheim-Skim",
      destinationPath,
      isActive: true,
      reason: "UNAS_PRODUCT" as const,
      entityType: "PRODUCT" as const,
      entityId: "p1",
    });
    const oda = await planRedirectBackfill(
      [termek({ webshopSellable: false, categoryPath: KAT })],
      [sajat("/hu/termek/eheim-skim")],
    );
    assert.equal(oda.store.updated().length, 1);
    assert.equal(oda.store.updated()[0]!.data.destinationPath, KAT);
    assert.equal(oda.report.categoryFallback, 1);
    assert.deepEqual(oda.report.conflicts, []);
    const vissza = await planRedirectBackfill(
      [termek({ webshopSellable: true, categoryPath: KAT })],
      [sajat(KAT)],
    );
    assert.equal(
      vissza.store.updated()[0]!.data.destinationPath,
      "/hu/termek/eheim-skim",
    );
    assert.equal(vissza.report.categoryFallback, 0);
  });

  it("egy KÉZI vagy más termék szabályát nem írja felül: a jelentésben marad", async () => {
    for (const idegen of [
      { reason: "MANUAL" as const, entityId: null },
      { reason: "UNAS_PRODUCT" as const, entityId: "masik-termek" },
    ]) {
      const { store, report } = await planRedirectBackfill(
        [termek({ webshopSellable: false, categoryPath: KAT })],
        [
          {
            id: "r1",
            sourcePath: "/Eheim-Skim",
            destinationPath: "/hu/termek/eheim-skim",
            isActive: true,
            ...idegen,
          },
        ],
      );
      assert.deepEqual(store.updated(), []);
      assert.equal(report.conflicts.length, 1);
      assert.equal(report.categoryFallback, 0);
    }
  });

  it("nem vetített termék kategória nélkül a jelentésben látszik; slug nélkül is kimarad, nem csendben", async () => {
    const { store, report } = await planRedirectBackfill(
      [
        termek({ webshopSellable: false, categoryPath: null }),
        termek({
          id: "p2",
          unasUrl: `${SHOP}/Slug-Nelkul`,
          webshopSlug: null,
          webshopSellable: false,
          categoryPath: null,
        }),
      ],
      [],
    );
    assert.deepEqual(report.fallbackWithoutCategory, ["p1", "p2"]);
    assert.deepEqual(report.withoutWebshopSlug, ["p2"]);
    // a slugos kategória nélküli a régi úton megy (a termékoldal), hogy a jelentés megmondja, mi 404
    assert.deepEqual(
      store.created().map((r) => r.destinationPath),
      ["/hu/termek/eheim-skim"],
    );
  });
});
