import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from "@nestjs/common";

import { ProductRedirectBackfillService } from "./product-redirect-backfill.service.js";

/*
  A TERMÉK-ÁTIRÁNYÍTÁS VÉGPONTJA (kártya f6cb0a51: a 7 hiányzó termék; a flotta a parancs kimenetét nem olvashatja, a jelentés JSON-ban kell).
  MI PIROSIT: ha a szárazfutás ír; ha az apply lenyomat nélkül vagy más lenyomattal (közben változott az adat) mégis ír; ha az elutasítást
  tartalmazó terv íródik; ha az írás nem hagy AuditLogot, vagy nem a lock és a tranzakció alatt megy; ha az `inspect` nem mondja meg, miért
  nincs szabály egy címen (nincs termék, nincs webshop-slug, már áll rajta szabály); ha az `inspect` beleszól a lenyomatba (az írásnak nem
  kell megismételnie).
*/
interface FakeProduct {
  id: string;
  unasUrl: string | null;
  slug: string | null;
  /** A kirakat-vetítés: `false`, ha nincs a kirakaton (Inquire / base 3). Hiányzik: vetített. */
  sellable?: boolean;
  /** Az elsődleges (UNAS-tükör) kategória azonosítója, ha van. */
  categoryId?: string;
  /** Véglegesen megszűntnek jelölt (`ProductDiscontinuation` sor), helyettesítővel vagy anélkül. */
  discontinued?: boolean;
  /** Van Medusa-kötése (a vetítés kivitte, akár piszkozatként): van lapja a kirakaton. */
  linked?: boolean;
}

function fake(
  products: FakeProduct[],
  existing: {
    id: string;
    sourcePath: string;
    destinationPath: string;
    isActive: boolean;
    reason: string;
    createdAt: Date;
    entityType?: string | null;
    entityId?: string | null;
  }[] = [],
  categories: { id: string; name: string; parentId: string | null }[] = [],
) {
  const writes: string[] = [];
  const created: unknown[] = [];
  const audit: unknown[] = [];
  const base = {
    product: {
      findMany: async () =>
        products.map((p) => ({
          id: p.id,
          webshopSellable: p.sellable ?? true,
          discontinuation: p.discontinued ? { id: `d-${p.id}` } : null,
          categories: p.categoryId ? [{ categoryId: p.categoryId }] : [],
          channelListings: [
            ...(p.unasUrl
              ? [{ channel: "UNAS", productUrl: p.unasUrl, slug: null }]
              : []),
            ...(p.slug
              ? [{ channel: "WEBSHOP", productUrl: null, slug: p.slug }]
              : []),
          ],
        })),
    },
    category: { findMany: async () => categories },
    externalReference: {
      findMany: async () =>
        products.filter((p) => p.linked).map((p) => ({ entityId: p.id })),
    },
    urlRedirect: {
      findMany: async () => existing,
      createMany: async (a: { data: unknown[] }) => {
        writes.push("createMany");
        created.push(...a.data);
      },
      update: async () => {
        writes.push("update");
      },
    },
    auditLog: {
      create: async (a: { data: unknown }) => {
        writes.push("auditLog");
        audit.push(a.data);
        return { id: "audit-1" };
      },
    },
    $executeRaw: async () => {
      writes.push("lock");
      return 0;
    },
  };
  const db = {
    ...base,
    $transaction: async (fn: (t: typeof base) => Promise<unknown>) => fn(base),
  };
  return { db, writes, created, audit };
}

const service = (f: ReturnType<typeof fake>) =>
  new ProductRedirectBackfillService(f.db as never);
const PRODUCTS: FakeProduct[] = [
  { id: "p1", unasUrl: "/Regi-Termek-1", slug: "uj-termek-1" },
  { id: "p2", unasUrl: "/Regi-Termek-2", slug: null },
  { id: "p3", unasUrl: null, slug: "csak-uj" },
];

describe("ProductRedirectBackfillService", () => {
  it("szárazfutás: jelentés és lenyomat, semmi nem íródik", async () => {
    const f = fake(PRODUCTS);
    const r = await service(f).run({}, "u1");
    assert.equal(r.applied, false);
    assert.equal(r.report.created, 1);
    assert.equal(r.report.withoutOldUrl, 1);
    assert.deepEqual(r.report.withoutWebshopSlug, ["p2"]);
    assert.match(r.planHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(f.writes, []);
  });

  it("az inspect megmondja, miért van vagy nincs szabály: nincs termék, nincs slug, van szabály, érvénytelen cím; a lenyomatot nem érinti", async () => {
    const f = fake(PRODUCTS, [
      {
        id: "r9",
        sourcePath: "/Mar-Van",
        destinationPath: "/hu/termek/valami",
        isActive: true,
        reason: "MANUAL",
        createdAt: new Date("2026-10-30T09:37:00.000Z"),
      },
    ]);
    const plain = await service(f).run({}, "u1");
    const r = await service(f).run(
      {
        inspect: [
          "/regi-termek-1",
          "/Regi-Termek-2",
          "/nincs-ilyen",
          "/mar-van",
          "rossz cim",
        ],
      },
      "u1",
    );
    assert.equal(r.planHash, plain.planHash);
    const byAsked = new Map(r.inspections.map((i) => [i.asked, i]));
    // van termék webshop-slugjal, a szabály a terv szerint most készül (még nincs a címen)
    assert.deepEqual(byAsked.get("/regi-termek-1")!.products, [
      {
        id: "p1",
        hasWebshopSlug: true,
        plannedDestination: "/hu/termek/uj-termek-1",
      },
    ]);
    assert.equal(byAsked.get("/regi-termek-1")!.rule, null);
    // termék van, webshop-slug nincs: ezért nem készül szabály
    assert.equal(
      byAsked.get("/Regi-Termek-2")!.products[0]!.hasWebshopSlug,
      false,
    );
    // egyetlen termék UNAS-címe sem ez
    assert.deepEqual(byAsked.get("/nincs-ilyen")!.products, []);
    // már áll rajta szabály (eredettel, idővel)
    assert.deepEqual(byAsked.get("/mar-van")!.rule, {
      destination: "/hu/termek/valami",
      reason: "MANUAL",
      isActive: true,
      createdAt: "2026-10-30T09:37:00.000Z",
    });
    // érvénytelen cím: nincs mit keresni
    assert.equal(byAsked.get("rossz cim")!.normalized, null);
  });

  it("apply lenyomat nélkül 400; más lenyomattal 409, és nem ír (csak a zár)", async () => {
    const f = fake(PRODUCTS);
    await assert.rejects(
      service(f).run({ apply: true }, "u1"),
      BadRequestException,
    );
    await assert.rejects(
      service(f).run({ apply: true, planHash: "0".repeat(64) }, "u1"),
      ConflictException,
    );
    assert.deepEqual(f.writes, ["lock"]);
  });

  it("apply a szárazfutás lenyomatával: zár alatt ír, AuditLogot hagy, és a szabály a tervezett cél", async () => {
    const f = fake(PRODUCTS);
    const dry = await service(f).run({}, "u1");
    const r = await service(f).run(
      { apply: true, planHash: dry.planHash },
      "u1",
    );
    assert.equal(r.applied, true);
    assert.deepEqual(f.writes, ["lock", "createMany", "auditLog"]);
    assert.equal(f.created.length, 1);
    assert.equal(
      (f.created[0] as { destinationPath: string }).destinationPath,
      "/hu/termek/uj-termek-1",
    );
    const naplo = f.audit[0] as {
      action: string;
      metadata: { created: number };
    };
    assert.equal(naplo.action, "seo.redirects.product-backfill");
    assert.equal(naplo.metadata.created, 1);
    // a köteg azonosítója és a változás-nyilvántartás: a visszavonás ebből dolgozik
    assert.equal(r.batchId, "audit-1");
    const valtozasok = (
      naplo.metadata as unknown as {
        changes: {
          created: { source: string; destination: string }[];
          updated: unknown[];
        };
      }
    ).changes;
    assert.deepEqual(valtozasok.updated, []);
    assert.equal(valtozasok.created.length, 1);
    assert.equal(valtozasok.created[0]!.destination, "/hu/termek/uj-termek-1");
  });

  it("az elutasítást tartalmazó terv nem íródik (422)", async () => {
    // két termék ugyanarra a régi címre más-más kis/nagybetűvel: kisbetűs ütközés, a terv elutasítja
    const f = fake([
      { id: "p1", unasUrl: "/Ugyanaz", slug: "a-termek" },
      { id: "p2", unasUrl: "/ugyanaz", slug: "b-termek" },
    ]);
    const dry = await service(f).run({}, "u1");
    assert.equal(dry.report.refused.length, 1);
    assert.equal(dry.report.refused[0]!.kind, "case-collision");
    await assert.rejects(
      service(f).run({ apply: true, planHash: dry.planHash }, "u1"),
      UnprocessableEntityException,
    );
    assert.equal(f.writes.includes("createMany"), false);
  });

  /*
    A NEM VETÍTETT TERMÉK TARTALÉKA (acrobot 72720, B): a `medusaCategories` lista megadásával a nem eladható (Inquire / base 3) termék régi címe az
    elsődleges kategória kirakat-oldalára mutat. MI PIROSIT: ha a lista nélkül változna a terv; ha a lista a lenyomatba nem számítana (az apply más listával
    átmenne); ha a kategória a név- és szülő-útvonal helyett máshogy párosulna; ha az írás nem a kategória-oldalt írná.
  */
  describe("a nem vetített termék tartaléka", () => {
    const CATS = [
      { id: "k1", name: "Eledelek", parentId: null },
      { id: "k2", name: "Haleledelek", parentId: "k1" },
    ];
    const MEDUSA = [
      { handle: "eledelek", name: "Eledelek", parent: null },
      { handle: "haleledelek", name: "Haleledelek", parent: "eledelek" },
    ];
    const TERMEKEK: FakeProduct[] = [
      {
        id: "p1",
        unasUrl: "/Eheim-Skim",
        slug: "eheim-skim",
        sellable: false,
        categoryId: "k2",
      },
      {
        id: "p2",
        unasUrl: "/Normal",
        slug: "normal",
        sellable: true,
        categoryId: "k2",
      },
    ];

    it("lista nélkül a régi terv (mindkettő termékoldalra), listával a nem vetített a kategóriára", async () => {
      const regi = await service(fake(TERMEKEK, [], CATS)).run({}, "u1");
      assert.equal(regi.report.categoryFallback, 0);
      const uj = await service(fake(TERMEKEK, [], CATS)).run(
        { medusaCategories: MEDUSA },
        "u1",
      );
      assert.equal(uj.report.categoryFallback, 1);
      assert.notEqual(uj.planHash, regi.planHash);
    });

    it("az írás a lenyomattal ÉS ugyanazzal a listával megy, és a kategória-oldalt írja; lista nélkül 409", async () => {
      const f = fake(TERMEKEK, [], CATS);
      const dry = await service(f).run({ medusaCategories: MEDUSA }, "u1");
      await assert.rejects(
        service(f).run({ apply: true, planHash: dry.planHash }, "u1"),
        ConflictException,
      );
      const r = await service(f).run(
        { apply: true, planHash: dry.planHash, medusaCategories: MEDUSA },
        "u1",
      );
      assert.equal(r.applied, true);
      const celok = (
        f.created as { sourcePath: string; destinationPath: string }[]
      )
        .map((x) => `${x.sourcePath} -> ${x.destinationPath}`)
        .sort();
      assert.deepEqual(celok, [
        "/Eheim-Skim -> /hu/categories/haleledelek",
        "/Normal -> /hu/termek/normal",
      ]);
    });

    /*
      A MEGLÉVŐ SZABÁLY AZ ADATBÁZISBÓL (a betöltő leképezése): a "saját szabály" feltétel az `entityId`-t olvassa, tehát a betöltőnek át kell adnia. MI PIROSIT: ha a betöltő az `entityId`-t / `entityType`-ot
      nem képezi le (a saját szabály sosem "saját", a termék régi címe konfliktus marad, a tartalék sosem lép életbe: ezt mérte a stage szárazfutás, 415 konfliktus, 0 tartalék); ha egy MÁS termék szabálya vagy
      egy kézi szabály is átíródna.
    */
    it("a termék SAJÁT korábbi szabálya (UNAS_PRODUCT, ugyanaz az entityId, a termékoldalra) átíródik a kategóriára; más termék vagy kézi szabálya konfliktus marad", async () => {
      const szabaly = (
        id: string,
        sourcePath: string,
        extra: { reason?: string; entityId?: string | null } = {},
      ) => ({
        id,
        sourcePath,
        destinationPath: `/hu/termek/${sourcePath.slice(1).toLowerCase()}`,
        isActive: true,
        reason: extra.reason ?? "UNAS_PRODUCT",
        createdAt: new Date("2026-10-08T00:00:00Z"),
        entityType: "PRODUCT",
        entityId: extra.entityId === undefined ? "pX" : extra.entityId,
      });
      const termekek: FakeProduct[] = ["p1", "p2", "p3"].map((id, i) => ({
        id,
        unasUrl: `/Eheim-${i + 1}`,
        slug: `eheim-${i + 1}`,
        sellable: false,
        categoryId: "k2",
      }));
      const f = fake(
        termekek,
        [
          szabaly("r1", "/Eheim-1", { entityId: "p1" }),
          szabaly("r2", "/Eheim-2", { entityId: "masik-termek" }),
          szabaly("r3", "/Eheim-3", { reason: "MANUAL", entityId: "p3" }),
        ],
        CATS,
      );
      const r = await service(f).run({ medusaCategories: MEDUSA }, "u1");
      assert.equal(r.report.categoryFallback, 1);
      assert.deepEqual(r.report.conflicts.map((c) => c.productId).sort(), [
        "p2",
        "p3",
      ]);
    });

    /*
      A VÉGLEGESEN MEGSZŰNTNEK JELÖLT TERMÉKET A TARTALÉK NEM ÍRJA ÁT (acrobot 73022): a kifutás-szabály (V4.2: a "nem kapható" lap, vagy a helyettesítő / kategória 301-e kiküldéskor) dönt róla, és a tartalék
      ezt felülírná. MI PIROSIT: ha a betöltő a jelölőt nem olvassa (a jelölt termék is kategóriára menne); ha a jelölő a nem jelölt termékeket is kizárná; ha a kihagyás nem látszana a jelentésben; ha a kihagyott
      termék a "kategória nélküli" listába is bekerülne.
    */
    it("a megszűntnek jelölt nem vetített termék a termékoldalon marad (a tartalék kihagyja, a jelentés számolja); a jelöletlen társa kategóriára megy", async () => {
      const termekek: FakeProduct[] = [
        {
          id: "p1",
          unasUrl: "/Kifutott",
          slug: "kifutott",
          sellable: false,
          categoryId: "k2",
          discontinued: true,
        },
        {
          id: "p2",
          unasUrl: "/Jelolet-Nelkuli",
          slug: "jeloletlen",
          sellable: false,
          categoryId: "k2",
        },
      ];
      const f = fake(termekek, [], CATS);
      const dry = await service(f).run({ medusaCategories: MEDUSA }, "u1");
      assert.equal(dry.report.categoryFallback, 1);
      assert.equal(dry.report.fallbackSkippedDiscontinued, 1);
      assert.deepEqual(dry.report.fallbackWithoutCategory, []);
      await service(f).run(
        { apply: true, planHash: dry.planHash, medusaCategories: MEDUSA },
        "u1",
      );
      assert.deepEqual(
        (f.created as { sourcePath: string; destinationPath: string }[])
          .map((x) => `${x.sourcePath} -> ${x.destinationPath}`)
          .sort(),
        [
          "/Jelolet-Nelkuli -> /hu/categories/haleledelek",
          "/Kifutott -> /hu/termek/kifutott",
        ],
      );
    });

    /*
      A MEDUSA-KÖTÉSŰ NEM ELADHATÓ TERMÉK LAPJA MARAD (acrobot 73026, 2a): a vetítés kivitte (piszkozat / "Már nem kapható" lap, V4.2), tehát van lapja; a tartalék csak ott kell, ahol ma nincs lap. MI PIROSIT: ha a betöltő
      a kötést nem olvassa (a lapos termék is kategóriára menne); ha a kötés a kötetlen termékeket is kizárná; ha a kihagyás nem látszana a jelentésben.
    */
    it("a Medusa-kötésű nem vetített termék a termékoldalon marad (a lapja a Már nem kapható lap), a kötés nélküli kategóriára megy; a jelentés számolja", async () => {
      const termekek: FakeProduct[] = [
        {
          id: "p1",
          unasUrl: "/Van-Lapja",
          slug: "van-lapja",
          sellable: false,
          categoryId: "k2",
          linked: true,
        },
        {
          id: "p2",
          unasUrl: "/Nincs-Lapja",
          slug: "nincs-lapja",
          sellable: false,
          categoryId: "k2",
        },
      ];
      const f = fake(termekek, [], CATS);
      const dry = await service(f).run({ medusaCategories: MEDUSA }, "u1");
      assert.equal(dry.report.categoryFallback, 1);
      assert.equal(dry.report.fallbackSkippedLinked, 1);
      assert.equal(dry.report.fallbackSkippedDiscontinued, 0);
      await service(f).run(
        { apply: true, planHash: dry.planHash, medusaCategories: MEDUSA },
        "u1",
      );
      assert.deepEqual(
        (f.created as { sourcePath: string; destinationPath: string }[])
          .map((x) => `${x.sourcePath} -> ${x.destinationPath}`)
          .sort(),
        [
          "/Nincs-Lapja -> /hu/categories/haleledelek",
          "/Van-Lapja -> /hu/termek/van-lapja",
        ],
      );
    });

    it("a kategória, ami a kirakaton nem párosítható, a jelentésben látszik", async () => {
      const r = await service(fake(TERMEKEK, [], CATS)).run(
        {
          medusaCategories: [
            { handle: "eledelek", name: "Eledelek", parent: null },
          ],
        },
        "u1",
      );
      assert.deepEqual(r.report.fallbackWithoutCategory, ["p1"]);
    });
  });
});
