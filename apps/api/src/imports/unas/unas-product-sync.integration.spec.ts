import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { nincsMaradek } from "../../common/takaritas-leltar.js";

import { ConflictException } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { UnasApiCategory, UnasApiProduct } from "@acropora/types";

import { ProductRepository } from "../../products/product.repository.js";

import type { UnasApiClient } from "./unas-api.client.js";
import { UnasProductCanonicalizer } from "./unas-product-canonicalizer.js";
import { UnasProductSyncDiffEngine } from "./unas-product-sync-diff.engine.js";
import { UnasProductSyncRepository } from "./unas-product-sync.repository.js";
import { UnasProductSyncService } from "./unas-product-sync.service.js";
import { UnasWebshopSellableReconciler } from "./unas-webshop-sellable-reconcile.js";
import { integrationDatabaseGate } from "../../common/integration-database.js";

// This suite writes and deletes rows, so it runs only against a database named
// for testing; see integrationDatabaseGate.
const gate = integrationDatabaseGate(process.env);
const enabled = gate.mode !== "skip";

const product = (
  sku: string,
  overrides: {
    externalId?: string;
    name?: string;
    description?: string;
    primaryCategoryExternalId?: string;
    similarProducts?: UnasApiProduct["similarProducts"];
    accessoryProducts?: UnasApiProduct["accessoryProducts"];
  } = {},
): UnasApiProduct => ({
  externalId: overrides.externalId ?? "159850145",
  sku,
  name: overrides.name ?? "Integration Reef Pump",
  state: "live",
  externalStatus: "1",
  sourceCreatedAt: "2026-07-20T08:00:00.000Z",
  sourceUpdatedAt: "2026-07-20T09:00:00.000Z",
  descriptionShort: overrides.description ?? "Integration fixture",
  descriptionLong: null,
  descriptionShortIsHtml: false,
  descriptionLongIsHtml: null,
  unit: "db",
  secondaryUnit: "karton",
  secondaryUnitFactor: "12",
  manufacturerPartNumber: "INT-MPN-1",
  brandName: null,
  vatRate: "27",
  netPrice: "1000",
  grossPrice: "1270",
  saleNetPrice: null,
  saleGrossPrice: null,
  saleStartsAt: null,
  saleEndsAt: null,
  priceDisplay: "normal",
  minimumOrderQuantity: "1",
  maximumOrderQuantity: null,
  lowStockThreshold: "2",
  orderQuantityStep: "1",
  backorderAllowed: true,
  variantStockEnabled: false,
  reportedStock: "7.5",
  variantStocks: [],
  isPackageProduct: false,
  packageComponents: [],
  similarProducts: overrides.similarProducts ?? [],
  similarProductsSkipped: 0,
  accessoryProducts: overrides.accessoryProducts ?? [],
  accessoryProductsSkipped: 0,
  productUrl: "https://example.test/integration-pump",
  sefUrl: "integration-pump",
  manufacturerUrl: null,
  primaryCategoryExternalId: overrides.primaryCategoryExternalId ?? "10",
  alternativeCategoryExternalIds: [],
  images: [
    {
      type: "base",
      id: "1",
      sefUrl: "https://example.test/integration-pump.jpg",
      filename: "integration-pump.jpg",
      alt: "Integration pump",
    },
  ],
  parameters: [],
  seo: {
    title: "Integration pump",
    description: null,
    keywords: null,
    robots: null,
  },
  rawPayload: { Id: overrides.externalId ?? "159850145", Sku: sku },
});

const category: UnasApiCategory = {
  externalId: "10",
  name: "Integration pumps",
  state: "live",
  parentExternalId: null,
  sortOrder: 1,
  sourceCreatedAt: "2026-07-20T08:00:00.000Z",
  sourceUpdatedAt: "2026-07-20T09:00:00.000Z",
  rawPayload: { Id: "10", Name: "Integration pumps" },
};

/** A second live category, so a product can be moved from one to another. */
const otherCategory: UnasApiCategory = {
  externalId: "20",
  name: "Integration skimmers",
  state: "live",
  parentExternalId: null,
  sortOrder: 2,
  sourceCreatedAt: "2026-07-20T08:00:00.000Z",
  sourceUpdatedAt: "2026-07-20T09:00:00.000Z",
  rawPayload: { Id: "20", Name: "Integration skimmers" },
};

const deletedParentCategory: UnasApiCategory = {
  externalId: "9",
  name: "Discontinued line",
  state: "deleted",
  parentExternalId: null,
  sortOrder: 0,
  sourceCreatedAt: "2026-07-20T08:00:00.000Z",
  sourceUpdatedAt: "2026-07-20T09:00:00.000Z",
  rawPayload: { Id: "9", Name: "Discontinued line" },
};

const liveChildOfDeletedParent: UnasApiCategory = {
  externalId: "11",
  name: "Integration pumps (sub)",
  state: "live",
  parentExternalId: "9",
  sortOrder: 1,
  sourceCreatedAt: "2026-07-20T08:00:00.000Z",
  sourceUpdatedAt: "2026-07-20T09:00:00.000Z",
  rawPayload: { Id: "11", Name: "Integration pumps (sub)" },
};

/**
 * A SUITE INDULASA. A futas-tablanak nincs megkulonbozteto mezoje, tehat az
 * IDO a hatokore: ami ez utan keletkezett, az ezé a suite-é.
 */
const SUITE_KEZDET = new Date();

/**
 * A TAKARITAS A SAJAT SORAIRA SZUR, ES 2026-09-15 ELOTT NEM TETTE.
 *
 * Harom hivas allt itt argumentum nelkul (`unasProductSyncRun`, `product`,
 * `category`), vagyis a TELJES tablat uritette. A `Category` es a `Product`
 * seedelt referencia-sorai is elmentek: a sor-pillanatkep (verify job
 * 104337824776) ezert mutatott `Category -5`-ot.
 *
 * AMI NEM KOCKAZAT, es mondjuk is ki: az `integrationDatabaseGate` miatt ez CSAK
 * `_test` vagy `_ci` vegu adatbazison fut. Eles adat nem forgott kockan; a kar
 * hataron belul volt, egyik suite a masik adatat vitte el.
 *
 * ES A SZUKITES NEM NEV SZERINT MEGY, hanem a KULSO HIVATKOZASOKON at. A
 * `Category` modellen nincs kulso azonosito: a UNAS-kotest az
 * `ExternalReference` (system UNAS) tartja. Ezert kell a hivatkozasokat ELOSZOR
 * kiolvasni, es csak azutan torolni -- kulonben a torlesuk elvagja az egyetlen
 * szalat, ami megmondja, mely sorok a mieink. Ugyanaz az alak, mint a
 * matrica-kotegnel (`AssetLabel.batchId` SetNull).
 *
 * A fixtura-neveket SZANDEKOSAN nem irtam at: a "Discontinued line" kategoriara
 * allitas epul (a szulo neve), es egy elotag-atnevezes azt is elmozditana.
 */
async function cleanup() {
  await prisma.auditLog.deleteMany({
    where: { entityType: "ProductExtension" },
  });
  await prisma.domainEvent.deleteMany({
    where: { correlationId: { not: null } },
  });
  await prisma.integrationCursor.deleteMany({
    where: { provider: "UNAS", stream: { in: ["PRODUCTS", "STOCKS"] } },
  });
  // `createdAt` ES NEM `startedAt`: az utobbi NULLAZHATO, tehat egy el sem
  // indult futas kimaradna a szuresbol, es csendben bent maradna. A `createdAt`
  // kotelezo, `@default(now())`.
  await prisma.unasProductSyncRun.deleteMany({
    where: { createdAt: { gte: SUITE_KEZDET } },
  });

  const hivatkozasok = await prisma.externalReference.findMany({
    where: { system: "UNAS", entityType: { in: ["Product", "Category"] } },
    select: { entityType: true, entityId: true },
  });
  const termekIdk = hivatkozasok
    .filter((sor) => sor.entityType === "Product")
    .map((sor) => sor.entityId);
  const kategoriaIdk = hivatkozasok
    .filter((sor) => sor.entityType === "Category")
    .map((sor) => sor.entityId);

  /**
   * A SAJAT TERMEKEINK ESEMENYEI, AZONOSITO SZERINT -- MERT A FENTI
   * `correlationId` SZURO SZERKEZETILEG NEM LATJA OKET.
   *
   * MERVE, NEM KOVETKEZTETVE (verify run 34981069257, a CI adatbazisan, a
   * futas elotti es utani azonosito-halmaz kulonbsegebol): harom
   * `product.catalog-authority.transferred` sor maradt bent, mindharom
   * `correlationId` ES `actorUserId` nelkul. A suite pontosan HAROMSZOR hivja
   * a `takeCatalogAuthority`-t, mindannyiszor aktor nelkul, es az a fuggveny
   * nem ad `correlationId`-t -- tehat a `{ correlationId: { not: null } }`
   * feltetel nem "kihagyta" oket, hanem nem is illeszkedhetett rajuk.
   *
   * A TERMEK-AZONOSITOKAT NEM KEZZEL SOROLOM: ugyanaz a `termekIdk`, amibol a
   * termekek torlese is megy. Egy kezzel irt lista pontosan a KOVETKEZO
   * esemenyt hagyna ki -- azt, amiert ez a sor letezik.
   *
   * ES A TORLES ELOBB VAN, MINT A TERMEKEKE: a `DomainEvent.aggregateId` sima
   * szoveg, nem kulso kulcs. Ha a termekek elobb mennek el, az esemenyek
   * ottmaradnak, es semmi nem mondja meg tobbe, melyek voltak a mieink.
   */
  if (termekIdk.length > 0)
    await prisma.domainEvent.deleteMany({
      where: { aggregateType: "Product", aggregateId: { in: termekIdk } },
    });

  await prisma.externalReference.deleteMany({ where: { system: "UNAS" } });
  // a component cannot be deleted while a package names it
  await prisma.productPackageComponent.deleteMany({
    where: { packageProductId: { in: termekIdk } },
  });
  if (termekIdk.length > 0)
    await prisma.product.deleteMany({ where: { id: { in: termekIdk } } });
  if (kategoriaIdk.length > 0)
    await prisma.category.deleteMany({ where: { id: { in: kategoriaIdk } } });
}

describe("UNAS Product Sync database integration", { skip: !enabled }, () => {
  let liveProducts = [product("INTEGRATION-SKU-1")];
  let deletedProducts: UnasApiProduct[] = [];
  let categoryPage: UnasApiCategory[] = [category];
  const api = {
    getCategoryPage: async (_token: string, request: { limitStart: number }) =>
      request.limitStart === 0 ? categoryPage : [],
    getProductPage: async (
      _token: string,
      request: { limitStart: number; state?: "live" | "deleted" },
    ) => {
      if (request.limitStart !== 0) return [];
      return request.state === "deleted" ? deletedProducts : liveProducts;
    },
    getStockPage: async () => [],
  } as unknown as UnasApiClient;
  const repository = new UnasProductSyncRepository();
  const service = new UnasProductSyncService(
    api,
    new UnasProductCanonicalizer(),
    new UnasProductSyncDiffEngine(),
    repository,
  );

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await cleanup();
  });

  after(async () => {
    await cleanup();
    /**
     * ES A TAKARITAS EREDMENYET MEG IS MERJUK.
     *
     * A HAROM SZAMLALO UGYANAZT A SZUROT NEZI, MINT A TORLESE -- itt nincs
     * masodik tengely: a suite sorait nem elotag azonositja, hanem az IDO
     * (`SUITE_KEZDET`), a kulso hivatkozas rendszere, es a termek-azonositok.
     * Ezek tehat egy ELMARADT vagy elhasalt torlest fognak meg, nem egy elirt
     * szurot, es jobb ezt kimondani, mint tobbet allitani roluk.
     *
     * A `DomainEvent` SORA KULON INDOKOT ERDEMEL. Ebbol a suite-bol maradt
     * bent harom `product.catalog-authority.transferred` sor (verify run
     * 34981069257, a CI adatbazisan megnevezve): a `takeCatalogAuthority`
     * harom hivasa aktor nelkul megy, es az a fuggveny nem ad
     * `correlationId`-t, tehat a takaritas `correlationId` szerinti aga
     * SZERKEZETILEG nem is illeszkedhetett rajuk. A javitas ota a termekek
     * azonositoja szerint is torlunk; ez a szamlalo az, ami szolni fog, ha
     * valaha megint keletkezik olyan esemeny, amit egyik ag sem lat.
     *
     * A `Product` ES A `Category` nem kap szamlalot: azokat a kulso
     * hivatkozasokon AT azonositjuk, tehat egy hivatkozas nelkul letrejott sort
     * ugyanugy nem latna a szamlalo, ahogy a torles sem. Egy szamlalo, ami
     * ugyanott vak, ahol a torles, nem ellenorzes, hanem diszlet.
     */
    nincsMaradek([
      {
        nev: "a suite futasai bent maradtak a takaritas utan",
        darab: await prisma.unasProductSyncRun.count({
          where: { createdAt: { gte: SUITE_KEZDET } },
        }),
      },
      {
        nev: "a suite esemenyei bent maradtak a takaritas utan",
        darab: await prisma.domainEvent.count({
          where: { createdAt: { gte: SUITE_KEZDET } },
        }),
      },
      {
        nev: "UNAS kulso hivatkozasok maradtak bent a takaritas utan",
        darab: await prisma.externalReference.count({
          where: { system: "UNAS" },
        }),
      },
    ]);
    await prisma.$disconnect();
  });

  it("creates a mirror, preserves extension and never writes inventory", async () => {
    const first = await service.runIncremental(
      "integration-token",
      new Date("2026-07-20T10:00:00.000Z"),
      100,
    );
    assert.equal(first.counts.CREATE, 1);
    const variant = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "INTEGRATION-SKU-1" },
      include: { product: { include: { unasSnapshot: true } } },
    });
    assert.equal(variant.product.origin, "UNAS");
    assert.equal(variant.product.catalogAuthority, "UNAS");
    assert.equal(variant.product.mirrorSource, "UNAS");
    assert.equal(variant.product.mirrorState, "ACTIVE");
    assert.equal(
      variant.product.unasSnapshot?.reportedStock?.toString(),
      "7.5",
    );
    // a szállítási jelzők (a82ed229): a szinkron létrehozza a sort, a UNAS
    // felülírás nélküli terméke korlátozás nélküli, minden jelző UNAS forrású
    const szallitas = await prisma.productShippingProfile.findUniqueOrThrow({
      where: { productId: variant.productId },
    });
    assert.deepEqual(
      [
        szallitas.pickupOnly,
        szallitas.foxpostForbidden,
        szallitas.isHeavy,
        szallitas.pickupOnlySource,
        szallitas.foxpostForbiddenSource,
        szallitas.lockerUnsuitable,
      ],
      [false, false, false, "UNAS", "UNAS", false],
    );
    /**
     * CSAK A SAJÁT KÉT FOLYAMA, nem az egész tábla.
     *
     * A kurzor-tábla KÖZÖS: ugyanide ír a rendelés-szinkron is (`ORDERS`).
     * Amíg a szűrő csak a szolgáltatóra szólt, ez az állítás a MÁSIK suite
     * nyomát is beleszámolta, és attól bukott el -- nem a mért viselkedéstől.
     *
     * Miért nem látszott soha: a CI mindig FRISS adatbázison indul, ahol nincs
     * idegen sor. Csak az bukik bele, aki helyben, ismételten futtat, tehát
     * pontosan az, aki épp fejleszt. (Mérve 2026-08-26: a suite első futása
     * zöld, a második három bukást adott, és a különbség egyetlen `ORDERS` sor
     * volt az előző futásból.)
     */
    const cursors = await prisma.integrationCursor.findMany({
      where: { provider: "UNAS", stream: { in: ["PRODUCTS", "STOCKS"] } },
      select: { stream: true, lastSuccessfulWindowEnd: true },
      orderBy: { stream: "asc" },
    });
    assert.deepEqual(
      cursors.map((cursor) => ({
        stream: cursor.stream,
        lastSuccessfulWindowEnd:
          cursor.lastSuccessfulWindowEnd?.toISOString() ?? null,
      })),
      [
        {
          stream: "PRODUCTS",
          lastSuccessfulWindowEnd: "2026-07-20T10:00:00.000Z",
        },
        {
          stream: "STOCKS",
          lastSuccessfulWindowEnd: "2026-07-20T10:00:00.000Z",
        },
      ],
    );
    await prisma.productExtension.create({
      data: {
        variantId: variant.id,
        defaultPurchaseCurrency: "EUR",
        reorderPoint: "3",
      },
    });

    const eventCount = await prisma.domainEvent.count();
    const repeated = await service.runIncremental(
      "integration-token",
      new Date("2026-07-20T11:00:00.000Z"),
      100,
    );
    assert.equal(repeated.counts.UNCHANGED, 1);
    assert.equal(await prisma.domainEvent.count(), eventCount);
    assert.equal(await prisma.product.count(), 1);
    assert.equal(await prisma.stockMovement.count(), 0);
    assert.equal(await prisma.stockItem.count(), 0);
  });

  it("updates SKU by stable UNAS ID without replacing Acropora extension", async () => {
    liveProducts = [product("INTEGRATION-SKU-RENAMED")];
    const result = await service.runIncremental(
      "integration-token",
      new Date("2026-07-20T12:00:00.000Z"),
      100,
    );
    assert.equal(result.counts.UPDATE, 1);
    const variant = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "INTEGRATION-SKU-RENAMED" },
      include: { extension: true },
    });
    assert.equal(await prisma.product.count(), 1);
    assert.equal(variant.extension?.defaultPurchaseCurrency, "EUR");
    assert.equal(variant.extension?.reorderPoint?.toString(), "3");
  });

  it("marks an absent full-snapshot product missing and restores it", async () => {
    liveProducts = [];
    await prisma.integrationCursor.deleteMany({
      where: { provider: "UNAS", stream: "PRODUCTS" },
    });
    const missing = await service.runIncremental(
      "integration-token",
      new Date("2026-07-20T13:00:00.000Z"),
      100,
    );
    assert.equal(missing.missingCount, 1);
    assert.equal(
      (await prisma.product.findFirstOrThrow()).mirrorState,
      "MISSING",
    );

    liveProducts = [product("INTEGRATION-SKU-RENAMED")];
    const restored = await service.runIncremental(
      "integration-token",
      new Date("2026-07-20T14:00:00.000Z"),
      100,
    );
    assert.equal(restored.counts.UPDATE, 1);
    const productRecord = await prisma.product.findFirstOrThrow();
    assert.equal(productRecord.mirrorState, "ACTIVE");
    assert.equal(productRecord.missingSince, null);
    assert.equal(await prisma.productExtension.count(), 1);
  });

  it("materializes a deleted parent category so a live child can resolve its parentId", async () => {
    categoryPage = [category, deletedParentCategory, liveChildOfDeletedParent];
    await prisma.integrationCursor.deleteMany({
      where: { provider: "UNAS", stream: "PRODUCTS" },
    });

    await assert.doesNotReject(
      service.runIncremental(
        "integration-token",
        new Date("2026-07-20T16:00:00.000Z"),
        100,
      ),
    );

    const parentReference = await prisma.externalReference.findUniqueOrThrow({
      where: {
        system_entityType_externalId: {
          system: "UNAS",
          entityType: "Category",
          externalId: "9",
        },
      },
    });
    const childReference = await prisma.externalReference.findUniqueOrThrow({
      where: {
        system_entityType_externalId: {
          system: "UNAS",
          entityType: "Category",
          externalId: "11",
        },
      },
    });
    const child = await prisma.category.findUniqueOrThrow({
      where: { id: childReference.entityId },
    });
    assert.equal(child.parentId, parentReference.entityId);
    const parent = await prisma.category.findUniqueOrThrow({
      where: { id: parentReference.entityId },
    });
    assert.equal(parent.name, "Discontinued line");
  });

  it("retires the aggregate variant and materializes each UNAS stock combination", async () => {
    liveProducts = [
      {
        ...product("RF-BLUEM"),
        variantStockEnabled: true,
        reportedStock: null,
        variantStocks: [
          {
            values: [{ name: "Szín", value: "Fekete" }],
            reportedStock: "2",
            extraGrossPrice: null,
          },
          {
            values: [{ name: "Szín", value: "Fehér" }],
            reportedStock: "3",
            /**
             * A KET VALTOZAT KULONBOZIK A FELARBAN, ES EZ SZANDEKOS: egy
             * fixtura, amiben mindket ertek `null`, a tarolast is
             * atengedne, ha a mezo sehova nem kerulne be.
             */
            extraGrossPrice: "150",
          },
        ],
      },
    ];
    await prisma.integrationCursor.deleteMany({
      where: { provider: "UNAS", stream: "PRODUCTS" },
    });

    await service.runIncremental(
      "integration-token",
      new Date("2026-07-20T17:00:00.000Z"),
      100,
    );

    const variants = await prisma.productVariant.findMany({
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
    });
    const active = variants.filter((variant) => variant.isActive);
    assert.equal(active.length, 2);
    assert.deepEqual(
      active.map((variant) => ({
        baseSku: variant.unasBaseSku,
        reported: variant.unasReportedStock?.toString(),
        extra: variant.unasVariantExtraGrossPrice?.toString() ?? null,
      })),
      [
        { baseSku: "RF-BLUEM", reported: "3", extra: "150" },
        { baseSku: "RF-BLUEM", reported: "2", extra: null },
      ],
    );
    assert.equal(
      variants.some(
        (variant) => !variant.isActive && variant.unasVariantKey === null,
      ),
      true,
    );
  });

  it("rejects a concurrent run with a database-level conflict", async () => {
    const runId = await repository.createRun({
      kind: "INCREMENTAL",
      windowStart: new Date("2026-07-20T14:00:00.000Z"),
      windowEnd: new Date("2026-07-20T15:00:00.000Z"),
    });
    await assert.rejects(
      service.runIncremental(
        "integration-token",
        new Date("2026-07-20T15:00:00.000Z"),
        100,
      ),
      ConflictException,
    );
    await repository.markFailed(runId, "INTEGRATION_TEST_CLEANUP");
  });

  /**
   * The first controlled authority handover, measured end to end.
   *
   * The proof has to be capable of failing, so both products travel in the
   * SAME batch and the same sync run: one still owned by the webshop, one
   * taken over by us. If the skip stopped working, the taken-over product's
   * name and description would come back overwritten and this test would go
   * red. If the skip were too broad, the webshop-owned product would stop
   * updating and the UPDATE count would drop - which is why both halves are
   * asserted, not just the one the feature is named after.
   *
   * `name` and `description` are the fields under test because they are the
   * first ones whose ownership moves to Acropora OS. Stock and pricing are
   * deliberately untouched here: they are separate domains, and this batch
   * carries no stock rows at all.
   */
  it("keeps the webshop out of a product we took over, in a mixed batch", async () => {
    await cleanup();
    deletedProducts = [];
    categoryPage = [category];

    const ours = () =>
      product("AUTHORITY-OURS", {
        externalId: "900001",
        name: "Acropora névvel",
        description: "Acropora leírással",
      });
    const theirs = () =>
      product("AUTHORITY-THEIRS", {
        externalId: "900002",
        name: "UNAS névvel",
        description: "UNAS leírással",
      });

    liveProducts = [ours(), theirs()];
    const created = await service.runIncremental(
      "integration-token",
      new Date("2026-07-21T10:00:00.000Z"),
      100,
    );
    assert.equal(created.counts.CREATE, 2);
    assert.equal(created.skippedCount, 0);

    // The handover goes through the same operation the screen calls, so this
    // measures the shipped path and not a hand-written UPDATE.
    const takenOver = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "AUTHORITY-OURS" },
      select: { productId: true },
    });
    const transfer = await new ProductRepository().takeCatalogAuthority(
      takenOver.productId,
      undefined,
    );
    assert.equal(transfer.changed, true);
    assert.equal(transfer.product.catalogAuthority, "ACROPORA");

    // THE OWN PRICE'S HISTORY STARTS WITH THE COPY (T4.1-D2): one OWN row per variant whose
    // price the takeover copied, with the variant's id, written in the takeover's transaction.
    // The fixture's mirror carries a list price, so the copy happens and this is not vacuous.
    const copied = await prisma.productVariant.findMany({
      where: {
        productId: takenOver.productId,
        sellingGrossPrice: { not: null },
      },
      select: { id: true },
    });
    assert.ok(
      copied.length > 0,
      "the takeover copied no price: the check below would be vacuous",
    );
    const ownRows = await prisma.productPriceHistory.findMany({
      where: { productId: takenOver.productId, source: "OWN" },
      select: { variantId: true, grossPrice: true, currency: true },
    });
    assert.deepEqual(
      ownRows.map((r) => r.variantId).sort(),
      copied.map((v) => v.id).sort(),
    );
    for (const row of ownRows) {
      assert.equal(row.currency, "HUF");
      assert.ok(row.grossPrice !== null);
    }

    // Somebody edits the name and the description on OUR side. Nothing in
    // the sync knows about this; the webshop keeps sending its own values.
    await prisma.product.update({
      where: { id: takenOver.productId },
      data: {
        name: "Kézzel javított név",
        description: "Kézzel javított leírás",
      },
    });

    liveProducts = [
      product("AUTHORITY-OURS", {
        externalId: "900001",
        name: "UNAS felülírná",
        description: "UNAS leírása felülírná",
      }),
      product("AUTHORITY-THEIRS", {
        externalId: "900002",
        name: "UNAS új neve",
        description: "UNAS új leírása",
      }),
    ];

    const second = await service.runIncremental(
      "integration-token",
      new Date("2026-07-21T11:00:00.000Z"),
      100,
    );

    // One product was written, one was left alone, and the run says so.
    assert.equal(second.counts.UPDATE, 1);
    assert.equal(second.skippedCount, 1);

    const kept = await prisma.product.findUniqueOrThrow({
      where: { id: takenOver.productId },
      select: { name: true, description: true, catalogAuthority: true },
    });
    assert.equal(kept.name, "Kézzel javított név");
    assert.equal(kept.description, "Kézzel javított leírás");
    assert.equal(kept.catalogAuthority, "ACROPORA");

    const stillTheirs = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "AUTHORITY-THEIRS" },
      select: {
        product: {
          select: { name: true, description: true, catalogAuthority: true },
        },
      },
    });
    assert.equal(stillTheirs.product.name, "UNAS új neve");
    assert.equal(stillTheirs.product.description, "UNAS új leírása");
    assert.equal(stillTheirs.product.catalogAuthority, "UNAS");

    // The run row carries the same number, so the evidence survives the
    // process that produced it.
    const run = await prisma.unasProductSyncRun.findUniqueOrThrow({
      where: { id: second.runId },
      select: {
        skippedCount: true,
        skippedSourceChangedCount: true,
        updatedCount: true,
      },
    });
    assert.equal(run.skippedCount, 1);
    assert.equal(run.updatedCount, 1);

    /**
     * A KIHAGYÁS ÖNMAGÁBAN NEM MOND SEMMIT, EZ A SZÁM IGEN.
     *
     * Itt a webshop MEGVÁLTOZTATTA a mi termékünk nevét és leírását, és a
     * változás nem jött át. Ez az elavulás pillanata, és ez az egyetlen szám,
     * ami erről tud: a `skippedCount` ugyanennyi lenne akkor is, ha a boltban
     * hozzá sem nyúltak volna.
     */
    assert.equal(second.skippedSourceChangedCount, 1);
    assert.equal(run.skippedSourceChangedCount, 1);
  });

  /**
   * A KÉT KIHAGYÁS-FAJTA SZÉTVÁLASZTÁSA, MINDKÉT IRÁNYBÓL.
   *
   * Egy szám, ami minden futásnál ugyanaz, nem jelzés, hanem alapzaj. A
   * `skippedCount` pontosan ilyen: az átvett termék MINDEN futásból kimarad,
   * akkor is, ha a boltban hozzá sem nyúltak.
   *
   * Ez a teszt ezért ugyanazon az egy termékan méri mind a két esetet: előbb
   * változatlan forrással (a kihagyás állandó, az esemény nulla), utána
   * megváltoztatott forrással (a kihagyás ugyanannyi, az esemény egy). Ha
   * valaki egyszer összevonja a két számot, ez a sor pirosodik.
   */
  it("separates a skip that changed nothing from a skip that lost a change", async () => {
    await cleanup();
    deletedProducts = [];
    categoryPage = [category];

    const ours = () =>
      product("DRIFT-OURS", {
        externalId: "910001",
        name: "Eredeti név",
        description: "Eredeti leírás",
      });

    liveProducts = [ours()];
    await service.runIncremental(
      "integration-token",
      new Date("2026-07-22T10:00:00.000Z"),
      100,
    );

    const taken = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "DRIFT-OURS" },
      select: { productId: true },
    });
    await new ProductRepository().takeCatalogAuthority(
      taken.productId,
      undefined,
    );

    // ELSŐ eset: a bolt NEM nyúlt hozzá. Kihagyjuk, de nincs mit elmulasztani.
    liveProducts = [ours()];
    const quiet = await service.runIncremental(
      "integration-token",
      new Date("2026-07-22T11:00:00.000Z"),
      100,
    );
    assert.equal(quiet.skippedCount, 1);
    assert.equal(quiet.skippedSourceChangedCount, 0);

    // MÁSODIK eset: ugyanaz a termék, ugyanaz a kihagyás - de a boltban
    // átírták. A `skippedCount` nem mozdul, az esemény-szám igen.
    liveProducts = [
      product("DRIFT-OURS", {
        externalId: "910001",
        name: "A boltban átírt név",
        description: "A boltban átírt leírás",
      }),
    ];
    const drifted = await service.runIncremental(
      "integration-token",
      new Date("2026-07-22T12:00:00.000Z"),
      100,
    );
    assert.equal(drifted.skippedCount, quiet.skippedCount);
    assert.equal(drifted.skippedSourceChangedCount, 1);

    // És a futás sora is ezt hordozza, nem csak a válasz.
    const row = await prisma.unasProductSyncRun.findUniqueOrThrow({
      where: { id: drifted.runId },
      select: { skippedCount: true, skippedSourceChangedCount: true },
    });
    assert.equal(row.skippedCount, 1);
    assert.equal(row.skippedSourceChangedCount, 1);
  });

  /**
   * The category follows the same owner as the name and the description.
   *
   * It is worth its own test because the sync writes it by a DIFFERENT route:
   * the name and the description go in with the product row itself, while the
   * category is written afterwards, in two more statements - the `ProductCategory`
   * links are deleted and recreated, and `Product.categoryId` is set separately.
   * Three writes, one owner: if the skip only covered the first one, a taken-over
   * product would keep its name and quietly lose its category.
   *
   * Falsifiable the same way as the previous test: both products travel in one
   * batch and one run, and BOTH halves are asserted. A sync that stopped writing
   * categories altogether would pass a test that only looked at the taken-over
   * product.
   */
  it("leaves the category of a taken-over product alone, and moves the other one", async () => {
    await cleanup();
    deletedProducts = [];
    categoryPage = [category, otherCategory];

    liveProducts = [
      product("CATEGORY-OURS", { externalId: "900011" }),
      product("CATEGORY-THEIRS", { externalId: "900012" }),
    ];
    const created = await service.runIncremental(
      "integration-token",
      new Date("2026-07-22T10:00:00.000Z"),
      100,
    );
    assert.equal(created.counts.CREATE, 2);

    const skimmers = await prisma.category.findFirstOrThrow({
      where: { name: "Integration skimmers" },
      select: { id: true },
    });
    const pumps = await prisma.category.findFirstOrThrow({
      where: { name: "Integration pumps" },
      select: { id: true },
    });

    const ours = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "CATEGORY-OURS" },
      select: { productId: true },
    });
    await new ProductRepository().takeCatalogAuthority(ours.productId);

    // Somebody re-files the product on our side. UNAS knows nothing about it
    // and keeps sending the category it has always sent.
    await prisma.product.update({
      where: { id: ours.productId },
      data: { categoryId: skimmers.id, name: "Kézzel átsorolva" },
    });

    liveProducts = [
      product("CATEGORY-OURS", {
        externalId: "900011",
        name: "UNAS visszasorolná",
        primaryCategoryExternalId: "10",
      }),
      product("CATEGORY-THEIRS", {
        externalId: "900012",
        name: "UNAS átsorolja",
        primaryCategoryExternalId: "20",
      }),
    ];

    const second = await service.runIncremental(
      "integration-token",
      new Date("2026-07-22T11:00:00.000Z"),
      100,
    );
    // The category is asserted BEFORE the counters, deliberately: this test is
    // named after the category, and a counter assertion that trips first would
    // report the wrong thing about the wrong subject.
    const kept = await prisma.product.findUniqueOrThrow({
      where: { id: ours.productId },
      select: { categoryId: true, name: true },
    });
    assert.equal(kept.categoryId, skimmers.id);
    assert.equal(kept.name, "Kézzel átsorolva");

    assert.equal(second.counts.UPDATE, 1);
    assert.equal(second.skippedCount, 1);

    // The UNAS-side link rows are written by their own statements, so they are
    // asserted separately: the taken-over product must still carry the category
    // it was filed under here, and not the one UNAS keeps sending.
    const keptLinks = await prisma.productCategory.findMany({
      where: { productId: ours.productId },
      select: { categoryId: true, isPrimary: true },
    });
    assert.equal(keptLinks.length, 1);
    assert.equal(keptLinks[0]?.categoryId, pumps.id);

    const moved = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "CATEGORY-THEIRS" },
      select: {
        product: { select: { id: true, categoryId: true, name: true } },
      },
    });
    assert.equal(moved.product.categoryId, skimmers.id);
    assert.equal(moved.product.name, "UNAS átsorolja");

    const movedLinks = await prisma.productCategory.findMany({
      where: { productId: moved.product.id },
      select: { categoryId: true, isPrimary: true },
    });
    assert.equal(movedLinks.length, 1);
    assert.equal(movedLinks[0]?.categoryId, skimmers.id);
    assert.equal(movedLinks[0]?.isPrimary, true);
  });

  /**
   * A TORLES ELES AGA. A masik torles-teszt ("marks an absent full-snapshot
   * product missing") a TELJES osszevetest meri, es ahhoz maga torli a
   * kurzort - mert a FULL futas csak kurzor nelkul all elo
   * (`kind: cursor ? "INCREMENTAL" : "FULL"`, egyetlen hely a szolgaltatasban,
   * reset es kezi inditas nelkul). Vagyis egy egyszer felallt rendszerben az
   * az ag SOHA TOBBE nem fut le.
   *
   * Elesben tehat a torlest kizarolag a `state: "deleted"` lehivas hozza, es az
   * az ut eddig NULLA teszttel allt: a deletedProducts minden fixturaban ures
   * volt.
   */
  it("marks a product missing from the deleted-state download alone, on an incremental run", async () => {
    await cleanup();
    categoryPage = [category];
    deletedProducts = [];

    liveProducts = [product("DELETED-STATE-SKU", { externalId: "900021" })];
    const created = await service.runIncremental(
      "integration-token",
      new Date("2026-07-23T10:00:00.000Z"),
      100,
    );
    assert.equal(created.counts.CREATE, 1);
    const mirrored = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "DELETED-STATE-SKU" },
      select: { productId: true },
    });

    /**
     * A KONTROLL, ami nelkul a teszt mast merne, mint a neve.
     *
     * Egy ures `live` lista onmagaban NEM tesz semmit egy inkrementalis
     * futasban - a hianyt csak a teljes osszevetes venne eszre, es az itt nem
     * fut. Enelkul a lepes nelkul nem lehetne megmondani, hogy a lenti MISSING
     * a torles-listatol jott-e, vagy attol, hogy a termek kimaradt a live
     * ablakbol.
     */
    liveProducts = [];
    const quiet = await service.runIncremental(
      "integration-token",
      new Date("2026-07-23T11:00:00.000Z"),
      100,
    );
    assert.equal(quiet.missingCount, 0);
    assert.equal(
      (
        await prisma.product.findUniqueOrThrow({
          where: { id: mirrored.productId },
          select: { mirrorState: true },
        })
      ).mirrorState,
      "ACTIVE",
    );

    // Es most ugyanaz a futas, egyetlen kulonbseggel: a termek megjelenik a
    // torolt allapotu lehivasban.
    deletedProducts = [product("DELETED-STATE-SKU", { externalId: "900021" })];
    const removed = await service.runIncremental(
      "integration-token",
      new Date("2026-07-23T12:00:00.000Z"),
      100,
    );
    assert.equal(removed.missingCount, 1);
    const gone = await prisma.product.findUniqueOrThrow({
      where: { id: mirrored.productId },
      select: { mirrorState: true, missingSince: true },
    });
    assert.equal(gone.mirrorState, "MISSING");
    assert.notEqual(gone.missingSince, null);

    // A torles nyoma esemenykent is megjelenik, kulonben a mirrorState egy
    // nema mezo marad, amirol utolag nem lehet megmondani, mikor es mitol
    // valtozott.
    const event = await prisma.domainEvent.findFirst({
      where: {
        eventType: "unas-product.missing",
        aggregateId: mirrored.productId,
      },
      select: { id: true },
    });
    assert.notEqual(event, null);

    deletedProducts = [];
  });

  /**
   * A CELPONT UGYANABBAN A KOTEGBEN KELETKEZIK. Ez az az eset, amiert a
   * kapcsolat-iras masodik menetben all: a forras irasakor a celpont termek meg
   * nem letezett.
   */
  it("links two products created in the same batch", async () => {
    await cleanup();
    categoryPage = [category];
    deletedProducts = [];

    liveProducts = [
      product("SIMILAR-SOURCE", {
        externalId: "910001",
        similarProducts: [
          { externalId: "910002", sku: "SIMILAR-TARGET", name: "Target" },
        ],
      }),
      product("SIMILAR-TARGET", { externalId: "910002" }),
    ];
    const run = await service.runIncremental(
      "integration-token",
      new Date("2026-07-24T10:00:00.000Z"),
      100,
    );

    assert.equal(run.similarRelationsWritten, 1);
    assert.equal(run.similarReferencesUnresolved, 0);

    /**
     * ES A FUTAS SORA UGYANEZT A KET SZAMOT HORDOZZA.
     *
     * A valasz csak a futas PERCEIBEN letezik; a naplo a kontener indulasakor
     * kezdodik (merve 2026-09-15), tehat egy ujratelepites utan a tegnapi
     * veszteseg mar sehol nincs meg. A masnapi kerdesre ("mennyi veszett el a
     * heten?") EGYEDUL ez a sor tud valaszolni.
     */
    const sor = await prisma.unasProductSyncRun.findUniqueOrThrow({
      where: { id: run.runId },
      select: {
        similarRelationsWritten: true,
        similarReferencesUnresolved: true,
      },
    });
    assert.equal(sor.similarRelationsWritten, 1);
    assert.equal(sor.similarReferencesUnresolved, 0);

    const source = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "SIMILAR-SOURCE" },
      select: { productId: true },
    });
    const target = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "SIMILAR-TARGET" },
      select: { productId: true },
    });
    const relations = await prisma.productRelation.findMany({
      where: { sourceProductId: source.productId, relationType: "SIMILAR" },
      select: { targetProductId: true, sortOrder: true, source: true },
    });
    assert.deepEqual(relations, [
      { targetProductId: target.productId, sortOrder: 0, source: "UNAS" },
    ]);
  });

  /**
   * A KIEGESZITO KAPCSOLAT SAJAT TIPUSSAL ES SAJAT SZAMLALOVAL IRODIK.
   *
   * A forras mezoje `AdditionalProducts`, nem "Accessory" -- a nev a
   * kinyeresnel szamit, itt mar a kanonikus `accessoryProducts` all.
   */
  it("writes accessory relations under their own relation type", async () => {
    await cleanup();
    categoryPage = [category];
    deletedProducts = [];

    liveProducts = [
      product("ACC-SOURCE", {
        externalId: "910101",
        accessoryProducts: [
          { externalId: "910102", sku: "ACC-TARGET", name: "Target" },
        ],
      }),
      product("ACC-TARGET", { externalId: "910102" }),
    ];
    const run = await service.runIncremental(
      "integration-token",
      new Date("2026-07-24T10:00:00.000Z"),
      100,
    );

    assert.equal(run.accessoryRelationsWritten, 1);
    assert.equal(run.accessoryReferencesUnresolved, 0);
    /**
     * ES A HASONLO SZAMLALO NULLA: enelkul az allitas nem tudna megmondani,
     * hogy a kiegeszito ag irt-e, vagy a hasonlo ag irt SIMILAR helyett
     * ACCESSORY-t.
     */
    assert.equal(run.similarRelationsWritten, 0);

    /**
     * ES A SORBAN IS -- MIND A NEGY SZAM, mert a ket ag KULON tud elromlani.
     * 2026-09-08-an a forrasban 13854 kiegeszito kapcsolat allt, az OS-ben
     * nulla, mikozben a hasonlo agon het termek atment.
     */
    const sor = await prisma.unasProductSyncRun.findUniqueOrThrow({
      where: { id: run.runId },
      select: {
        accessoryRelationsWritten: true,
        accessoryReferencesUnresolved: true,
        similarRelationsWritten: true,
      },
    });
    assert.equal(sor.accessoryRelationsWritten, 1);
    assert.equal(sor.accessoryReferencesUnresolved, 0);
    assert.equal(sor.similarRelationsWritten, 0);

    const source = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "ACC-SOURCE" },
      select: { productId: true },
    });
    const target = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "ACC-TARGET" },
      select: { productId: true },
    });
    const relations = await prisma.productRelation.findMany({
      where: { sourceProductId: source.productId },
      select: { targetProductId: true, relationType: true, sortOrder: true },
    });
    assert.deepEqual(relations, [
      {
        targetProductId: target.productId,
        relationType: "ACCESSORY",
        sortOrder: 0,
      },
    ]);
  });

  /**
   * A KET FAJTA EGYMAS MELLETT AL, ES EGYIK IRAS SEM TORLI A MASIKAT.
   *
   * EZ AZ AZ ALLITAS, AMIERT A KET MENET KULON ALL A KODBAN. Egy osszevont
   * ciklus egyetlen `deleteMany` hivast igenyelne `relationType: { in: [...] }`
   * alakban -- es akkor egy hibas felderites a MASIK fajtat is torolne.
   * Semmi nem hibazna: a szamlalo nőne, a kapcsolat eltunne.
   */
  it("keeps similar and accessory relations side by side", async () => {
    await cleanup();
    categoryPage = [category];
    deletedProducts = [];

    liveProducts = [
      product("BOTH-SOURCE", {
        externalId: "910111",
        similarProducts: [
          { externalId: "910112", sku: "BOTH-SIMILAR", name: "Hasonlo" },
        ],
        accessoryProducts: [
          { externalId: "910113", sku: "BOTH-ACCESSORY", name: "Kiegeszito" },
        ],
      }),
      product("BOTH-SIMILAR", { externalId: "910112" }),
      product("BOTH-ACCESSORY", { externalId: "910113" }),
    ];
    const run = await service.runIncremental(
      "integration-token",
      new Date("2026-07-24T10:00:00.000Z"),
      100,
    );

    assert.equal(run.similarRelationsWritten, 1);
    assert.equal(run.accessoryRelationsWritten, 1);

    const source = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "BOTH-SOURCE" },
      select: { productId: true },
    });
    const hasonlo = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "BOTH-SIMILAR" },
      select: { productId: true },
    });
    const kiegeszito = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "BOTH-ACCESSORY" },
      select: { productId: true },
    });
    const relations = await prisma.productRelation.findMany({
      where: { sourceProductId: source.productId },
      select: { targetProductId: true, relationType: true },
      orderBy: { relationType: "asc" },
    });
    assert.deepEqual(relations, [
      { targetProductId: kiegeszito.productId, relationType: "ACCESSORY" },
      { targetProductId: hasonlo.productId, relationType: "SIMILAR" },
    ]);
  });

  /**
   * A CELPONT AZ ELOZO FUTASBOL VAN, ES A MAI KOTEGBEN NINCS BENNE.
   *
   * EZ A TESZT AZERT ALL ITT, MERT EGY KEZENFEKVO ROVIDITES CSENDBEN TORLI A
   * KAPCSOLATOKAT: ha az azonosito-terkep csak a futas termekeibol epulne, egy
   * inkrementalis futasban a celpont ismeretlen lenne, a hivatkozas
   * feloldatlanul maradna -- es mivel az iras torol, mielott ujrair, a meglevo
   * kapcsolat is eltunne. A szamlalo nőne, es az lenne az egyetlen jel.
   */
  it("resolves a target that is not in the incremental batch", async () => {
    await cleanup();
    categoryPage = [category];
    deletedProducts = [];

    liveProducts = [product("SIMILAR-OLD-TARGET", { externalId: "910012" })];
    await service.runIncremental(
      "integration-token",
      new Date("2026-07-24T11:00:00.000Z"),
      100,
    );
    const target = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "SIMILAR-OLD-TARGET" },
      select: { productId: true },
    });

    liveProducts = [
      product("SIMILAR-NEW-SOURCE", {
        externalId: "910011",
        similarProducts: [
          { externalId: "910012", sku: "SIMILAR-OLD-TARGET", name: "Old" },
        ],
      }),
    ];
    const run = await service.runIncremental(
      "integration-token",
      new Date("2026-07-24T12:00:00.000Z"),
      100,
    );

    assert.equal(run.similarRelationsWritten, 1);
    assert.equal(run.similarReferencesUnresolved, 0);
    const source = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "SIMILAR-NEW-SOURCE" },
      select: { productId: true },
    });
    assert.deepEqual(
      (
        await prisma.productRelation.findMany({
          where: { sourceProductId: source.productId, relationType: "SIMILAR" },
          select: { targetProductId: true },
        })
      ).map((relation) => relation.targetProductId),
      [target.productId],
    );
  });

  /**
   * A CELPONT SEHOL NINCS: a szamlalo no, es kapcsolat NEM keletkezik.
   *
   * A ket allitas egyutt kell: egy no szamlalo onmagaban megengedne, hogy
   * kozben egy rossz sor is letrejojjon.
   */
  it("counts an unresolvable reference and writes no relation for it", async () => {
    await cleanup();
    categoryPage = [category];
    deletedProducts = [];

    liveProducts = [
      product("SIMILAR-LONE", {
        externalId: "910021",
        similarProducts: [
          { externalId: "999999", sku: "NOT-IN-CATALOGUE", name: "Gone" },
        ],
      }),
    ];
    const run = await service.runIncremental(
      "integration-token",
      new Date("2026-07-24T13:00:00.000Z"),
      100,
    );

    assert.equal(run.similarReferencesUnresolved, 1);
    assert.equal(run.similarRelationsWritten, 0);

    /**
     * EZ AZ AZ ALLITAS, AMIERT AZ OSZLOPOK BEKERULTEK.
     *
     * A VESZTESEG maga -- nem a siker -- az, amire masnap rakerdeznek. A
     * valaszban ott all, de a valasz elmulik; a naplo a kontener indulasakor
     * kezdodik, tehat egy ujratelepites utan mar nincs meg. Ez a sor marad.
     */
    const sor = await prisma.unasProductSyncRun.findUniqueOrThrow({
      where: { id: run.runId },
      select: {
        similarReferencesUnresolved: true,
        similarRelationsWritten: true,
      },
    });
    assert.equal(sor.similarReferencesUnresolved, 1);
    assert.equal(sor.similarRelationsWritten, 0);

    const source = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "SIMILAR-LONE" },
      select: { productId: true },
    });
    assert.equal(
      await prisma.productRelation.count({
        where: { sourceProductId: source.productId },
      }),
      0,
    );
  });

  /**
   * AZ AR-TORTENET IRO UTJA, VEGIG -- ES EZ AZ ELSO ALLITAS, AMI A VISELKEDEST
   * MERI, NEM A FORRAS SZOVEGET.
   *
   * === MIERT KELLETT (78fe08f2, merve 2026-09-18) ===
   *
   * Az elesen TIZENKET sor all a tablaban, MIND `INITIAL`, es egyetlen
   * `UNAS_SYNC` sem. Ket olvasata volt: vagy nincs bekotve az iro ut, vagy be
   * van, csak egyetlen ar sem mozdult.
   *
   * A SZAM MAGA EGYIKET SEM TUDJA ELDONTENI, es ez szerkezeti ok, nem
   * adathiany: a `source` akkor lesz `UNAS_SYNC`, ha a termeknek MAR VAN
   * sora. Minden termek ELSO sora `INITIAL`, barmi tortent -- tehat amig egy
   * termeket masodszor is meg nem latunk VALTOZOTT arral, a nulla pontosan az,
   * amit varni kell.
   *
   * Eddig ezt az agat kizarolag egy FORRAS-OLVASO allitas fedte
   * (`unas-ar-tortenet.spec.ts`: benne van-e a fajlban a
   * `source: utolsoArSor ? "UNAS_SYNC" : "INITIAL"` szoveg). Az megmondja, hogy
   * a sor OTT VAN a kodban; azt nem, hogy egy masodik futas tenylegesen ir-e.
   *
   * === A HAROM SZAKASZ, ES MIERT EZ A HAROM ===
   *
   * Az elso a kezdo sort adja, a masodik a valtozast, a harmadik pedig azt,
   * hogy valtozatlan arnal NEM keletkezik sor. A harmadik nelkul egy olyan kod
   * is atmenne, ami MINDEN futasban ir egy sort: a masodik szakasz szamai
   * ugyanugy stimmelnenek.
   */
  it("a masodik, VALTOZOTT aru futas UNAS_SYNC sort ir, a valtozatlan egyet sem", async () => {
    await cleanup();
    deletedProducts = [];
    categoryPage = [category];

    const alap = () => product("PRICE-HISTORY-SKU", { externalId: "920001" });

    liveProducts = [alap()];
    await service.runIncremental(
      "integration-token",
      new Date("2026-07-25T10:00:00.000Z"),
      100,
    );

    const valtozat = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "PRICE-HISTORY-SKU" },
      select: { productId: true },
    });
    const sorok = async () =>
      prisma.productPriceHistory.findMany({
        where: { productId: valtozat.productId },
        orderBy: { observedAt: "asc" },
        select: { source: true, netPrice: true, grossPrice: true },
      });

    const kezdo = await sorok();
    assert.equal(kezdo.length, 1);
    assert.equal(kezdo[0]!.source, "INITIAL");
    assert.equal(Number(kezdo[0]!.netPrice), 1000);

    // MASODIK FUTAS: ugyanaz a termek, MAS arral. A kanonikus hash az egesz
    // termek-alakot fedi, tehat az ar valtozasa `UPDATE` agra viszi.
    liveProducts = [{ ...alap(), netPrice: "1200", grossPrice: "1524" }];
    await service.runIncremental(
      "integration-token",
      new Date("2026-07-25T11:00:00.000Z"),
      100,
    );

    const valtozas = await sorok();
    assert.equal(valtozas.length, 2);
    assert.equal(valtozas[1]!.source, "UNAS_SYNC");
    assert.equal(Number(valtozas[1]!.netPrice), 1200);
    assert.equal(Number(valtozas[1]!.grossPrice), 1524);
    // A kezdo sor a helyen marad: a tortenet nem felulirodik, hanem no.
    assert.equal(valtozas[0]!.source, "INITIAL");
    assert.equal(Number(valtozas[0]!.netPrice), 1000);

    // HARMADIK FUTAS: valtozatlan termek. Sem uj sor, sem felulirt sor.
    liveProducts = [{ ...alap(), netPrice: "1200", grossPrice: "1524" }];
    await service.runIncremental(
      "integration-token",
      new Date("2026-07-25T12:00:00.000Z"),
      100,
    );
    assert.equal((await sorok()).length, 2);
  });

  /**
   * AZ ATVETT TERMEK UNAS-ARA NEM KERUL BE A TUKOR-TORTENETBE, A SAJAT ARA IGEN.
   *
   * A kulonbseg-ciklus a sajat gondozasunkba vett termekeket a legelejen
   * atugorja, tehat a UNAS-bol jovo ar valtozasa (itt 1270 -> 2413) NEM kerul a
   * tukor-sorok (`variantId` null) koze: a tukor-tortenet az atvetelnel befagy.
   *
   * EZ AZ ALLITAS EDDIG A HIANYT RAGZITETTE ("az atvett termek ara nem kerul be a
   * tortenetbe"), es kimondta, hogy ha valaki megirja a potlast, ennek ki kell
   * pirosodnia. T4.1-D2 megirta: az atvetel az elso SAJAT ar sorat (`OWN`,
   * valtozatonkent) a masolassal egy tranzakcioban irja. Ezert most ket kulon
   * szamot allitunk: a tukor-sorok szama valtozatlan (1), az OWN sor pontosan
   * egy, es az ara a MASOLT lista-ar (1270), nem a kozben a UNAS-ban megvaltozott
   * 2413.
   */
  it("az atvett termek UNAS-ara nem kerul a tukor-tortenetbe, a sajat ara OWN sorkent igen", async () => {
    await cleanup();
    deletedProducts = [];
    categoryPage = [category];

    const alap = () => product("PRICE-TAKEOVER-SKU", { externalId: "920002" });

    liveProducts = [alap()];
    await service.runIncremental(
      "integration-token",
      new Date("2026-07-26T10:00:00.000Z"),
      100,
    );

    const valtozat = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "PRICE-TAKEOVER-SKU" },
      select: { productId: true },
    });
    assert.equal(
      await prisma.productPriceHistory.count({
        where: { productId: valtozat.productId },
      }),
      1,
    );

    await new ProductRepository().takeCatalogAuthority(
      valtozat.productId,
      undefined,
    );

    liveProducts = [{ ...alap(), netPrice: "1900", grossPrice: "2413" }];
    const atvett = await service.runIncremental(
      "integration-token",
      new Date("2026-07-26T11:00:00.000Z"),
      100,
    );

    // A kihagyas MAGA is allitva van: enelkul egy olyan futas is atmenne,
    // amelyik eszre sem vette a termeket (pl. mert ki sem toltottuk).
    assert.equal(atvett.skippedCount, 1);
    assert.equal(atvett.skippedSourceChangedCount, 1);
    // a TUKOR-sorok (variantId null) szama a takeover elotti: a UNAS 2413-as ara nem kerult be
    assert.equal(
      await prisma.productPriceHistory.count({
        where: { productId: valtozat.productId, variantId: null },
      }),
      1,
    );
    // az OWN sor: pontosan egy, a masolt lista-arral (nem a kozben valtozott 2413-mal)
    const own = await prisma.productPriceHistory.findMany({
      where: { productId: valtozat.productId, source: "OWN" },
      select: { variantId: true, grossPrice: true },
    });
    assert.equal(own.length, 1);
    assert.notEqual(own[0]!.variantId, null);
    assert.equal(Number(own[0]!.grossPrice), 1270);
    assert.equal(
      await prisma.productPriceHistory.count({
        where: { productId: valtozat.productId, source: "UNAS_SYNC" },
      }),
      0,
    );
  });

  /**
   * THE RECOMPUTE'S RAW QUERY, AGAINST A REAL DATABASE (card e1de003d). The pure rule is unit tested; what
   * only a database can say is whether the two-key JSON read (`rawPayload->'Statuses'`, `->'Inquire'`) and
   * the UNAS-master / ACTIVE filter return the rows the rule expects. What must fail: the query returning
   * no row for a synced product (the stale value is never seen); a dry run writing; the apply not writing;
   * a product whose master is ACROPORA being recomputed.
   */
  it("recomputes a stale webshopSellable from the stored snapshot: a dry run reports, apply writes", async () => {
    const withUnasStatus = (sku: string, externalId: string, base: string) => ({
      ...product(sku, { externalId }),
      externalStatus: base,
      rawPayload: {
        Id: externalId,
        Sku: sku,
        Statuses: { Status: [{ Type: "base", Value: base }] },
        Inquire: "0",
      },
    });
    liveProducts = [withUnasStatus("SELLABLE-RECOMPUTE-1", "159850901", "2")];
    await service.runIncremental(
      "integration-token",
      new Date("2026-07-27T10:00:00.000Z"),
      100,
    );
    const variant = await prisma.productVariant.findUniqueOrThrow({
      where: { sku: "SELLABLE-RECOMPUTE-1" },
    });
    // the stale state of the measured case: the rule says sellable (base 2), the stored value says not
    await prisma.product.update({
      where: { id: variant.productId },
      data: { webshopSellable: false },
    });

    const dry = await new UnasWebshopSellableReconciler().run({ apply: false });
    assert.equal(dry.mode, "dry-run");
    assert.deepEqual(
      dry.changes.filter((change) => change.id === variant.productId),
      [
        {
          id: variant.productId,
          name: dry.changes.find((c) => c.id === variant.productId)?.name,
          from: false,
          to: true,
        },
      ],
    );
    assert.equal(
      (
        await prisma.product.findUniqueOrThrow({
          where: { id: variant.productId },
        })
      ).webshopSellable,
      false,
    );

    // the ACROPORA master is the owner's decision: not recomputed
    await prisma.product.update({
      where: { id: variant.productId },
      data: { catalogAuthority: "ACROPORA" },
    });
    const ownerOwned = await new UnasWebshopSellableReconciler().run({
      apply: false,
    });
    assert.equal(
      ownerOwned.changes.some((change) => change.id === variant.productId),
      false,
    );
    await prisma.product.update({
      where: { id: variant.productId },
      data: { catalogAuthority: "UNAS" },
    });

    const beforeApply = await prisma.product.findUniqueOrThrow({
      where: { id: variant.productId },
      select: { updatedAt: true },
    });
    const applied = await new UnasWebshopSellableReconciler().run({
      apply: true,
    });
    assert.equal(applied.mode, "applied");
    const after = await prisma.product.findUniqueOrThrow({
      where: { id: variant.productId },
    });
    assert.equal(after.webshopSellable, true);
    // the Medusa projection's due list reads `updatedAt` (medusa-projection.scheduler.ts): the write must move it,
    // or the flipped product is never projected (barracuda, #2435 review)
    assert.ok(after.updatedAt.getTime() > beforeApply.updatedAt.getTime());
  });

  // the package comes BEFORE its component in the batch: the rows are written after the whole batch
  it("writes a UNAS-mastered package's composition, and leaves an Acropora-mastered one alone", async () => {
    const pack = (qty: string, name: string): UnasApiProduct => ({
      ...product("INTEGRATION-PACK", { externalId: "159850901", name }),
      isPackageProduct: true,
      packageComponents: [{ sku: "INTEGRATION-PART", qty }],
    });
    const part = product("INTEGRATION-PART", { externalId: "159850902" });
    const stored = async () => {
      const row = await prisma.productVariant.findUniqueOrThrow({
        where: { sku: "INTEGRATION-PACK" },
        select: {
          productId: true,
          product: {
            select: {
              isPackage: true,
              packageComponents: {
                select: {
                  quantity: true,
                  componentVariant: { select: { sku: true } },
                },
              },
            },
          },
        },
      });
      return {
        productId: row.productId,
        composition: [
          row.product.isPackage,
          row.product.packageComponents.map((component) => [
            component.componentVariant.sku,
            component.quantity.toString(),
          ]),
        ],
      };
    };

    liveProducts = [pack("2", "Integration pack"), part];
    await service.runIncremental(
      "integration-token",
      new Date("2026-08-01T10:00:00.000Z"),
      100,
    );
    const first = await stored();
    assert.deepEqual(first.composition, [true, [["INTEGRATION-PART", "2"]]]);

    await prisma.product.update({
      where: { id: first.productId },
      data: { catalogAuthority: "ACROPORA" },
    });
    liveProducts = [pack("5", "Integration pack, changed"), part];
    await service.runIncremental(
      "integration-token",
      new Date("2026-08-02T10:00:00.000Z"),
      100,
    );
    assert.deepEqual((await stored()).composition, first.composition);
  });
});
