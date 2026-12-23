import type { ArKep } from "../imports/unas/unas-ar-tortenet.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";
import type {
  ProductDatabase,
  StoredProductImage,
  VariantPriceBefore,
} from "./product.repository.js";
import {
  ProductRepository,
  StockRuleConflict,
  UPLOAD_TRANSACTION_TIMEOUT_MS,
  VariantSaleConflict,
  WebshopRuleConflict,
} from "./product.repository.js";
import type { ProductWithRelations } from "./product.types.js";
import type {
  TakeoverPriceMirror,
  TakeoverPriceVariant,
} from "./takeover-price.js";

const product = {
  id: "product-1",
  name: "Reef Salt",
  description: null,
  type: "PHYSICAL",
  origin: "UNAS",
  catalogAuthority: "UNAS",
  createdById: null,
  brandId: null,
  categoryId: null,
  isActive: true,
  archivedAt: null,
  mirrorSource: "UNAS",
  mirrorState: "ACTIVE",
  sourceCreatedAt: new Date("2026-07-18T10:00:00.000Z"),
  sourceUpdatedAt: new Date("2026-07-20T09:00:00.000Z"),
  lastSyncedAt: new Date("2026-07-20T10:00:00.000Z"),
  missingSince: null,
  rawSourceHash: "hash",
  createdAt: new Date("2026-07-19T10:00:00.000Z"),
  updatedAt: new Date("2026-07-19T10:00:00.000Z"),
  brand: null,
  categories: [
    {
      id: "product-category-1",
      productId: "product-1",
      categoryId: "category-1",
      isPrimary: true,
      sortOrder: 0,
      source: "UNAS",
      createdAt: new Date("2026-07-19T10:00:00.000Z"),
      category: {
        id: "category-1",
        name: "Tengeri akvarisztika",
        slug: "tengeri-akvarisztika",
        parentId: null,
        createdAt: new Date("2026-07-19T10:00:00.000Z"),
        updatedAt: new Date("2026-07-19T10:00:00.000Z"),
      },
    },
  ],
  channelListings: [
    {
      id: "listing-1",
      productId: "product-1",
      channel: "UNAS",
      externalStatus: "3",
      isPublished: false,
      slug: null,
      productUrl: null,
      seoTitle: null,
      seoDescription: null,
      seoKeywords: null,
      seoRobots: null,
      backorderAllowed: false,
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
      metadata: null,
      createdAt: new Date("2026-07-19T10:00:00.000Z"),
      updatedAt: new Date("2026-07-19T10:00:00.000Z"),
    },
  ],
  images: [
    {
      id: "image-1",
      productId: "product-1",
      url: "https://example.invalid/first.jpg",
      sortOrder: 1,
      altText: null,
      title: null,
      fileName: "first.jpg",
      source: "UNAS",
      createdAt: new Date("2026-07-19T10:00:00.000Z"),
    },
    {
      id: "image-2",
      productId: "product-1",
      url: "https://example.invalid/second.jpg",
      sortOrder: 2,
      altText: null,
      title: null,
      fileName: "second.jpg",
      source: "UNAS",
      createdAt: new Date("2026-07-19T10:00:00.000Z"),
    },
  ],
  variants: [
    {
      id: "variant-1",
      productId: "product-1",
      sku: "REEF-SALT-01",
      name: null,
      unit: "db",
      vatRate: null,
      sellingGrossPrice: new Prisma.Decimal("1524"),
      sellingPriceCurrency: "HUF",
      manufacturerPartNumber: "MPN-1",
      secondaryUnit: "karton",
      secondaryUnitFactor: new Prisma.Decimal("12"),
      isActive: true,
      createdAt: new Date("2026-07-19T10:00:00.000Z"),
      updatedAt: new Date("2026-07-19T10:00:00.000Z"),
      barcodes: [
        {
          id: "barcode-1",
          variantId: "variant-1",
          code: "5901234123457",
          isPrimary: true,
        },
      ],
      supplierProducts: [],
      extension: {
        id: "extension-1",
        variantId: "variant-1",
        preferredSupplierId: null,
        defaultPurchaseCurrency: "EUR",
        defaultWarehouseId: null,
        defaultLocationId: null,
        minimumStock: new Prisma.Decimal("2"),
        optimalStock: new Prisma.Decimal("8"),
        reorderPoint: new Prisma.Decimal("3"),
        safetyStock: new Prisma.Decimal("1"),
        lastPurchaseNetPrice: null,
        lastPurchaseVatRate: null,
        stockTrackingEnabled: true,
        purchasingDisabled: false,
        phaseOut: false,
        autoReorderEnabled: true,
        internalNote: "Belső adat",
        createdAt: new Date("2026-07-19T10:00:00.000Z"),
        updatedAt: new Date("2026-07-20T08:00:00.000Z"),
      },
      stockItems: [
        {
          id: "stock-1",
          variantId: "variant-1",
          warehouseId: "wh-1",
          locationId: null,
          lotId: null,
          onHand: new Prisma.Decimal("6"),
          reserved: new Prisma.Decimal("0"),
          updatedAt: new Date("2026-07-20T08:00:00.000Z"),
        },
      ],
    },
  ],
  isPackage: false,
  packageComponents: [],
  unasSnapshot: {
    currency: "HUF",
    netPrice: new Prisma.Decimal("1000"),
    grossPrice: new Prisma.Decimal("1270"),
    vatRate: new Prisma.Decimal("27"),
    saleNetPrice: null,
    saleGrossPrice: null,
    saleStartsAt: null,
    saleEndsAt: null,
    priceDisplay: "normal",
    productUrl: "https://shop.example/reef-salt",
    manufacturerUrl: null,
    minimumOrderQuantity: new Prisma.Decimal("1"),
    maximumOrderQuantity: null,
    orderQuantityStep: new Prisma.Decimal("1"),
    lowStockThreshold: new Prisma.Decimal("2"),
    backorderAllowed: true,
    variantStockEnabled: false,
    reportedStock: new Prisma.Decimal("7.5"),
    reportedStockSyncedAt: new Date("2026-07-20T10:00:00.000Z"),
  },
} as unknown as ProductWithRelations;

/**
 * `authorityUpdateCount` is how many rows the conditional authority update
 * touches. It is a parameter and not a constant because the two outcomes are
 * different behaviours, not different data: one row means this call performed
 * the transfer, zero means somebody (or something) got there first.
 */
const NO_SALE = {
  sellingSaleGrossPrice: null,
  sellingSaleStartsAt: null,
  sellingSaleEndsAt: null,
};

const SALE = {
  grossPrice: new Prisma.Decimal("7990"),
  startsAt: new Date("2026-11-10T00:00:00.000Z"),
  endsAt: new Date("2026-11-17T00:00:00.000Z"),
};

function createDatabase({
  /** the product does not exist (the names write finds none) */
  missingProduct = false,
  /** the datasheet's refusal rows (a filled name resolves its field's one) */
  refusals = [] as {
    mezo: string;
    indok: string;
    oka: string;
    createdAt: Date;
  }[],
  /** the stored datasheet row the husbandry verification reads (null: no row) */
  storedDatasheet = null as {
    magyarNev: string | null;
    fenyIgeny: string | null;
    aramlasIgeny: string | null;
    ellenorizveAt: Date | null;
    ellenorizteUserId: string | null;
  } | null,
  authorityUpdateCount = 1,
  /** rows the conditional variant price copy touches (0: a price was typed in between) */
  variantCopyCount = 1,
  /** the variant's last own-price history row, if any */
  lastOwnPriceRow = null as ArKep | null,
  /** the variant before a price edit (null: not a variant of this product) */
  variantBefore = {
    sellingGrossPrice: new Prisma.Decimal("9990"),
    sellingPriceCurrency: "HUF",
    ...NO_SALE,
  } as VariantPriceBefore | null,
  /** a helyi termék tényei a készletkezelés és a mértékegység átírásához (acrobot 71040): a termék sora és a készlet-, mozgás- és eladás-tények */
  localProduct = null as {
    origin: string;
    catalogAuthority: string;
    stockTracked: boolean;
    webshopSellable?: boolean;
    webshopExcluded?: boolean;
  } | null,
  stockFacts = { nonZeroStock: false, movementLines: 0, posSaleLines: 0 },
  /** the webshop switches' facts (S1): a complete local product by default */
  webshopFacts = {
    activeVariants: 1,
    unpricedVariants: 0,
    variantsWithoutVat: 0,
    images: 1,
    primaryWebshopCategories: 1,
    slugRows: 1,
    medusaLinks: 0,
  },
  /** the product's own images (id only), and how many rows an image write touches */
  ownImages = [{ id: "img-1" }, { id: "img-2" }, { id: "img-3" }],
  imageWriteCount = 1,
  /** the image a delete or a file read finds (null: not this product's image) */
  foundImage = {
    id: "img-2",
    url: "os-upload:abc",
    storageKey: "products/product-1/doc-2",
    fileName: "kek.jpg",
  } as StoredProductImage | null,
  /** the highest sortOrder before an upload (null: no image yet) */
  maxSortOrder = 4 as number | null,
  /** the product's shipping-flag sources (null: no profile row) */
  shippingSources = null as Record<string, "UNAS" | "MANUAL"> | null,
  mirror = {
    grossPrice: new Prisma.Decimal("12990"),
    currency: null,
  } as TakeoverPriceMirror,
  variants = [
    {
      id: "variant-1",
      sku: "RS-1",
      sellingGrossPrice: null,
      unasVariantExtraGrossPrice: null,
    },
  ] as TakeoverPriceVariant[],
} = {}) {
  const calls: Array<{ operation: string; args: unknown }> = [];
  const txOptions: unknown[] = [];
  const transaction = {
    product: {
      create: async (args: unknown) => {
        calls.push({ operation: "create", args });
        return product;
      },
      findUnique: async (args: unknown) => {
        calls.push({ operation: "transactionFind", args });
        if (missingProduct) return null;
        return (
          localProduct ? { ...product, ...localProduct } : product
        ) as typeof product;
      },
      update: async (args: unknown) => {
        calls.push({ operation: "transactionUpdate", args });
        return product;
      },
      updateMany: async (args: unknown) => {
        calls.push({ operation: "productUpdateMany", args });
        return { count: authorityUpdateCount };
      },
    },
    // a vásárolhatóság előfeltétele a WEBSHOP-kategória (S2c): a tényt a webshop-kategória sorai adják, a belső kategória száma ma nem számít
    storeCategoryProduct: {
      count: async (args: unknown) => {
        calls.push({ operation: "storeCategoryCount", args });
        return webshopFacts.primaryWebshopCategories;
      },
    },
    productCategory: {
      count: async (args: unknown) => {
        calls.push({ operation: "categoryCount", args });
        return 1;
      },
      updateMany: async (args: unknown) => {
        calls.push({ operation: "categoryUpdateMany", args });
        return { count: 1 };
      },
      upsert: async (args: unknown) => {
        calls.push({ operation: "categoryUpsert", args });
        return {};
      },
    },
    productDatasheet: {
      upsert: async (args: unknown) => {
        calls.push({ operation: "datasheetUpsert", args });
        return {};
      },
      findUnique: async (args: unknown) => {
        calls.push({ operation: "datasheetFind", args });
        return storedDatasheet;
      },
    },
    auditLog: {
      create: async (args: unknown) => {
        calls.push({ operation: "audit", args });
        return {};
      },
    },
    productDatasheetFieldRefusal: {
      findMany: async (args: unknown) => {
        calls.push({ operation: "refusalFindMany", args });
        const fields = (args as { where: { mezo: { in: string[] } } }).where
          .mezo.in;
        return refusals.filter((row) => fields.includes(row.mezo));
      },
      deleteMany: async (args: unknown) => {
        calls.push({ operation: "refusalDeleteMany", args });
        return { count: 1 };
      },
    },
    domainEvent: {
      create: async (args: unknown) => {
        calls.push({ operation: "event", args });
        return {};
      },
    },
    unasProductSnapshot: {
      findUnique: async (args: unknown) => {
        calls.push({ operation: "mirrorFind", args });
        return mirror;
      },
    },
    productVariant: {
      findMany: async (args: unknown) => {
        calls.push({ operation: "variantFindMany", args });
        return variants;
      },
      findFirst: async (args: unknown) => {
        calls.push({ operation: "variantFindFirst", args });
        return variantBefore;
      },
      updateMany: async (args: unknown) => {
        calls.push({ operation: "variantUpdateMany", args });
        return { count: variantCopyCount };
      },
      count: async (args: unknown) => {
        calls.push({ operation: "variantCount", args });
        const where = (args as { where: Record<string, unknown> }).where;
        if (where.sellingGrossPrice === null)
          return webshopFacts.unpricedVariants;
        if (where.vatRate === null) return webshopFacts.variantsWithoutVat;
        return webshopFacts.activeVariants;
      },
    },
    channelListing: {
      count: async (args: unknown) => {
        calls.push({ operation: "channelListingCount", args });
        return webshopFacts.slugRows;
      },
    },
    externalReference: {
      count: async (args: unknown) => {
        calls.push({ operation: "externalReferenceCount", args });
        return webshopFacts.medusaLinks;
      },
    },
    stockItem: {
      findFirst: async (args: unknown) => {
        calls.push({ operation: "stockItemFind", args });
        return stockFacts.nonZeroStock ? { id: "stock-1" } : null;
      },
    },
    stockMovementLine: {
      count: async (args: unknown) => {
        calls.push({ operation: "movementCount", args });
        return stockFacts.movementLines;
      },
    },
    productPackageComponent: {
      count: async () => 0,
      deleteMany: async () => ({ count: 0 }),
      createMany: async () => ({ count: 0 }),
    },
    salesOrderLine: {
      count: async (args: unknown) => {
        calls.push({ operation: "posSaleCount", args });
        return stockFacts.posSaleLines;
      },
    },
    productImage: {
      count: async (args: unknown) => {
        calls.push({ operation: "imageCount", args });
        return webshopFacts.images;
      },
      findMany: async (args: unknown) => {
        calls.push({ operation: "imageFindMany", args });
        return ownImages;
      },
      findFirst: async (args: unknown) => {
        calls.push({ operation: "imageFindFirst", args });
        return foundImage;
      },
      aggregate: async (args: unknown) => {
        calls.push({ operation: "imageAggregate", args });
        return { _max: { sortOrder: maxSortOrder } };
      },
      create: async (args: unknown) => {
        calls.push({ operation: "imageCreate", args });
        return { id: "img-new" };
      },
      deleteMany: async (args: unknown) => {
        calls.push({ operation: "imageDeleteMany", args });
        return { count: 1 };
      },
      updateMany: async (args: unknown) => {
        calls.push({ operation: "imageUpdateMany", args });
        return { count: imageWriteCount };
      },
    },
    $queryRaw: async (query: TemplateStringsArray, ...values: unknown[]) => {
      const sql = query.join("?");
      // a helyi cikkszám-sorozat következő értéke (a létrehozás), a többi a termék-sor zárolása
      if (sql.includes("LocalProductSkuSequence")) {
        calls.push({ operation: "sequence", args: { sql, values } });
        return [{ value: 123n }];
      }
      calls.push({ operation: "lock", args: { sql, values } });
      return [];
    },
    productShippingProfile: {
      findUnique: async (args: unknown) => {
        calls.push({ operation: "shippingFind", args });
        return shippingSources;
      },
      updateMany: async (args: unknown) => {
        calls.push({ operation: "shippingPin", args });
        return { count: 1 };
      },
    },
    productPriceHistory: {
      findFirst: async (args: unknown) => {
        calls.push({ operation: "historyFind", args });
        return lastOwnPriceRow;
      },
      create: async (args: unknown) => {
        calls.push({ operation: "historyCreate", args });
        return {};
      },
    },
    aiProductSearchDocument: {
      upsert: async (args: unknown) => {
        calls.push({ operation: "searchDocumentUpsert", args });
        return {};
      },
    },
  };
  const database: ProductDatabase = {
    // b926aeaa: the store tree, read only by the filter of products without a shop category
    storeCategory: {
      findMany: async () => [],
    },
    product: {
      findUnique: async () => product,
      findMany: async (args) => {
        calls.push({ operation: "findMany", args });
        return [product];
      },
      count: async (args) => {
        calls.push({ operation: "count", args });
        return 21;
      },
      update: async (args) => {
        calls.push({ operation: "update", args });
        return product;
      },
    },
    category: {
      findMany: async () => [
        { id: "child", name: "LED lámpák", parentId: "root" },
        { id: "root", name: "Világítás", parentId: null },
      ],
    },
    brand: {
      findMany: async () => [
        { id: "brand-1", name: "Aqua Medic" },
        { id: "brand-2", name: "Red Sea" },
      ],
    },
    externalReference: {
      findFirst: async () => ({ externalId: "159850145" }),
    },
    productImage: {
      findFirst: async (args) => {
        calls.push({ operation: "imageRead", args });
        return foundImage;
      },
    },
    // the package editor's candidate search (card 808dbbbe)
    productVariant: { findMany: async () => [] },
    // a82ed229, 2d: the list's UNAS difference filter
    productShippingProfile: {
      findMany: async (args) => {
        calls.push({ operation: "shippingProfileFindMany", args });
        return [];
      },
    },
    unasProductSnapshot: {
      findMany: async (args) => {
        calls.push({ operation: "snapshotFindMany", args });
        return [];
      },
    },
    $transaction: (operation, options) => {
      txOptions.push(options);
      return operation(transaction);
    },
  };
  return { database, calls, txOptions };
}

describe("ProductRepository", () => {
  it("creates the product, its variant and the ProductCreated event in one transaction", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);

    await repository.create(
      {
        name: "Reef Salt",
        productType: "PHYSICAL",
        primaryCategoryId: "category-1",
      },
      "user-1",
    );

    /**
     * A KERESESI DOKUMENTUM UGYANEBBEN A TRANZAKCIOBAN KESZUL.
     *
     * A ket utolso muvelet nem diszites a sorban: a `transactionFind` az iro
     * olvasasa, a `searchDocumentUpsert` maga az iras - mindketto a
     * tranzakcio-kliensen, nem a kapcsolaton. Ha valaki kesobb kiviszi a
     * tranzakciobol, ez a sor pirosodik. A cikkszam a KOZOS helyi sorozatbol jon
     * (`sequence`), a termek elott; ar nelkul nincs arelozmeny-sor.
     */
    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "sequence",
        "create",
        "event",
        "transactionFind",
        "searchDocumentUpsert",
      ],
    );
    assert.equal(
      (
        calls[2]?.args as {
          data: { eventType: string; actorUserId: string };
        }
      ).data.eventType,
      "product.created",
    );
    const createArgs = calls[1]?.args as {
      data: {
        origin: string;
        catalogAuthority: string;
        createdById: string;
        categoryId: string;
        categories: { create: { isPrimary: boolean } };
        stockTracked: boolean;
        webshopExcluded: boolean;
        webshopSellable: boolean;
        variants: {
          create: {
            sku: string;
            unit: string;
            vatRate: Prisma.Decimal | null;
            sellingGrossPrice?: Prisma.Decimal;
          };
        };
      };
    };
    assert.equal(createArgs.data.origin, "LOCAL");
    assert.equal(createArgs.data.catalogAuthority, "ACROPORA");
    assert.equal(createArgs.data.createdById, "user-1");
    assert.equal(createArgs.data.categoryId, "category-1");
    assert.equal(createArgs.data.categories.create.isPrimary, true);
    // az alapértékek: készletkezelt, a webshopot kihagyja, soha nem eladható magától
    assert.equal(createArgs.data.stockTracked, true);
    assert.equal(createArgs.data.webshopExcluded, true);
    assert.equal(createArgs.data.webshopSellable, false);
    assert.equal(createArgs.data.variants.create.sku, "ACR-L-000123");
    assert.equal(createArgs.data.variants.create.unit, "db");
    assert.equal(createArgs.data.variants.create.vatRate, null);
    assert.equal("sellingGrossPrice" in createArgs.data.variants.create, false);
  });

  it("writes the form's price, VAT rate, unit and no-stock flag, and the price history in the same transaction", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);

    await repository.create(
      {
        name: "Vízmérés",
        productType: "SERVICE",
        sellingGrossPrice: "12700",
        vatRate: 27,
        unit: "alkalom",
        stockTracked: false,
      },
      "user-1",
    );

    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "sequence",
        "create",
        "historyFind",
        "historyCreate",
        "event",
        "transactionFind",
        "searchDocumentUpsert",
      ],
    );
    const data = (
      calls[1]?.args as {
        data: {
          stockTracked: boolean;
          variants: {
            create: {
              unit: string;
              vatRate: Prisma.Decimal;
              sellingGrossPrice: Prisma.Decimal;
              sellingPriceCurrency: string;
            };
          };
        };
      }
    ).data;
    assert.equal(data.stockTracked, false);
    assert.equal(data.variants.create.unit, "alkalom");
    assert.equal(data.variants.create.vatRate.toString(), "27");
    assert.equal(data.variants.create.sellingGrossPrice.toString(), "12700");
    assert.equal(data.variants.create.sellingPriceCurrency, "HUF");
    const history = (
      calls[3]?.args as {
        data: { variantId: string; grossPrice: Prisma.Decimal; source: string };
      }
    ).data;
    assert.equal(history.source, "OWN");
    assert.equal(history.grossPrice.toString(), "12700");
  });

  /**
   * DOUBLE CLICK (barracuda, #3450): two simultaneous creations, Serializable aborts one with P2034. The whole transaction runs again (a fresh SKU from the sequence),
   * and only the successful run writes anything.
   */
  it("retries the creation once Postgres reports a serialization conflict, and writes the product once", async () => {
    const { database, calls } = createDatabase();
    let attempts = 0;
    const flaky: ProductDatabase = {
      ...database,
      $transaction: (operation, options) => {
        attempts += 1;
        if (attempts === 1)
          return Promise.reject(
            Object.assign(new Error("serialization failure"), {
              code: "P2034",
            }),
          );
        return database.$transaction(operation, options);
      },
    };
    await new ProductRepository(flaky).create(
      { name: "Reef Salt", productType: "PHYSICAL" },
      "user-1",
    );
    assert.equal(attempts, 2);
    assert.equal(calls.filter((call) => call.operation === "create").length, 1);
    assert.equal(
      calls.filter((call) => call.operation === "sequence").length,
      1,
    );
  });

  it("does not retry another error", async () => {
    const { database } = createDatabase();
    let attempts = 0;
    const broken: ProductDatabase = {
      ...database,
      $transaction: () => {
        attempts += 1;
        return Promise.reject(new Error("boom"));
      },
    };
    await assert.rejects(
      () =>
        new ProductRepository(broken).create(
          { name: "Reef Salt", productType: "PHYSICAL" },
          "user-1",
        ),
      /boom/,
    );
    assert.equal(attempts, 1);
  });

  it("a webshop draft request makes the product visible to the webshop projection, and still never sellable", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);

    await repository.create(
      { name: "Reef Salt", productType: "PHYSICAL", webshopDraft: true },
      "user-1",
    );

    const data = (
      calls[1]?.args as {
        data: { webshopExcluded: boolean; webshopSellable: boolean };
      }
    ).data;
    assert.equal(data.webshopExcluded, false);
    assert.equal(data.webshopSellable, false);
  });

  /**
   * The transfer is the moment the webshop sync stops writing this product,
   * so what matters is that the write is CONDITIONAL: it only touches a row
   * that is still UNAS-owned. Without the condition two parallel transfers
   * would both believe they did it, and the log would carry the same single
   * decision twice.
   */
  it("takes authority only from a row the webshop still owns", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);

    const result = await repository.takeCatalogAuthority("product-1", "user-1");

    assert.equal(result.changed, true);
    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "productUpdateMany",
        "mirrorFind",
        "variantFindMany",
        "variantUpdateMany",
        // the own price's history starts with the copy, inside the transaction (T4.1-D2)
        "historyFind",
        "historyCreate",
        // no profile row: nothing to pin (T4.1-D3)
        "shippingFind",
        // the AI search document is rebuilt for the new owner (T7a): without it the frozen parameters stay in the index
        "transactionFind",
        "searchDocumentUpsert",
        "event",
        "transactionFind",
      ],
    );
    const updateArgs = calls[0]?.args as {
      where: { id: string; catalogAuthority: string };
      data: { catalogAuthority: string };
    };
    assert.equal(updateArgs.where.catalogAuthority, "UNAS");
    assert.equal(updateArgs.data.catalogAuthority, "ACROPORA");
    const eventArgs = calls.find((call) => call.operation === "event")
      ?.args as {
      data: { eventType: string; actorUserId: string; payload: unknown };
    };
    assert.equal(
      eventArgs.data.eventType,
      "product.catalog-authority.transferred",
    );
    assert.equal(eventArgs.data.actorUserId, "user-1");
    assert.deepEqual(eventArgs.data.payload, {
      from: "UNAS",
      to: "ACROPORA",
      priceSeed: {
        source: "unas-mirror-list-price",
        copied: [
          {
            variantId: "variant-1",
            sku: "RS-1",
            sellingGrossPrice: "12990.0000",
            sellingPriceCurrency: "HUF",
          },
        ],
        skipped: [],
      },
    });
  });

  /**
   * THE PRICE MOVES WITH THE AUTHORITY (card fc5fb5f9, Balázs's "b" of
   * 2026-09-04). Under ACROPORA authority the projection reads only the own
   * `sellingGrossPrice`, and nothing else ever writes it: without the copy
   * every taken-over product would stop at `own-price-missing` the same day.
   *
   * The copy is the LIST price plus the variant's UNAS surcharge, scoped to
   * this product, and conditional on the field still being empty at write
   * time, so a price typed in between is never overwritten.
   */
  it("copies the mirror list price with the surcharge into the empty own price", async () => {
    const { database, calls } = createDatabase({
      mirror: { grossPrice: new Prisma.Decimal("12990"), currency: null },
      variants: [
        {
          id: "variant-1",
          sku: "RS-1",
          sellingGrossPrice: null,
          unasVariantExtraGrossPrice: new Prisma.Decimal("1500"),
        },
      ],
    });
    const repository = new ProductRepository(database);

    await repository.takeCatalogAuthority("product-1", "user-1");

    const byOperation = (operation: string) =>
      calls.filter((call) => call.operation === operation);
    assert.deepEqual(byOperation("mirrorFind")[0]?.args, {
      where: { productId: "product-1" },
      select: { grossPrice: true, currency: true },
    });
    assert.deepEqual(
      (byOperation("variantFindMany")[0]?.args as { where: unknown }).where,
      { productId: "product-1" },
    );
    const writes = byOperation("variantUpdateMany");
    assert.equal(writes.length, 1);
    const write = writes[0]?.args as {
      where: { id: string; sellingGrossPrice: null };
      data: {
        sellingGrossPrice: Prisma.Decimal;
        sellingPriceCurrency: string;
      };
    };
    assert.deepEqual(write.where, { id: "variant-1", sellingGrossPrice: null });
    assert.equal(write.data.sellingGrossPrice.toFixed(4), "14490.0000");
    assert.equal(write.data.sellingPriceCurrency, "HUF");

    // THE HISTORY STARTS WITH THE COPY (T4.1-D2): one OWN row for the copied variant, written
    // after the copy and in the same transaction (the fake shares one call list)
    const history = byOperation("historyCreate");
    assert.equal(history.length, 1);
    const row = (
      history[0]?.args as {
        data: {
          productId: string;
          variantId: string;
          source: string;
          currency: string;
          grossPrice: Prisma.Decimal;
        };
      }
    ).data;
    assert.equal(row.productId, "product-1");
    assert.equal(row.variantId, "variant-1");
    assert.equal(row.source, "OWN");
    assert.equal(row.currency, "HUF");
    assert.equal(row.grossPrice.toFixed(4), "14490.0000");
    assert.ok(
      calls.findIndex((c) => c.operation === "variantUpdateMany") <
        calls.findIndex((c) => c.operation === "historyCreate"),
    );
  });

  // MI PIROSÍT: ha a másolás nem írt semmit (közben beírtak árat), mégis sor keletkezne az
  // előzményben: egy ár, amit nem mi másoltunk, nem a mi „első saját árunk".
  it("writes no history row for a variant whose price was typed in before the copy", async () => {
    const { database, calls } = createDatabase({ variantCopyCount: 0 });
    await new ProductRepository(database).takeCatalogAuthority(
      "product-1",
      "user-1",
    );
    assert.equal(
      calls.filter((c) => c.operation === "historyCreate").length,
      0,
    );
    assert.equal(calls.filter((c) => c.operation === "historyFind").length, 0);
  });

  /**
   * An own price already there is the owner's decision, not a gap: the
   * takeover leaves it alone and says so in the log. A variant the mirror
   * cannot price is skipped the same way, with its reason, and the others
   * still get theirs.
   */
  it("keeps an own price and logs every variant it did not price", async () => {
    const { database, calls } = createDatabase({
      mirror: { grossPrice: null, currency: null },
      variants: [
        {
          id: "variant-1",
          sku: "RS-1",
          sellingGrossPrice: new Prisma.Decimal("9990"),
          unasVariantExtraGrossPrice: null,
        },
        {
          id: "variant-2",
          sku: "RS-2",
          sellingGrossPrice: null,
          unasVariantExtraGrossPrice: null,
        },
      ],
    });
    const repository = new ProductRepository(database);

    await repository.takeCatalogAuthority("product-1", "user-1");

    assert.equal(
      calls.filter((call) => call.operation === "variantUpdateMany").length,
      0,
    );
    const event = calls.find((call) => call.operation === "event")?.args as {
      data: { payload: { priceSeed: unknown } };
    };
    assert.deepEqual(event.data.payload.priceSeed, {
      source: "unas-mirror-list-price",
      copied: [],
      skipped: [
        { variantId: "variant-1", sku: "RS-1", reason: "own-price-set" },
        { variantId: "variant-2", sku: "RS-2", reason: "mirror-price-missing" },
      ],
    });
  });

  /**
   * The other half, and the one a single test would miss: repeating the
   * transfer is not an error - the product is ours either way - but it must
   * not write a second event. A log that reports one decision twice is worse
   * than no log, because it invents a history nobody lived.
   */
  /**
   * THE OWN-PRICE EDITOR (T4.1-D3, slice 2). One transaction: the price only on
   * a variant of THIS product, the history row through `recordOwnPrice`, the
   * product's `updatedAt` stepped (the Medusa projection's due query reads the
   * product row's time), and an event with the old and the new price.
   */
  it("sets a variant's own price with its history, and makes the product due", async () => {
    const { database, calls } = createDatabase();
    const result = await new ProductRepository(database).setVariantSellingPrice(
      "product-1",
      "variant-1",
      new Prisma.Decimal("12990"),
      "user-1",
    );

    assert.ok(result);
    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "variantFindFirst",
        "variantUpdateMany",
        "historyFind",
        "historyCreate",
        "transactionUpdate",
        "event",
        "transactionFind",
      ],
    );
    const write = calls[1]?.args as {
      where: { id: string; productId: string };
      data: { sellingGrossPrice: Prisma.Decimal; sellingPriceCurrency: string };
    };
    assert.deepEqual(write.where, { id: "variant-1", productId: "product-1" });
    assert.equal(write.data.sellingGrossPrice.toString(), "12990");
    assert.equal(write.data.sellingPriceCurrency, "HUF");
    const touch = calls[4]?.args as {
      where: { id: string };
      data: { updatedAt: Date };
    };
    assert.equal(touch.where.id, "product-1");
    assert.ok(touch.data.updatedAt instanceof Date);
    const event = calls[5]?.args as {
      data: { eventType: string; actorUserId: string; payload: unknown };
    };
    assert.equal(event.data.eventType, "product.variant.selling-price.set");
    assert.equal(event.data.actorUserId, "user-1");
    assert.deepEqual(event.data.payload, {
      variantId: "variant-1",
      from: "9990",
      to: "12990",
      currency: "HUF",
      history: "written",
    });
  });

  /**
   * TWO SIMULTANEOUS SAVES (barracuda, #2130): Serializable aborts one of them with
   * P2034. The editor retries the whole transaction instead of answering 500, and the
   * retry reads the fresher before-image.
   */
  it("retries the price transaction once Postgres reports a serialization conflict", async () => {
    const { database, calls } = createDatabase();
    let attempts = 0;
    const flaky: ProductDatabase = {
      ...database,
      $transaction: (operation, options) => {
        attempts += 1;
        if (attempts === 1)
          return Promise.reject(
            Object.assign(new Error("serialization failure"), {
              code: "P2034",
            }),
          );
        return database.$transaction(operation, options);
      },
    };

    const result = await new ProductRepository(flaky).setVariantSellingPrice(
      "product-1",
      "variant-1",
      new Prisma.Decimal("12990"),
    );

    assert.ok(result);
    assert.equal(attempts, 2);
    assert.equal(
      calls.filter((call) => call.operation === "variantUpdateMany").length,
      1,
    );
  });

  it("writes nothing for a variant id that is not this product's", async () => {
    const { database, calls } = createDatabase({ variantBefore: null });
    const result = await new ProductRepository(database).setVariantSellingPrice(
      "product-1",
      "variant-x",
      new Prisma.Decimal("12990"),
    );

    assert.equal(result, null);
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["variantFindFirst"],
    );
  });

  /*
    A VÁLTOZAT ÁFA-KULCSA (kártya f95615b5). MI PIROSÍT: ha a kulcs nem a termék saját változatára íródik; ha a törlés nem
    null-t ír; ha nincs domain-esemény a régi és az új kulccsal; ha egy idegen változatnál bármi íródik.
  */
  it("sets and clears a variant's VAT rate with an event, only on this product's variant", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    assert.ok(
      await repository.setVariantVatRate(
        "product-1",
        "variant-1",
        new Prisma.Decimal(5),
        "user-1",
      ),
    );
    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "variantFindFirst",
        "variantUpdateMany",
        "transactionUpdate",
        "event",
        "transactionFind",
      ],
    );
    const write = calls[1]?.args as {
      where: { id: string; productId: string };
      data: { vatRate: Prisma.Decimal | null };
    };
    assert.deepEqual(write.where, { id: "variant-1", productId: "product-1" });
    assert.equal(write.data.vatRate?.toString(), "5");
    const event = calls[3]?.args as {
      data: {
        eventType: string;
        actorUserId: string;
        payload: { to: unknown };
      };
    };
    assert.equal(event.data.eventType, "product.variant.vat-rate.set");
    assert.equal(event.data.actorUserId, "user-1");
    assert.equal(event.data.payload.to, "5");

    const cleared = createDatabase();
    await new ProductRepository(cleared.database).setVariantVatRate(
      "product-1",
      "variant-1",
      null,
    );
    const clear = cleared.calls[1]?.args as { data: { vatRate: unknown } };
    assert.equal(clear.data.vatRate, null);

    const other = createDatabase({ variantBefore: null });
    assert.equal(
      await new ProductRepository(other.database).setVariantVatRate(
        "product-1",
        "variant-x",
        new Prisma.Decimal(27),
      ),
      null,
    );
    assert.deepEqual(
      other.calls.map((call) => call.operation),
      ["variantFindFirst"],
    );
  });

  /**
   * THE OWN SALE (T4.1-D3, sale slice 1): only below the own price, only on a
   * variant of this product; a clear writes three nulls; the regular price cannot
   * drop to the sale. MI PIROSÍT: ha egy nem olcsóbb akció vagy egy akció alá
   * csökkenő rendes ár átmegy; ha az akció a történetbe íródik (ez a szelet még
   * nem vetít).
   */
  it("sets a sale below the own price, makes the product due, and writes no history yet", async () => {
    const { database, calls } = createDatabase();
    const result = await new ProductRepository(database).setVariantSale(
      "product-1",
      "variant-1",
      SALE,
      "user-1",
    );
    assert.ok(result);
    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "variantFindFirst",
        "variantUpdateMany",
        "transactionUpdate",
        "event",
        "transactionFind",
      ],
    );
    const write = calls[1]?.args as {
      where: unknown;
      data: Record<string, unknown>;
    };
    assert.deepEqual(write.where, { id: "variant-1", productId: "product-1" });
    assert.deepEqual(write.data, {
      sellingSaleGrossPrice: SALE.grossPrice,
      sellingSaleStartsAt: SALE.startsAt,
      sellingSaleEndsAt: SALE.endsAt,
    });
    const event = calls[3]?.args as {
      data: { eventType: string; payload: unknown };
    };
    assert.equal(event.data.eventType, "product.variant.sale.set");
    assert.deepEqual(event.data.payload, {
      variantId: "variant-1",
      from: null,
      to: {
        grossPrice: "7990",
        startsAt: "2026-11-10T00:00:00.000Z",
        endsAt: "2026-11-17T00:00:00.000Z",
      },
    });
  });

  /*
    A RUNNING SALE'S START IS FIXED (barracuda #2219, acrobot 43470). WHAT TURNS THIS RED: a running sale's start
    moved later (its own earlier sale rows would fall into its Omnibus window) or earlier; its price or end refused;
    a not yet running sale's start refused.
  */
  it("keeps a running sale's start, lets its price and end change, and moves a planned sale freely", async () => {
    const during = new Date("2026-11-12T00:00:00.000Z");
    const running = {
      sellingGrossPrice: new Prisma.Decimal("9990"),
      sellingPriceCurrency: "HUF",
      sellingSaleGrossPrice: SALE.grossPrice,
      sellingSaleStartsAt: SALE.startsAt,
      sellingSaleEndsAt: SALE.endsAt,
    };
    const save = (
      variantBefore: typeof running,
      sale: typeof SALE,
      now: Date,
    ) => {
      const { database, calls } = createDatabase({ variantBefore });
      return {
        calls,
        run: () =>
          new ProductRepository(database).setVariantSale(
            "product-1",
            "variant-1",
            sale,
            undefined,
            now,
          ),
      };
    };
    for (const startsAt of [
      new Date("2026-11-12T00:00:00.000Z"),
      new Date("2026-11-09T00:00:00.000Z"),
    ]) {
      const { run, calls } = save(running, { ...SALE, startsAt }, during);
      await assert.rejects(
        run,
        (error: unknown) =>
          error instanceof VariantSaleConflict &&
          error.code === "sale-start-locked",
        startsAt.toISOString(),
      );
      assert.deepEqual(
        calls.map((call) => call.operation),
        ["variantFindFirst"],
      );
    }
    const kept = save(
      running,
      {
        grossPrice: new Prisma.Decimal("6990"),
        startsAt: SALE.startsAt,
        endsAt: new Date("2026-11-20T00:00:00.000Z"),
      },
      during,
    );
    assert.ok(await kept.run());
    // before it begins, the start is free
    const planned = save(
      running,
      { ...SALE, startsAt: new Date("2026-11-11T00:00:00.000Z") },
      new Date("2026-11-09T00:00:00.000Z"),
    );
    assert.ok(await planned.run());
    // and a clear of a running sale is allowed
    const { database } = createDatabase({ variantBefore: running });
    assert.ok(
      await new ProductRepository(database).setVariantSale(
        "product-1",
        "variant-1",
        null,
        undefined,
        during,
      ),
    );
  });

  it("refuses a sale that is not below the own price, or with no own price", async () => {
    for (const [grossPrice, code] of [
      ["9990", "sale-not-lower"],
      ["12000", "sale-not-lower"],
    ] as const) {
      const { database, calls } = createDatabase();
      await assert.rejects(
        () =>
          new ProductRepository(database).setVariantSale(
            "product-1",
            "variant-1",
            { ...SALE, grossPrice: new Prisma.Decimal(grossPrice) },
          ),
        (error: unknown) =>
          error instanceof VariantSaleConflict && error.code === code,
      );
      assert.deepEqual(
        calls.map((call) => call.operation),
        ["variantFindFirst"],
        grossPrice,
      );
    }
    const unpriced = createDatabase({
      variantBefore: {
        sellingGrossPrice: null,
        sellingPriceCurrency: null,
        ...NO_SALE,
      },
    });
    await assert.rejects(
      () =>
        new ProductRepository(unpriced.database).setVariantSale(
          "product-1",
          "variant-1",
          SALE,
        ),
      (error: unknown) =>
        error instanceof VariantSaleConflict &&
        error.code === "own-price-missing",
    );
  });

  it("clears a sale to three nulls, and names the old one in the event", async () => {
    const { database, calls } = createDatabase({
      variantBefore: {
        sellingGrossPrice: new Prisma.Decimal("9990"),
        sellingPriceCurrency: "HUF",
        sellingSaleGrossPrice: SALE.grossPrice,
        sellingSaleStartsAt: SALE.startsAt,
        sellingSaleEndsAt: SALE.endsAt,
      },
    });
    await new ProductRepository(database).setVariantSale(
      "product-1",
      "variant-1",
      null,
    );
    const write = calls.find((call) => call.operation === "variantUpdateMany")
      ?.args as { data: Record<string, unknown> };
    assert.deepEqual(write.data, {
      sellingSaleGrossPrice: null,
      sellingSaleStartsAt: null,
      sellingSaleEndsAt: null,
    });
    const event = calls.find((call) => call.operation === "event")?.args as {
      data: { eventType: string; payload: { from: unknown; to: unknown } };
    };
    assert.equal(event.data.eventType, "product.variant.sale.cleared");
    assert.deepEqual(event.data.payload.from, {
      grossPrice: "7990",
      startsAt: "2026-11-10T00:00:00.000Z",
      endsAt: "2026-11-17T00:00:00.000Z",
    });
    assert.equal(event.data.payload.to, null);
  });

  it("writes no sale on a variant of another product", async () => {
    const { database, calls } = createDatabase({ variantBefore: null });
    assert.equal(
      await new ProductRepository(database).setVariantSale(
        "product-1",
        "variant-x",
        SALE,
      ),
      null,
    );
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["variantFindFirst"],
    );
  });

  it("refuses a regular price at or below a running or a future sale, and lets it under an expired one (barracuda, #2147)", async () => {
    const most = new Date("2026-11-12T00:00:00.000Z");
    const windows = {
      running: { startsAt: SALE.startsAt, endsAt: SALE.endsAt },
      future: {
        startsAt: new Date("2026-11-20T00:00:00.000Z"),
        endsAt: new Date("2026-11-27T00:00:00.000Z"),
      },
      expired: {
        startsAt: new Date("2026-10-01T00:00:00.000Z"),
        endsAt: new Date("2026-10-08T00:00:00.000Z"),
      },
    };
    for (const [name, window] of Object.entries(windows))
      for (const price of ["7990", "7000"]) {
        const { database, calls } = createDatabase({
          variantBefore: {
            sellingGrossPrice: new Prisma.Decimal("9990"),
            sellingPriceCurrency: "HUF",
            sellingSaleGrossPrice: SALE.grossPrice,
            sellingSaleStartsAt: window.startsAt,
            sellingSaleEndsAt: window.endsAt,
          },
        });
        const save = () =>
          new ProductRepository(database).setVariantSellingPrice(
            "product-1",
            "variant-1",
            new Prisma.Decimal(price),
            undefined,
            most,
          );
        if (name === "expired") {
          assert.ok(await save(), `${name} ${price}`);
          assert.ok(
            calls.some((call) => call.operation === "variantUpdateMany"),
            `${name} ${price}`,
          );
        } else {
          await assert.rejects(
            save,
            (error: unknown) =>
              error instanceof VariantSaleConflict &&
              error.code === "sale-not-lower",
            `${name} ${price}`,
          );
          assert.deepEqual(
            calls.map((call) => call.operation),
            ["variantFindFirst"],
            `${name} ${price}`,
          );
        }
      }
  });

  // T4.1-D3 sale slice 2: the row says what the shop shows, and during a running sale the shop shows the sale price
  it("a regular price saved during a running sale writes the sale price into its history row; outside it, none", async () => {
    for (const [most, sale] of [
      [new Date("2026-11-12T00:00:00.000Z"), SALE.grossPrice.toString()],
      [SALE.endsAt, null],
    ] as const) {
      const { database, calls } = createDatabase({
        variantBefore: {
          sellingGrossPrice: new Prisma.Decimal("9990"),
          sellingPriceCurrency: "HUF",
          sellingSaleGrossPrice: SALE.grossPrice,
          sellingSaleStartsAt: SALE.startsAt,
          sellingSaleEndsAt: SALE.endsAt,
        },
      });
      await new ProductRepository(database).setVariantSellingPrice(
        "product-1",
        "variant-1",
        new Prisma.Decimal("10990"),
        undefined,
        most,
      );
      const created = calls.find((call) => call.operation === "historyCreate")
        ?.args as { data: { saleGrossPrice: Prisma.Decimal | null } };
      assert.equal(
        created.data.saleGrossPrice?.toString() ?? null,
        sale,
        most.toISOString(),
      );
    }
  });

  it("starts a first own price in forint and still writes no duplicate history", async () => {
    const { database, calls } = createDatabase({
      variantBefore: {
        sellingGrossPrice: null,
        sellingPriceCurrency: null,
        ...NO_SALE,
      },
      lastOwnPriceRow: {
        currency: "HUF",
        netPrice: null,
        grossPrice: new Prisma.Decimal("12990"),
        saleNetPrice: null,
        saleGrossPrice: null,
      } as ArKep,
    });
    await new ProductRepository(database).setVariantSellingPrice(
      "product-1",
      "variant-1",
      new Prisma.Decimal("12990"),
    );

    const write = calls.find((call) => call.operation === "variantUpdateMany")
      ?.args as { data: { sellingPriceCurrency: string } };
    assert.equal(write.data.sellingPriceCurrency, "HUF");
    assert.equal(
      calls.some((call) => call.operation === "historyCreate"),
      false,
    );
    const event = calls.find((call) => call.operation === "event")?.args as {
      data: { payload: { from: string | null; history: string } };
    };
    assert.equal(event.data.payload.from, null);
    assert.equal(event.data.payload.history, "unchanged");
  });

  /**
   * THE UNAS-FOLLOWING SHIPPING FLAGS BECOME MANUAL (T4.1-D3, card af14c36e).
   * After the takeover the sync skips the product, so a flag whose source says
   * UNAS would never be refreshed again while still claiming to follow UNAS.
   * Only the UNAS-sourced flags move, the value is not written, and the event
   * names which flags moved.
   */
  it("turns the UNAS-sourced shipping flags manual, and names them in the event", async () => {
    const { database, calls } = createDatabase({
      shippingSources: {
        pickupOnlySource: "UNAS",
        foxpostForbiddenSource: "MANUAL",
        isHeavySource: "UNAS",
        isFrozenSource: "MANUAL",
      },
    });

    await new ProductRepository(database).takeCatalogAuthority(
      "product-1",
      "user-1",
    );

    const pin = calls.find((call) => call.operation === "shippingPin");
    assert.deepEqual(pin?.args, {
      where: { productId: "product-1" },
      data: { pickupOnlySource: "MANUAL", isHeavySource: "MANUAL" },
    });
    const event = calls.find((call) => call.operation === "event")?.args as {
      data: { payload: { shippingFlagsPinned?: string[] } };
    };
    assert.deepEqual(event.data.payload.shippingFlagsPinned, [
      "pickupOnly",
      "isHeavy",
    ]);
  });

  it("writes no shipping row when every flag is already manual", async () => {
    const { database, calls } = createDatabase({
      shippingSources: {
        pickupOnlySource: "MANUAL",
        foxpostForbiddenSource: "MANUAL",
        isHeavySource: "MANUAL",
        isFrozenSource: "MANUAL",
      },
    });

    await new ProductRepository(database).takeCatalogAuthority(
      "product-1",
      "user-1",
    );

    assert.equal(
      calls.some((call) => call.operation === "shippingPin"),
      false,
    );
    const event = calls.find((call) => call.operation === "event")?.args as {
      data: { payload: Record<string, unknown> };
    };
    assert.equal("shippingFlagsPinned" in event.data.payload, false);
  });

  /**
   * THE IMAGE EDITOR (T4.1-D3, slice 4): an alt text only on this product's image, the
   * order only as an exact permutation of the product's images; both step the
   * product's `updatedAt` (the projection's due query) and write an event.
   */
  it("sets an image's alt text on this product's image, and makes the product due", async () => {
    const { database, calls } = createDatabase();
    const result = await new ProductRepository(database).setImageAltText(
      "product-1",
      "img-2",
      "Kék Acropora, felülnézet",
      "user-1",
    );
    assert.ok(result);
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["imageUpdateMany", "transactionUpdate", "event", "transactionFind"],
    );
    assert.deepEqual(calls[0]?.args, {
      where: { id: "img-2", productId: "product-1" },
      data: { altText: "Kék Acropora, felülnézet" },
    });
    const event = calls[2]?.args as {
      data: { eventType: string; actorUserId: string; payload: unknown };
    };
    assert.equal(event.data.eventType, "product.image.alt-text.set");
    assert.deepEqual(event.data.payload, {
      imageId: "img-2",
      altText: "Kék Acropora, felülnézet",
    });
  });

  it("writes nothing else for an image of another product", async () => {
    const { database, calls } = createDatabase({ imageWriteCount: 0 });
    const result = await new ProductRepository(database).setImageAltText(
      "product-1",
      "img-x",
      null,
    );
    assert.equal(result, null);
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["imageUpdateMany"],
    );
  });

  it("orders the images by the given permutation", async () => {
    const { database, calls } = createDatabase();
    const result = await new ProductRepository(database).setImageOrder(
      "product-1",
      ["img-3", "img-1", "img-2"],
      "user-1",
    );
    assert.ok(result);
    assert.deepEqual(
      calls
        .filter((call) => call.operation === "imageUpdateMany")
        .map((call) => call.args),
      [
        {
          where: { id: "img-3", productId: "product-1" },
          data: { sortOrder: 0 },
        },
        {
          where: { id: "img-1", productId: "product-1" },
          data: { sortOrder: 1 },
        },
        {
          where: { id: "img-2", productId: "product-1" },
          data: { sortOrder: 2 },
        },
      ],
    );
    assert.ok(calls.some((call) => call.operation === "transactionUpdate"));
  });

  it("locks the product row before it reads the images it orders (barracuda, #2139)", async () => {
    const { database, calls } = createDatabase();
    await new ProductRepository(database).setImageOrder("product-1", [
      "img-1",
      "img-2",
      "img-3",
    ]);
    assert.deepEqual(calls[0], {
      operation: "lock",
      args: {
        sql: 'SELECT "id" FROM "Product" WHERE "id" = ? FOR UPDATE',
        values: ["product-1"],
      },
    });
  });

  /**
   * UPLOAD AND DELETE (T4.1-D3, slice 6): both under the product row's lock, an
   * upload at the end of the list as an OS-sourced row, a delete only of this
   * product's image, and both make the product due with an event.
   */
  it("adds an uploaded image at the end of the list, under the product lock", async () => {
    const { database, calls } = createDatabase();
    const result = await new ProductRepository(database).addUploadedImage(
      "product-1",
      {
        url: "os-upload:abc",
        storageKey: "products/product-1/doc-1",
        fileName: "kek.jpg",
      },
      async () => {
        calls.push({ operation: "storeFile", args: null });
      },
      "user-1",
    );
    assert.ok(result);
    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "lock",
        "storeFile",
        "imageAggregate",
        "imageCreate",
        "transactionUpdate",
        "event",
        "transactionFind",
      ],
    );
    assert.deepEqual(
      calls.find((call) => call.operation === "imageCreate")?.args,
      {
        data: {
          productId: "product-1",
          url: "os-upload:abc",
          storageKey: "products/product-1/doc-1",
          fileName: "kek.jpg",
          sortOrder: 5,
          source: "OS",
        },
        select: { id: true },
      },
    );
    const event = calls.find((call) => call.operation === "event")?.args as {
      data: { eventType: string; payload: unknown };
    };
    assert.equal(event.data.eventType, "product.image.uploaded");
    assert.deepEqual(event.data.payload, {
      imageId: "img-new",
      fileName: "kek.jpg",
    });
  });

  it("gives the upload transaction a timeout above Prisma's 5 s default (barracuda, #2145)", async () => {
    const { database, txOptions } = createDatabase();
    await new ProductRepository(database).addUploadedImage(
      "product-1",
      {
        url: "os-upload:abc",
        storageKey: "products/product-1/doc-1",
        fileName: "kek.jpg",
      },
      async () => {},
    );
    assert.deepEqual(txOptions, [{ timeout: UPLOAD_TRANSACTION_TIMEOUT_MS }]);
    assert.ok(UPLOAD_TRANSACTION_TIMEOUT_MS > 5_000);
  });

  it("gives the first uploaded image sortOrder 0", async () => {
    const { database, calls } = createDatabase({ maxSortOrder: null });
    await new ProductRepository(database).addUploadedImage(
      "product-1",
      {
        url: "os-upload:abc",
        storageKey: "products/product-1/doc-1",
        fileName: "kek.jpg",
      },
      async () => {},
    );
    const create = calls.find((call) => call.operation === "imageCreate")
      ?.args as { data: { sortOrder: number } };
    assert.equal(create.data.sortOrder, 0);
  });

  it("removes this product's image and returns the removed row", async () => {
    const { database, calls } = createDatabase();
    const result = await new ProductRepository(database).removeImage(
      "product-1",
      "img-2",
      "user-1",
    );
    assert.equal(result?.removed.url, "os-upload:abc");
    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "lock",
        "imageFindFirst",
        "imageDeleteMany",
        "transactionUpdate",
        "event",
        "transactionFind",
      ],
    );
    assert.deepEqual(
      calls.find((call) => call.operation === "imageDeleteMany")?.args,
      { where: { id: "img-2", productId: "product-1" } },
    );
  });

  it("removes nothing for an image of another product", async () => {
    const { database, calls } = createDatabase({ foundImage: null });
    const result = await new ProductRepository(database).removeImage(
      "product-1",
      "img-x",
    );
    assert.equal(result, null);
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["lock", "imageFindFirst"],
    );
  });

  it("releases an image file only under the lock, and only with no row left (barracuda, #2142)", async () => {
    const free = createDatabase({ foundImage: null });
    let released = 0;
    assert.equal(
      await new ProductRepository(free.database).releaseImageFileIfUnused(
        "product-1",
        "os-upload:abc",
        async () => {
          free.calls.push({ operation: "releaseFile", args: null });
          released += 1;
        },
      ),
      true,
    );
    assert.deepEqual(
      free.calls.map((call) => call.operation),
      ["lock", "imageFindFirst", "releaseFile"],
    );
    assert.deepEqual((free.calls[1]?.args as { where: unknown }).where, {
      productId: "product-1",
      url: "os-upload:abc",
    });

    // egy közben újra feltöltött sor a fájlt megtartja
    const used = createDatabase();
    assert.equal(
      await new ProductRepository(used.database).releaseImageFileIfUnused(
        "product-1",
        "os-upload:abc",
        async () => {
          released += 1;
        },
      ),
      false,
    );
    assert.equal(released, 1);
  });

  it("reads an image row only within the product", async () => {
    const { database, calls } = createDatabase();
    await new ProductRepository(database).findImage("product-1", "img-2");
    assert.deepEqual(
      (
        calls.find((call) => call.operation === "imageRead")?.args as {
          where: unknown;
        }
      ).where,
      { id: "img-2", productId: "product-1" },
    );
  });

  it("writes no order unless every own image is there exactly once", async () => {
    for (const ids of [
      ["img-1", "img-2"],
      ["img-1", "img-2", "img-2"],
      ["img-1", "img-2", "img-x"],
      ["img-1", "img-2", "img-3", "img-x"],
    ]) {
      const { database, calls } = createDatabase();
      const result = await new ProductRepository(database).setImageOrder(
        "product-1",
        ids,
      );
      assert.equal(result, null, ids.join(","));
      assert.deepEqual(
        calls.map((call) => call.operation),
        ["lock", "imageFindMany"],
        ids.join(","),
      );
    }
  });

  it("writes no event when the product was already ours", async () => {
    const { database, calls } = createDatabase({ authorityUpdateCount: 0 });
    const repository = new ProductRepository(database);

    const result = await repository.takeCatalogAuthority("product-1", "user-1");

    assert.equal(result.changed, false);
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["productUpdateMany", "transactionFind"],
    );
  });

  /**
   * A switch back to UNAS is not this method, and a repeated takeover is not
   * a takeover: neither may touch a price. The copy runs only on the call
   * that actually moved the authority.
   */
  it("prices nothing when the product was already ours", async () => {
    const { database, calls } = createDatabase({ authorityUpdateCount: 0 });
    const repository = new ProductRepository(database);

    await repository.takeCatalogAuthority("product-1", "user-1");

    assert.deepEqual(
      calls
        .map((call) => call.operation)
        .filter((operation) =>
          ["mirrorFind", "variantFindMany", "variantUpdateMany"].includes(
            operation,
          ),
        ),
      [],
    );
  });

  it("replaces the application-level primary category", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    await repository.update("product-1", { primaryCategoryId: "category-2" });

    assert.deepEqual(
      calls.map((call) => call.operation),
      [
        "transactionUpdate",
        "categoryUpdateMany",
        "categoryUpsert",
        // A dokumentum a KATEGORIA-IRAS UTAN keszul, kulonben a facets sav
        // az elozo kategoriat vinne tovabb.
        "transactionFind",
        "searchDocumentUpsert",
        "transactionFind",
      ],
    );
  });

  /**
   * A VASAROLHATOSAG ELJUT A TERMEK SORAIG.
   *
   * A `webshopSellable` a fában eddig HAT helyen szerepelt, MIND OLVASASKENT
   * (medusa-projekcio, publikacios szabaly, cli, tesztek) -- semmi nem tudta
   * igazra allitani. A hianyzo lepes NEM a mezo volt, hanem az iras: a
   * modosito ut TETELES mezolistat ir, es ez nem volt kozte. Ez az allitas azt
   * a listat orzi: ha valaki kiveszi a sort, a kapcsolo tovabbra is LATSZIK a
   * feluleten, es a mentes is sikerul -- csak nem tortenik semmi.
   */
  it("carries the purchasable flag into the product row", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    await repository.update("product-1", { webshopSellable: true });

    const updateArgs = calls.find(
      (call) => call.operation === "transactionUpdate",
    )?.args as { data: { webshopSellable?: boolean } };
    assert.equal(updateArgs.data.webshopSellable, true);
  });

  /**
   * ES A HAMIS UGYANIGY ELJUT. Kulon allitas, mert egy `if (input.x)` alaku
   * iras a bekapcsolast atengedne, a KIkapcsolast pedig csendben elnyelne --
   * es akkor egy vasarolhato termeket nem lehetne visszavenni a webshopbol.
   */
  it("carries a cleared purchasable flag too, not just a set one", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    await repository.update("product-1", { webshopSellable: false });

    const updateArgs = calls.find(
      (call) => call.operation === "transactionUpdate",
    )?.args as { data: { webshopSellable?: boolean } };
    assert.equal(updateArgs.data.webshopSellable, false);
  });

  it("writes placement needs only through the local datasheet upsert", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    await repository.update("product-1", {
      fenyIgeny: "EROS",
      aramlasIgeny: "KOZEPES",
    });

    const updateArgs = calls.find(
      (call) => call.operation === "transactionUpdate",
    )?.args as {
      data: {
        datasheet?: {
          upsert?: {
            create?: { fenyIgeny?: string; aramlasIgeny?: string };
            update?: { fenyIgeny?: string; aramlasIgeny?: string };
          };
        };
      };
    };
    // a placement need is a husbandry fact: writing one also nulls the verification columns (V2.2)
    assert.deepEqual(updateArgs.data.datasheet?.upsert?.create, {
      fenyIgeny: "EROS",
      aramlasIgeny: "KOZEPES",
      ellenorizveAt: null,
      ellenorizteUserId: null,
    });
    assert.deepEqual(updateArgs.data.datasheet?.upsert?.update, {
      fenyIgeny: "EROS",
      aramlasIgeny: "KOZEPES",
      ellenorizveAt: null,
      ellenorizteUserId: null,
    });
  });

  /*
    A NEVEK AZ ADATLAPON (kartya 20b0dd47, S2). MI PIROSIT: a nev nem a helyi adatlap-upserten at megy; a nev nincs
    levagva; az ures nev nem null (a torles elmarad); egy nev-frissites a masik ket nevet es az elhelyezesi igenyt is
    nullazza vagy beirja (csak az adott mezo kerul az upsertbe); adatlap-irast general akkor is, ha egy nev sem adott.
  */
  it("writes the names only through the local datasheet upsert, trimmed, and only the given ones", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    await repository.update("product-1", {
      angolNev: "  Staghorn coral ",
      nemetNev: "",
    });

    const updateArgs = calls.find(
      (call) => call.operation === "transactionUpdate",
    )?.args as {
      data: {
        datasheet?: {
          upsert?: { create?: unknown; update?: unknown };
        };
      };
    };
    const expected = { angolNev: "Staghorn coral", nemetNev: null };
    assert.deepEqual(updateArgs.data.datasheet?.upsert?.create, expected);
    assert.deepEqual(updateArgs.data.datasheet?.upsert?.update, expected);
  });

  it("searches the Hungarian, English and German names of the datasheet too", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    await repository.list({ page: 1, pageSize: 10, search: "geweih" });

    const where = (
      calls.find((call) => call.operation === "findMany")?.args as {
        where: { AND?: { OR?: Record<string, unknown>[] }[] };
      }
    ).where;
    // one word, one AND member: its OR holds the fields (card 2c24953c)
    const datasheet = where.AND?.flatMap((member) => member.OR ?? []).find(
      (clause) => "datasheet" in clause,
    ) as
      | {
          datasheet: {
            is: { OR: Record<string, { contains: string; mode: string }>[] };
          };
        }
      | undefined;
    assert.ok(datasheet, "a datasheet clause must be part of the search");
    assert.deepEqual(
      datasheet.datasheet.is.OR.map((clause) => Object.keys(clause)[0]).sort(),
      ["angolNev", "magyarNev", "nemetNev"],
    );
    for (const clause of datasheet.datasheet.is.OR) {
      const condition = Object.values(clause)[0]!;
      assert.equal(condition.contains, "geweih");
      assert.equal(condition.mode, "insensitive");
    }
  });

  /*
    A MEGTAGADAS ES A KITOLTOTT NEV (barracuda, #2357): egy NEM ures nev feloldja a mezo megtagadasat ugyanabban a
    tranzakcioban (a "kitoltve ES megtagadva" par nem keletkezhet); a torles (null vagy ures) nem nyul a megtagadashoz;
    csak a kitoltott nevek mezoi oldodnak fel, a tobbi megtagadas marad.
  */
  it("resolves the refusal of a name that is filled, and only of that name's field, and keeps the trace in a domain event", async () => {
    const refusedAt = new Date("2026-09-01T08:00:00.000Z");
    const { database, calls } = createDatabase({
      refusals: [
        {
          mezo: "ANGOL_NEV",
          indok: "Nincs forras az angol nevre.",
          oka: "NINCS_FORRAS",
          createdAt: refusedAt,
        },
        {
          mezo: "MAGYAR_NEV",
          indok: "Dontesre var.",
          oka: "DONTESRE_VAR",
          createdAt: refusedAt,
        },
      ],
    });
    const repository = new ProductRepository(database);
    await repository.update("product-1", {
      angolNev: "Staghorn coral",
      nemetNev: "",
    });

    // only the filled name's field is asked about and deleted (the cleared German name and the other refusal stay)
    const asked = calls.find((call) => call.operation === "refusalFindMany");
    assert.deepEqual((asked!.args as { where: unknown }).where, {
      datasheet: { productId: "product-1" },
      mezo: { in: ["ANGOL_NEV"] },
    });
    const deleted = calls.filter(
      (call) => call.operation === "refusalDeleteMany",
    );
    assert.equal(deleted.length, 1);
    assert.deepEqual(deleted[0]!.args, {
      where: {
        datasheet: { productId: "product-1" },
        mezo: { in: ["ANGOL_NEV"] },
      },
    });
    // the trace: field, reason, cause and the day it was refused, in one event
    const event = calls.find((call) => call.operation === "event")!.args as {
      data: { eventType: string; aggregateId: string; payload: unknown };
    };
    assert.equal(event.data.eventType, "product.datasheet.refusal-resolved");
    assert.equal(event.data.aggregateId, "product-1");
    assert.deepEqual(event.data.payload, {
      resolved: [
        {
          field: "ANGOL_NEV",
          reason: "Nincs forras az angol nevre.",
          cause: "NINCS_FORRAS",
          refusedAt: "2026-09-01T08:00:00.000Z",
        },
      ],
    });
  });

  it("deletes and records nothing when the filled name had no refusal", async () => {
    const { database, calls } = createDatabase();
    await new ProductRepository(database).update("product-1", {
      angolNev: "Staghorn coral",
    });
    assert.equal(
      calls.filter((call) => call.operation === "refusalDeleteMany").length,
      0,
    );
    assert.equal(calls.filter((call) => call.operation === "event").length, 0);
  });

  it("leaves the refusals alone when a name is only cleared or no name is given", async () => {
    const cleared = createDatabase();
    await new ProductRepository(cleared.database).update("product-1", {
      magyarNev: null,
    });
    assert.equal(
      cleared.calls.filter((call) => call.operation === "refusalDeleteMany")
        .length,
      0,
    );
    const placement = createDatabase();
    await new ProductRepository(placement.database).update("product-1", {
      fenyIgeny: "EROS",
    });
    assert.equal(
      placement.calls.filter((call) => call.operation === "refusalDeleteMany")
        .length,
      0,
    );
  });

  /*
    A NEVEK KOZVETLEN IRASA (kartya 20b0dd47). MI PIROSIT: a nev a termek sorara (product.update) megy, es a termek
    updatedAt-je lep (a vetites esedekesseg-jele: a nev a boltba vinne a termeket); az upsert nem a termek azonositojara
    kulcsolt; a nev nincs levagva, az ures nev nem null; a kitoltott nev megtagadasa az iro azonositojaval oldodik; a
    hianyzo termeknel iras tortenik; nev nelkul adatlap-iras jon letre.
  */
  it("writes the names straight to the datasheet row, trimmed, without touching the product row", async () => {
    const { database, calls } = createDatabase();
    const detail = await new ProductRepository(database).updateDatasheetNames(
      "product-1",
      { angolNev: "  Staghorn coral ", nemetNev: "" },
      "user-1",
    );
    assert.ok(detail);
    const upsert = calls.find((call) => call.operation === "datasheetUpsert")!
      .args as { where: unknown; create: unknown; update: unknown };
    assert.deepEqual(upsert.where, { productId: "product-1" });
    assert.deepEqual(upsert.create, {
      productId: "product-1",
      angolNev: "Staghorn coral",
      nemetNev: null,
    });
    assert.deepEqual(upsert.update, {
      angolNev: "Staghorn coral",
      nemetNev: null,
    });
    // the product row is NOT written: its updatedAt is the projection's due signal
    assert.equal(
      calls.filter((call) => call.operation === "transactionUpdate").length,
      0,
    );
  });

  /*
    A TARTASI BLOK ELLENORZESE MASIK IRASI UTON (V2.2, barracuda #2374). MI PIROSIT: a nevek vegpontjan a magyar nev cserejekor
    az ellenorzes megmarad; az altalanos frissiteseben a fenyigeny vagy az aramlasigeny cserejekor megmarad; az angol vagy a
    nemet nev irasa visszavon (nem tartasi teny); ugyanannak az erteknek a visszairasa visszavon; az ellenorzes nelkuli soron
    naplosor keletkezik; a visszavonas naplo nelkul marad.
  */
  const VERIFIED_SHEET = {
    magyarNev: "Szarvkorall",
    fenyIgeny: "KOZEPES",
    aramlasIgeny: "KOZEPES",
    ellenorizveAt: new Date("2026-11-10T10:00:00.000Z"),
    ellenorizteUserId: "user-9",
  };
  const upsertOf = (calls: Array<{ operation: string; args: unknown }>) =>
    calls.find((call) => call.operation === "datasheetUpsert")!.args as {
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    };
  const WITHDRAWN = { ellenorizveAt: null, ellenorizteUserId: null };

  it("a changed Hungarian name on the names path withdraws the husbandry verification and logs it", async () => {
    const { database, calls } = createDatabase({
      storedDatasheet: VERIFIED_SHEET,
    });
    await new ProductRepository(database).updateDatasheetNames(
      "product-1",
      { magyarNev: "Agancskorall" },
      "user-1",
    );
    const upsert = upsertOf(calls);
    assert.deepEqual(upsert.update, {
      magyarNev: "Agancskorall",
      ...WITHDRAWN,
    });
    assert.deepEqual(upsert.create, {
      productId: "product-1",
      magyarNev: "Agancskorall",
      ...WITHDRAWN,
    });
    const audit = calls.find((call) => call.operation === "audit")!.args as {
      data: {
        userId: string;
        action: string;
        metadata: { changed: string[]; via: string };
      };
    };
    assert.equal(audit.data.action, "product_husbandry.verification-withdrawn");
    assert.equal(audit.data.userId, "user-1");
    assert.deepEqual(audit.data.metadata.changed, ["magyarNev"]);
    assert.equal(audit.data.metadata.via, "names");
    const events = calls.filter(
      (call) =>
        call.operation === "event" &&
        (call.args as { data: { eventType: string } }).data.eventType ===
          "product.husbandry.verification-withdrawn",
    );
    assert.equal(events.length, 1);
    // the withdrawal changes what the shop may say, and the round picks products by their timestamps (V2.2 S3)
    const touched = calls.filter(
      (call) => call.operation === "productUpdateMany",
    );
    assert.equal(touched.length, 1);
    assert.ok(
      (touched[0]!.args as { data: { updatedAt: unknown } }).data
        .updatedAt instanceof Date,
    );
  });

  it("a changed light or flow need on the general update withdraws it too", async () => {
    const { database, calls } = createDatabase({
      storedDatasheet: VERIFIED_SHEET,
    });
    await new ProductRepository(database).update("product-1", {
      fenyIgeny: "EROS",
    });
    const updateArgs = calls.find(
      (call) => call.operation === "transactionUpdate",
    )?.args as {
      data: {
        datasheet: {
          upsert: { create: unknown; update: unknown };
        };
      };
    };
    assert.deepEqual(updateArgs.data.datasheet.upsert.update, {
      fenyIgeny: "EROS",
      ...WITHDRAWN,
    });
    assert.deepEqual(updateArgs.data.datasheet.upsert.create, {
      fenyIgeny: "EROS",
      ...WITHDRAWN,
    });
    assert.equal(calls.filter((call) => call.operation === "audit").length, 1);
  });

  it("an English or German name write does not withdraw it, and reads nothing", async () => {
    const { database, calls } = createDatabase({
      storedDatasheet: VERIFIED_SHEET,
    });
    await new ProductRepository(database).updateDatasheetNames(
      "product-1",
      { angolNev: "Staghorn coral", nemetNev: "Hirschgeweihkoralle" },
      "user-1",
    );
    assert.deepEqual(upsertOf(calls).update, {
      angolNev: "Staghorn coral",
      nemetNev: "Hirschgeweihkoralle",
    });
    assert.equal(calls.filter((call) => call.operation === "audit").length, 0);
    assert.equal(
      calls.filter((call) => call.operation === "datasheetFind").length,
      0,
    );
  });

  it("writing back the SAME value moves nothing and keeps the verification", async () => {
    const { database, calls } = createDatabase({
      storedDatasheet: VERIFIED_SHEET,
    });
    await new ProductRepository(database).updateDatasheetNames(
      "product-1",
      { magyarNev: "Szarvkorall" },
      "user-1",
    );
    assert.deepEqual(upsertOf(calls).update, { magyarNev: "Szarvkorall" });
    assert.equal(calls.filter((call) => call.operation === "audit").length, 0);
    assert.equal(
      calls.filter((call) => call.operation === "productUpdateMany").length,
      0,
    );
  });

  it("a block that was not verified has nothing to log, but the columns are nulled all the same (a verification committed in between cannot survive)", async () => {
    for (const storedDatasheet of [
      null,
      { ...VERIFIED_SHEET, ellenorizveAt: null, ellenorizteUserId: null },
    ]) {
      const { database, calls } = createDatabase({ storedDatasheet });
      await new ProductRepository(database).updateDatasheetNames(
        "product-1",
        { magyarNev: "Agancskorall" },
        "user-1",
      );
      assert.deepEqual(upsertOf(calls).update, {
        magyarNev: "Agancskorall",
        ...WITHDRAWN,
      });
      assert.equal(
        calls.filter((call) => call.operation === "audit").length,
        0,
      );
    }
  });

  it("the names write takes only the three names: a placement need handed to it by an internal caller is not written", async () => {
    const { database, calls } = createDatabase();
    await new ProductRepository(database).updateDatasheetNames("product-1", {
      angolNev: "Staghorn coral",
      fenyIgeny: "EROS",
      aramlasIgeny: "GYENGE",
    } as never);
    const upsert = calls.find((call) => call.operation === "datasheetUpsert")!
      .args as {
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    };
    assert.deepEqual(upsert.update, { angolNev: "Staghorn coral" });
    assert.deepEqual(upsert.create, {
      productId: "product-1",
      angolNev: "Staghorn coral",
    });
  });

  it("resolves a refusal with the writer as the actor, and does nothing for a missing product or an empty write", async () => {
    const refused = createDatabase({
      refusals: [
        {
          mezo: "NEMET_NEV",
          indok: "Dontesre var.",
          oka: "DONTESRE_VAR",
          createdAt: new Date("2026-09-01T08:00:00.000Z"),
        },
      ],
    });
    await new ProductRepository(refused.database).updateDatasheetNames(
      "product-1",
      { nemetNev: "Steinkoralle" },
      "user-1",
    );
    const event = refused.calls.find((call) => call.operation === "event")!
      .args as { data: { eventType: string; actorUserId: string | null } };
    assert.equal(event.data.eventType, "product.datasheet.refusal-resolved");
    assert.equal(event.data.actorUserId, "user-1");

    const missing = createDatabase({ missingProduct: true });
    assert.equal(
      await new ProductRepository(missing.database).updateDatasheetNames(
        "nope",
        { magyarNev: "x" },
      ),
      null,
    );
    assert.equal(
      missing.calls.filter((call) => call.operation === "datasheetUpsert")
        .length,
      0,
    );

    const empty = createDatabase();
    await new ProductRepository(empty.database).updateDatasheetNames(
      "product-1",
      {},
    );
    assert.equal(
      empty.calls.filter((call) => call.operation === "datasheetUpsert").length,
      0,
    );
  });

  it("does not touch the datasheet when no datasheet field is given", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    await repository.update("product-1", { name: "Reef Salt 2" });

    const updateArgs = calls.find(
      (call) => call.operation === "transactionUpdate",
    )?.args as { data: { datasheet?: unknown } };
    assert.equal(updateArgs.data.datasheet, undefined);
  });

  it("applies pagination and catalog filters", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);

    const result = await repository.list({
      page: 2,
      pageSize: 10,
      search: "salt",
      active: true,
      brandId: "brand-1",
      categoryId: "category-1",
    });

    const findArgs = calls.find((call) => call.operation === "findMany")
      ?.args as { skip: number; take: number; where: Record<string, unknown> };
    assert.equal(findArgs.skip, 10);
    assert.equal(findArgs.take, 10);
    assert.equal(findArgs.where.isActive, true);
    assert.deepEqual(findArgs.where.categories, {
      some: { categoryId: "category-1" },
    });
    assert.equal(result.pagination.totalPages, 3);
    assert.equal(result.items[0]?.primarySku, "REEF-SALT-01");
    assert.equal(result.items[0]?.origin, "UNAS");
    assert.equal(result.items[0]?.catalogAuthority, "UNAS");
    assert.equal(
      result.items[0]?.primaryCategory?.name,
      "Tengeri akvarisztika",
    );
    assert.equal(result.items[0]?.thumbnail?.sortOrder, 1);
    assert.equal(result.items[0]?.unasListing?.externalStatus, "3");
    assert.equal(result.items[0]?.grossPrice, "1270");
    assert.equal(result.items[0]?.saleGrossPrice, null);
    assert.equal(result.items[0]?.stockOnHand, "6");
  });

  /**
   * The webshop list asks for the products carried on the channel, and that
   * is what a listing row records. Publication is deliberately not part of
   * the test: nothing writes `isPublished`, so it is false on every row, and
   * a filter on it would answer with an empty shop. The screen shows the
   * channel's own status instead, which the sync does keep up to date.
   */
  it("narrows the list to the products listed on a channel, by listing and not by publication", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);

    await repository.list({ page: 1, pageSize: 20, listedOn: "UNAS" });

    const findArgs = calls.find((call) => call.operation === "findMany")
      ?.args as { where: Record<string, unknown> };
    assert.deepEqual(findArgs.where.channelListings, {
      some: { channel: "UNAS" },
    });
    assert.equal(
      JSON.stringify(findArgs.where).includes("isPublished"),
      false,
      "publication must not be part of the filter",
    );
  });

  /*
    THE HUSBANDRY FILTER AND STATE OF THE LIST (V2.2 S6). WHAT TURNS THIS RED: the filter put at the top level where the search's OR
    stands (one would replace the other); no filter and a condition anyway; a row of a live animal without its husbandry state, or of an
    accessory with one.
  */
  /*
    WORD BY WORD (card 2c24953c): a stored double space hid a name typed with single spaces. WHAT TURNS IT RED: the term searched
    as one string again, a word left out, an empty word from a double space, or a word that does not reach the name, the SKU and
    the three datasheet names.
  */
  it("searches word by word: every word must be found, each in any of the fields", async () => {
    const { database, calls } = createDatabase();
    await new ProductRepository(database).list({
      page: 1,
      pageSize: 10,
      search: " red  sea\u00a0reef ",
    });
    const where = (
      calls.find((call) => call.operation === "findMany")?.args as {
        where: { OR?: unknown; AND?: { OR: Record<string, unknown>[] }[] };
      }
    ).where;
    assert.equal(where.OR, undefined, "no whole-term OR at the top");
    assert.deepEqual(
      where.AND?.map((member) => member.OR[0]),
      ["red", "sea", "reef"].map((word) => ({
        name: { contains: word, mode: "insensitive" },
      })),
    );
    for (const member of where.AND ?? [])
      assert.deepEqual(
        member.OR.map((clause) => Object.keys(clause)[0]),
        ["name", "variants", "datasheet"],
      );
  });

  it("puts the husbandry filter and the search's words in the one AND, and asks for nothing without them", async () => {
    const withBoth = createDatabase();
    await new ProductRepository(withBoth.database).list({
      page: 1,
      pageSize: 10,
      search: "geweih",
      husbandry: "unverified",
    });
    const where = (
      withBoth.calls.find((call) => call.operation === "findMany")?.args as {
        where: { OR?: unknown[]; AND?: unknown[] };
      }
    ).where;
    assert.equal(where.OR, undefined, "the search is no longer a top OR");
    assert.equal(
      where.AND?.length,
      3,
      "the filter's two members and the one word's member",
    );

    const without = createDatabase();
    await new ProductRepository(without.database).list({
      page: 1,
      pageSize: 10,
    });
    const bare = (
      without.calls.find((call) => call.operation === "findMany")?.args as {
        where: Record<string, unknown>;
      }
    ).where;
    assert.equal("AND" in bare, false);
  });

  it("gives each row its husbandry state: null for a product that is not a live animal", async () => {
    const { database } = createDatabase();
    const result = await new ProductRepository(database).list({
      page: 1,
      pageSize: 10,
    });
    assert.ok(result.items.length > 0);
    for (const item of result.items) assert.ok("husbandry" in item);
  });

  it("leaves the list alone when no channel is asked for", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);

    await repository.list({ page: 1, pageSize: 20 });

    const findArgs = calls.find((call) => call.operation === "findMany")
      ?.args as { where: Record<string, unknown> };
    assert.equal(findArgs.where.channelListings, undefined);
  });

  it("returns category, raw channel status and images in detail order", async () => {
    const { database } = createDatabase();
    const repository = new ProductRepository(database);
    const detail = await repository.findById("product-1");

    assert.equal(detail?.categories[0]?.isPrimary, true);
    assert.equal(detail?.channelListings[0]?.externalStatus, "3");
    assert.deepEqual(
      detail?.images.map((image) => image.sortOrder),
      [1, 2],
    );
    assert.equal(detail?.unasMirror?.externalId, "159850145");
    assert.equal(detail?.unasMirror?.grossPrice, "1270");
    assert.equal(detail?.unasMirror?.reportedStock, "7.5");
    assert.equal(detail?.variants[0]?.manufacturerPartNumber, "MPN-1");
    // THE BILLING EDITOR READS THESE TWO to pre-fill a line (2026-09-30): our
    // own gross price on the variant, and the shop's VAT rate on the mirror.
    assert.equal(detail?.variants[0]?.sellingGrossPrice, "1524");
    assert.equal(detail?.variants[0]?.sellingPriceCurrency, "HUF");
    assert.equal(detail?.unasMirror?.vatRate, "27");
    assert.equal(detail?.variants[0]?.extension?.minimumStock, "2");
  });

  it("soft archives instead of deleting", async () => {
    const { database, calls } = createDatabase();
    const repository = new ProductRepository(database);
    await repository.archive("product-1");

    const updateArgs = calls.find(
      (call) => call.operation === "transactionUpdate",
    )?.args as { data: { isActive: boolean; archivedAt: Date } };
    assert.equal(updateArgs.data.isActive, false);
    assert.ok(updateArgs.data.archivedAt instanceof Date);

    /**
     * AZ `isActive` A KERESHETOSEG EGYIK FELE, ezert a levetel ugyanabban a
     * tranzakcioban irja at a dokumentumot is. Enelkul az egyensuly-ellenorzes
     * ket szama MINDEN archivalas utan elterne, es az az ellenorzes, ami a
     * nema hibat keresi, maga valna zajossa.
     */
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["transactionUpdate", "transactionFind", "searchDocumentUpsert"],
    );
  });

  it("returns hierarchical category and ordered brand options", async () => {
    const { database } = createDatabase();
    const repository = new ProductRepository(database);

    assert.deepEqual(await repository.listCategoryOptions(), [
      { id: "root", label: "Világítás" },
      { id: "child", label: "Világítás / LED lámpák" },
    ]);
    assert.deepEqual(await repository.listBrandOptions(), [
      { id: "brand-1", label: "Aqua Medic" },
      { id: "brand-2", label: "Red Sea" },
    ]);
  });
});

/*
  A HELYI TERMÉK KÉSZLETKEZELÉSE ÉS MÉRTÉKEGYSÉGE (acrobot 71040, kártya 94f8e5d0). MI PIROSÍT: ha a tiltott átkapcsolás mégis írna (a tiltásnál NEM lehet termék-írás, domain esemény);
  ha az egyértelmű átkapcsolás nem írna, vagy az esemény kimaradna; ha az azonos érték írna; ha a szabály nem a termék változatainak készletét, mozgását és eladásait kérdezné.
*/
describe("ProductRepository.setStockTracked and setVariantUnit", () => {
  const local = (stockTracked: boolean) => ({
    origin: "LOCAL",
    catalogAuthority: "ACROPORA",
    stockTracked,
  });
  const writes = (calls: Array<{ operation: string }>) =>
    calls.filter((call) =>
      ["transactionUpdate", "event", "variantUpdateMany"].includes(
        call.operation,
      ),
    );

  it("switches an empty local product off, writes the product and the event once", async () => {
    const { database, calls } = createDatabase({ localProduct: local(true) });
    const detail = await new ProductRepository(database).setStockTracked(
      "product-1",
      false,
      "user-1",
    );
    assert.ok(detail);
    assert.deepEqual(
      writes(calls).map((call) => call.operation),
      ["transactionUpdate", "event"],
    );
    const update = calls.find((call) => call.operation === "transactionUpdate")!
      .args as { data: { stockTracked: boolean } };
    assert.equal(update.data.stockTracked, false);
    const event = calls.find((call) => call.operation === "event")!.args as {
      data: { eventType: string; payload: { from: boolean; to: boolean } };
    };
    assert.equal(event.data.eventType, "product.stock-tracked.set");
    assert.deepEqual(event.data.payload, { from: true, to: false });
    // a szabály a termék VÁLTOZATAIN kérdez
    for (const operation of ["stockItemFind", "movementCount", "posSaleCount"])
      assert.deepEqual(
        (
          calls.find((call) => call.operation === operation)!.args as {
            where: { variant?: { productId: string } };
          }
        ).where.variant,
        { productId: "product-1" },
        operation,
      );
  });

  it("refuses a switch that stock, a movement or a till sale makes unclear, and writes nothing", async () => {
    const cases: Array<
      [
        boolean,
        Partial<{
          nonZeroStock: boolean;
          movementLines: number;
          posSaleLines: number;
        }>,
        string,
      ]
    > = [
      [true, { nonZeroStock: true }, "HAS_STOCK"],
      [true, { movementLines: 2 }, "HAS_MOVEMENTS"],
      [false, { posSaleLines: 1 }, "SOLD_WITHOUT_STOCK"],
    ];
    for (const [current, facts, code] of cases) {
      const { database, calls } = createDatabase({
        localProduct: local(current),
        stockFacts: {
          nonZeroStock: false,
          movementLines: 0,
          posSaleLines: 0,
          ...facts,
        },
      });
      await assert.rejects(
        () =>
          new ProductRepository(database).setStockTracked(
            "product-1",
            !current,
            "user-1",
          ),
        (error: unknown) =>
          error instanceof StockRuleConflict &&
          error.code === code &&
          error.detail.length > 40,
        code,
      );
      assert.deepEqual(writes(calls), [], code);
    }
  });

  it("refuses a UNAS product and a taken-over one", async () => {
    const cases: Array<[string, string]> = [
      ["UNAS", "UNAS"],
      ["UNAS", "ACROPORA"],
    ];
    for (const [origin, catalogAuthority] of cases) {
      const { database, calls } = createDatabase({
        localProduct: { origin, catalogAuthority, stockTracked: true },
      });
      await assert.rejects(
        () =>
          new ProductRepository(database).setStockTracked(
            "product-1",
            false,
            "user-1",
          ),
        (error: unknown) =>
          error instanceof StockRuleConflict && error.code === "NOT_LOCAL",
      );
      assert.deepEqual(writes(calls), []);
    }
  });

  it("an unchanged value writes nothing", async () => {
    const { database, calls } = createDatabase({
      localProduct: local(false),
      stockFacts: { nonZeroStock: true, movementLines: 4, posSaleLines: 4 },
    });
    assert.ok(
      await new ProductRepository(database).setStockTracked(
        "product-1",
        false,
        "user-1",
      ),
    );
    assert.deepEqual(writes(calls), []);
  });

  it("returns null for a missing product", async () => {
    const { database } = createDatabase({ missingProduct: true });
    assert.equal(
      await new ProductRepository(database).setStockTracked("x", false),
      null,
    );
  });

  it("sets the unit of an empty local product's variant with an event, and refuses it with stock", async () => {
    const before = { unit: "db" } as unknown as VariantPriceBefore;
    const ok = createDatabase({
      localProduct: local(false),
      variantBefore: before,
    });
    assert.ok(
      await new ProductRepository(ok.database).setVariantUnit(
        "product-1",
        "variant-1",
        "l",
        "user-1",
      ),
    );
    assert.deepEqual(
      writes(ok.calls).map((call) => call.operation),
      ["variantUpdateMany", "transactionUpdate", "event"],
    );
    const refused = createDatabase({
      localProduct: local(true),
      variantBefore: before,
      stockFacts: { nonZeroStock: true, movementLines: 0, posSaleLines: 0 },
    });
    await assert.rejects(
      () =>
        new ProductRepository(refused.database).setVariantUnit(
          "product-1",
          "variant-1",
          "l",
          "user-1",
        ),
      (error: unknown) =>
        error instanceof StockRuleConflict && error.code === "HAS_STOCK",
    );
    assert.deepEqual(writes(refused.calls), []);
    const other = createDatabase({
      localProduct: local(false),
      variantBefore: null,
    });
    assert.equal(
      await new ProductRepository(other.database).setVariantUnit(
        "product-1",
        "variant-x",
        "l",
      ),
      null,
    );
    assert.deepEqual(writes(other.calls), []);
  });
});

describe("ProductRepository webshop switches (S1)", () => {
  const local = (extra: {
    webshopSellable?: boolean;
    webshopExcluded?: boolean;
  }) => ({
    origin: "LOCAL",
    catalogAuthority: "ACROPORA",
    stockTracked: true,
    ...extra,
  });
  const writes = (calls: Array<{ operation: string }>) =>
    calls.filter((call) =>
      ["transactionUpdate", "event"].includes(call.operation),
    );
  const complete = {
    activeVariants: 1,
    unpricedVariants: 0,
    variantsWithoutVat: 0,
    images: 1,
    primaryWebshopCategories: 1,
    slugRows: 1,
    medusaLinks: 0,
  };

  it("makes a complete local product purchasable, and names every missing precondition when it is not", async () => {
    const ok = createDatabase({
      localProduct: local({ webshopSellable: false, webshopExcluded: false }),
    });
    await new ProductRepository(ok.database).update("product-1", {
      webshopSellable: true,
    });
    assert.equal(
      (
        ok.calls.find((call) => call.operation === "transactionUpdate")!
          .args as { data: { webshopSellable?: boolean } }
      ).data.webshopSellable,
      true,
    );

    const bad = createDatabase({
      localProduct: local({ webshopSellable: false, webshopExcluded: true }),
      webshopFacts: {
        ...complete,
        unpricedVariants: 1,
        images: 0,
        primaryWebshopCategories: 0,
        slugRows: 0,
      },
    });
    await assert.rejects(
      () =>
        new ProductRepository(bad.database).update("product-1", {
          webshopSellable: true,
        }),
      (error: unknown) =>
        error instanceof WebshopRuleConflict &&
        error.code === "NOT_READY" &&
        [
          "ki van zárva",
          "eladási ár",
          "képe",
          "webshop-kategóriája",
          "slugja",
        ].every((part) => error.detail.includes(part)),
    );
    assert.deepEqual(writes(bad.calls), []);
  });

  it("does not ask again about a flag that is already on, and does not read the facts for a UNAS or a taken-over product", async () => {
    const already = createDatabase({
      localProduct: local({ webshopSellable: true, webshopExcluded: true }),
      webshopFacts: { ...complete, images: 0 },
    });
    await new ProductRepository(already.database).update("product-1", {
      webshopSellable: true,
    });
    assert.equal(
      already.calls.filter((call) => call.operation === "imageCount").length,
      0,
    );
    const owners: Array<[string, string]> = [
      ["UNAS", "UNAS"],
      ["UNAS", "ACROPORA"],
    ];
    for (const [origin, catalogAuthority] of owners) {
      const other = createDatabase({
        localProduct: {
          origin,
          catalogAuthority,
          stockTracked: true,
          webshopSellable: false,
          webshopExcluded: true,
        },
        webshopFacts: { ...complete, images: 0, slugRows: 0 },
      });
      await new ProductRepository(other.database).update("product-1", {
        webshopSellable: true,
      });
      assert.equal(
        other.calls.filter((call) => call.operation === "imageCount").length,
        0,
        origin + "/" + catalogAuthority,
      );
    }
  });

  it("takes a product onto the webshop and writes the event once", async () => {
    const { database, calls } = createDatabase({
      localProduct: local({ webshopSellable: false, webshopExcluded: true }),
    });
    const detail = await new ProductRepository(database).setWebshopExcluded(
      "product-1",
      false,
      "user-1",
    );
    assert.ok(detail);
    assert.deepEqual(
      writes(calls).map((call) => call.operation),
      ["transactionUpdate", "event"],
    );
    const update = calls.find((call) => call.operation === "transactionUpdate")!
      .args as { data: { webshopExcluded: boolean } };
    assert.equal(update.data.webshopExcluded, false);
    const event = calls.find((call) => call.operation === "event")!.args as {
      data: { eventType: string; payload: { from: boolean; to: boolean } };
    };
    assert.equal(event.data.eventType, "product.webshop-excluded.set");
    assert.deepEqual(event.data.payload, { from: true, to: false });
  });

  it("refuses the exclusion of a purchasable or an already projected product, and writes nothing", async () => {
    for (const [code, sellable, links] of [
      ["SELLABLE", true, 0],
      ["LINKED", false, 1],
    ] as const) {
      const { database, calls } = createDatabase({
        localProduct: local({
          webshopSellable: sellable,
          webshopExcluded: false,
        }),
        webshopFacts: { ...complete, medusaLinks: links },
      });
      await assert.rejects(
        () =>
          new ProductRepository(database).setWebshopExcluded(
            "product-1",
            true,
            "user-1",
          ),
        (error: unknown) =>
          error instanceof WebshopRuleConflict &&
          error.code === code &&
          error.detail.length > 40,
        code,
      );
      assert.deepEqual(writes(calls), [], code);
    }
  });

  /*
    AZ OS ELREJTÉSE BÁRMELY GAZDÁJÚ TERMÉKEN (task os-webshop-kategoria-felulir). MI PIROSÍTJA: a UNAS-gazdájú terméken az elrejtés nem írható; a változatlan érték ír; a váltás nem ír eseményt, vagy nem mozdítja
    a termék sorát (a vetítés nem venné észre); a felülírás összekeveredik a `webshopSellable` jelöléssel (azt a UNAS-szinkron újraszámolja, ezt soha).
  */
  const unasProduct = (hidden: boolean) => ({
    origin: "UNAS",
    catalogAuthority: "UNAS",
    stockTracked: true,
    webshopSellable: true,
    webshopExcluded: false,
    webshopHiddenByOs: hidden,
  });

  it("hides a UNAS product from the shop with the OS's own field, and writes the update and the event once", async () => {
    const { database, calls } = createDatabase({
      localProduct: unasProduct(false),
    });
    const detail = await new ProductRepository(database).setWebshopHidden(
      "product-1",
      true,
      "user-1",
    );
    assert.ok(detail);
    assert.deepEqual(
      writes(calls).map((call) => call.operation),
      ["transactionUpdate", "event"],
    );
    const update = calls.find((call) => call.operation === "transactionUpdate")!
      .args as {
      data: {
        webshopHiddenByOs: boolean;
        updatedAt: Date;
        webshopSellable?: boolean;
      };
    };
    assert.equal(update.data.webshopHiddenByOs, true);
    assert.ok(update.data.updatedAt instanceof Date);
    // the derived mark is NOT touched: the sync owns it
    assert.equal("webshopSellable" in update.data, false);
    const event = calls.find((call) => call.operation === "event")!.args as {
      data: { eventType: string; payload: { from: boolean; to: boolean } };
    };
    assert.equal(event.data.eventType, "product.webshop-hidden.set");
    assert.deepEqual(event.data.payload, { from: false, to: true });
  });

  it("writes nothing when the product is already in that state, and un-hides with the same single write", async () => {
    const same = createDatabase({ localProduct: unasProduct(true) });
    await new ProductRepository(same.database).setWebshopHidden(
      "product-1",
      true,
      "user-1",
    );
    assert.deepEqual(writes(same.calls), []);
    const back = createDatabase({ localProduct: unasProduct(true) });
    await new ProductRepository(back.database).setWebshopHidden(
      "product-1",
      false,
      "user-1",
    );
    assert.deepEqual(
      writes(back.calls).map((call) => call.operation),
      ["transactionUpdate", "event"],
    );
  });

  /*
    AZ OS SAJAT RENDELESI KORLATA (acrobot 77810, kartya 53e6be68). MI PIROSITJA: a UNAS-gazdaju terméken nem irhato; a valtozatlan ertek ir; a
    valtas nem ir esemenyt vagy nem mozditja a termek sorat; a torles (null) nem torol; a tarolt alak (Decimal 19,6) szamma alakulva kerekit.
  */
  const limitsProduct = (min: string | null, step: string | null) => ({
    ...unasProduct(false),
    ownMinimumOrderQuantity: min === null ? null : { toString: () => min },
    ownOrderQuantityStep: step === null ? null : { toString: () => step },
  });

  it("writes the OS's own order limits on a UNAS product, once, with the event and the row moved", async () => {
    const { database, calls } = createDatabase({
      localProduct: limitsProduct(null, null),
    });
    const detail = await new ProductRepository(database).setOrderLimits(
      "product-1",
      { minimumOrderQuantity: 1, orderQuantityStep: 0.25 },
      "user-1",
    );
    assert.ok(detail);
    assert.deepEqual(
      writes(calls).map((call) => call.operation),
      ["transactionUpdate", "event"],
    );
    const update = calls.find((call) => call.operation === "transactionUpdate")!
      .args as {
      data: {
        ownMinimumOrderQuantity: { toString(): string } | null;
        ownOrderQuantityStep: { toString(): string } | null;
        updatedAt: Date;
      };
    };
    assert.equal(update.data.ownMinimumOrderQuantity?.toString(), "1");
    assert.equal(update.data.ownOrderQuantityStep?.toString(), "0.25");
    assert.ok(update.data.updatedAt instanceof Date);
    const event = calls.find((call) => call.operation === "event")!.args as {
      data: { eventType: string; payload: unknown };
    };
    assert.equal(event.data.eventType, "product.order-limits.set");
    assert.deepEqual(event.data.payload, {
      from: { minimumOrderQuantity: null, orderQuantityStep: null },
      to: { minimumOrderQuantity: "1", orderQuantityStep: "0.25" },
    });
  });

  it("writes nothing when the limits are unchanged (the stored 1.000000 equals 1), and clears them with null", async () => {
    const same = createDatabase({
      localProduct: limitsProduct("1.000000", "0.250000"),
    });
    await new ProductRepository(same.database).setOrderLimits(
      "product-1",
      { minimumOrderQuantity: 1, orderQuantityStep: 0.25 },
      "user-1",
    );
    assert.deepEqual(writes(same.calls), []);
    const clear = createDatabase({
      localProduct: limitsProduct("1.000000", "0.250000"),
    });
    await new ProductRepository(clear.database).setOrderLimits(
      "product-1",
      { minimumOrderQuantity: null, orderQuantityStep: null },
      "user-1",
    );
    const update = clear.calls.find(
      (call) => call.operation === "transactionUpdate",
    )!.args as {
      data: { ownMinimumOrderQuantity: unknown; ownOrderQuantityStep: unknown };
    };
    assert.equal(update.data.ownMinimumOrderQuantity, null);
    assert.equal(update.data.ownOrderQuantityStep, null);
  });

  it("answers null for a missing product", async () => {
    const missing = createDatabase({ missingProduct: true });
    assert.equal(
      await new ProductRepository(missing.database).setWebshopHidden(
        "product-1",
        true,
      ),
      null,
    );
    assert.deepEqual(writes(missing.calls), []);
  });

  it("refuses a UNAS product and a taken-over one, and answers null for a missing product", async () => {
    const owners: Array<[string, string]> = [
      ["UNAS", "UNAS"],
      ["UNAS", "ACROPORA"],
    ];
    for (const [origin, catalogAuthority] of owners) {
      const { database, calls } = createDatabase({
        localProduct: {
          origin,
          catalogAuthority,
          stockTracked: true,
          webshopExcluded: true,
          webshopSellable: false,
        },
      });
      await assert.rejects(
        () =>
          new ProductRepository(database).setWebshopExcluded(
            "product-1",
            false,
            "user-1",
          ),
        (error: unknown) =>
          error instanceof WebshopRuleConflict && error.code === "NOT_LOCAL",
      );
      assert.deepEqual(writes(calls), []);
    }
    const missing = createDatabase({ missingProduct: true });
    assert.equal(
      await new ProductRepository(missing.database).setWebshopExcluded(
        "product-1",
        false,
      ),
      null,
    );
  });
});
