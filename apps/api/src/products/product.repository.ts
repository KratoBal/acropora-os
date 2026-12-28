import { randomUUID } from "node:crypto";

import { Inject, Injectable, Optional } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import type {
  CatalogOption,
  ProductDetail,
  ProductListResponse,
  ShippingFilterValue,
  ProductPackageCandidate,
} from "@acropora/types";

import {
  isSellableWithoutShopCategory,
  type ShopCategoryCandidate,
} from "./sellable-without-shop-category.js";
import { everyWordIn, searchWords } from "../common/search-words.js";
import {
  packageCompositionVerdict,
  type PackageRuleCode,
} from "./package-composition-rules.js";
import { writeSearchDocument } from "../integrations/ai-product-search/ai-product-search.writer.js";
import {
  takeoverPriceLog,
  takeoverPriceSteps,
  type TakeoverPriceMirror,
  type TakeoverPriceVariant,
} from "./takeover-price.js";
import { formatLocalProductSku } from "./local-product-sku.js";
import {
  stockTrackingVerdict,
  unitChangeVerdict,
  type LocalProductFacts,
  type StockRuleCode,
} from "./local-product-stock-rules.js";
import {
  webshopExclusionVerdict,
  webshopSellableVerdict,
  type WebshopFacts,
  type WebshopRuleCode,
} from "./local-product-webshop-rules.js";
import { recordOwnPrice } from "./price-history/own-price-history.js";
import { isOwnSaleActive } from "./own-sale.js";
import {
  changedHusbandryFacts,
  datasheetPatchOf,
  filledNameFields,
  type DatasheetPatch,
} from "./product-datasheet-patch.js";
import { retryOnSerializationConflict } from "../common/transaction-retry.util.js";
import { husbandryDatasheetSelect } from "./product-husbandry.repository.js";
import {
  husbandryFilterMembers,
  husbandryListState,
  type HusbandryListRow,
} from "./product-husbandry-list.js";
import { knowledgeRowsFor } from "../integrations/medusa/medusa-product-knowledge.service.js";
import { unasShippingProfile } from "../integrations/medusa/medusa-unas-shipping.policy.js";
import { projectedCopy } from "./knowledge/knowledge.policy.js";
import {
  manualFlagsDifferingFromUnas,
  pinUnasShippingFlags,
  SHIPPING_FLAGS,
  type ShippingFlag,
  type ShippingFlagSource,
  type StoredShippingProfile,
} from "./shipping-profile-sources.js";
import type { ArKep } from "../imports/unas/unas-ar-tortenet.js";
import type { CreateProductDto } from "./dto/create-product.dto.js";
import type { ProductListQueryDto } from "./dto/product-list-query.dto.js";
import type { UpdateProductDto } from "./dto/update-product.dto.js";
import {
  toProductDetail,
  toProductListItem,
  type ProductWithRelations,
} from "./product.types.js";
import {
  OWN_SALE_CLEARED_EVENT,
  OWN_SALE_SET_EVENT,
} from "./product-sale-events.js";

const productInclude = {
  brand: true,
  shippingProfile: {
    select: {
      pickupOnly: true,
      foxpostForbidden: true,
      isHeavy: true,
      isFrozen: true,
      lockerUnsuitable: true,
    },
  },
  categories: {
    // the leaf and three ancestors: the detail names the live animal kind from the root of the path (card 20b0dd47)
    include: {
      category: {
        include: {
          parent: { include: { parent: { include: { parent: true } } } },
        },
      },
    },
    orderBy: [
      { isPrimary: "desc" },
      { sortOrder: "asc" },
      { createdAt: "asc" },
    ],
  },
  variants: {
    // the same order as the list: the first active variant gives the shown price and SKU on both screens
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      extension: true,
      stockItems: true,
      // Primary first, then stable by code so the detail response and the
      // barcode editor never disagree about ordering.
      barcodes: { orderBy: [{ isPrimary: "desc" }, { code: "asc" }] },
    },
  },
  channelListings: { orderBy: { channel: "asc" } },
  images: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
  unasSnapshot: true,
  packageComponents: {
    orderBy: { position: "asc" },
    select: {
      quantity: true,
      componentVariant: {
        select: {
          id: true,
          sku: true,
          name: true,
          product: { select: { name: true } },
        },
      },
    },
  },
  datasheet: {
    select: {
      fenyIgeny: true,
      aramlasIgeny: true,
      magyarNev: true,
      angolNev: true,
      nemetNev: true,
    },
  },
} as const;

/**
 * THE LIST'S SHIPPING FILTER (a82ed229): one flag set on the product's shipping profile, or `none` for a product
 * nobody has looked at yet (it has no profile). Not set: no narrowing.
 */
export function shippingFilterWhere(
  filter: Exclude<ShippingFilterValue, "unasDiff"> | undefined,
): Prisma.ProductWhereInput {
  if (!filter) return {};
  if (filter === "none") return { shippingProfile: { is: null } };
  return { shippingProfile: { is: { [filter]: true } } };
}

const productListInclude = {
  brand: true,
  // the husbandry block's state for the list (V2.2 S6): the datasheet's husbandry columns, and the stamp
  datasheet: { select: husbandryDatasheetSelect },
  // the shipping flags for the list's column (a82ed229)
  shippingProfile: {
    select: {
      pickupOnly: true,
      foxpostForbidden: true,
      isHeavy: true,
      isFrozen: true,
      lockerUnsuitable: true,
    },
  },
  categories: {
    where: { isPrimary: true },
    // the leaf and three ancestors: the list's image fallback reads the
    // category group from the path (`categoryPath`)
    include: {
      category: {
        include: {
          parent: { include: { parent: { include: { parent: true } } } },
        },
      },
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    take: 1,
  },
  variants: {
    where: { isActive: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { stockItems: true },
  },
  channelListings: {
    where: { channel: "UNAS" },
    orderBy: { createdAt: "asc" },
    take: 1,
  },
  images: {
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    take: 1,
  },
  unasSnapshot: {
    select: {
      grossPrice: true,
      saleGrossPrice: true,
    },
  },
} as const;

/**
 * EGY KITOLTOTT NEV FELOLDJA A MEZO MEGTAGADASAT (kartya 20b0dd47, barracuda #2357): a "kitoltve ES megtagadva" par itt nem
 * keletkezhet. A sor NYOM NELKUL nem torlodik: az indoka, az oka es a megtagadas napja a termek domain-esemenyebe kerul,
 * ugyanabban a tranzakcioban. A megtagadas-sor nem tarolja, ki tagadta meg; az esemeny actorja az iro (ha ismert).
 */
async function resolveRefusedNames(
  transaction: ProductTransaction,
  productId: string,
  patch: DatasheetPatch | null,
  actorUserId: string | null,
): Promise<void> {
  const filled = filledNameFields(patch);
  if (filled.length === 0) return;
  const where = { datasheet: { productId }, mezo: { in: filled } };
  const refused = await transaction.productDatasheetFieldRefusal.findMany({
    where,
    select: { mezo: true, indok: true, oka: true, createdAt: true },
  });
  if (refused.length === 0) return;
  await transaction.productDatasheetFieldRefusal.deleteMany({ where });
  await transaction.domainEvent.create({
    data: {
      id: randomUUID(),
      eventType: "product.datasheet.refusal-resolved",
      aggregateType: "Product",
      aggregateId: productId,
      actorUserId,
      occurredAt: new Date(),
      schemaVersion: 1,
      payload: {
        resolved: refused.map((row) => ({
          field: row.mezo,
          reason: row.indok,
          cause: row.oka,
          refusedAt: row.createdAt.toISOString(),
        })),
      } satisfies Prisma.JsonObject,
    },
  });
}

/**
 * A TARTASI BLOKK ELLENORZESENEK VISSZAVONASA MASIK IRASI UTON (V2.2, barracuda #2374): a magyar nev, a fenyigeny es az
 * aramlasigeny a blokk KOTELEZO tenyei, de a nevek vegpontja es az altalanos termek-frissites irja oket, nem a
 * `PATCH /products/:id/husbandry`. Ha az iras valamelyiket TENYLEGESEN megvaltoztatja (a tarolttol elterő ertek), a blokk
 * ellenorzese UGYANABBAN a tranzakcioban visszavonodik, es a visszavonas naploba kerul (audit sor es domain-esemeny, mint a
 * tartasi uton). Angol vagy nemet nev nem tartasi teny: nem von vissza. Az oszlopokat csak akkor adja, ha volt ellenorzes.
 */
async function husbandryVerificationWithdrawal(
  transaction: ProductTransaction,
  productId: string,
  patch: DatasheetPatch | null,
  actorUserId: string | null,
  via: "names" | "product-update",
): Promise<{ ellenorizveAt: null; ellenorizteUserId: null } | null> {
  if (!patch) return null;
  const keys = ["magyarNev", "fenyIgeny", "aramlasIgeny"] as const;
  if (keys.every((key) => patch[key] === undefined)) return null;
  const stored = await transaction.productDatasheet.findUnique({
    where: { productId },
    select: {
      magyarNev: true,
      fenyIgeny: true,
      aramlasIgeny: true,
      ellenorizveAt: true,
      ellenorizteUserId: true,
    },
  });
  const changed = changedHusbandryFacts(patch, stored);
  if (changed.length === 0) return null;
  // THE COLUMNS ARE NULLED WHENEVER A FACT CHANGES, not only when the read saw a verification (barracuda, #2374 approval):
  // the general update runs at the default isolation, and a verification committed between this read and the write would
  // otherwise survive the edit; nulling a row that was never verified is harmless. The LOG is written only for a
  // verification that was actually withdrawn.
  if (!stored?.ellenorizveAt)
    return { ellenorizveAt: null, ellenorizteUserId: null };
  const metadata = {
    productId,
    via,
    changed,
    withdrawnVerification: {
      at: stored.ellenorizveAt.toISOString(),
      byUserId: stored.ellenorizteUserId,
    },
  } satisfies Prisma.JsonObject;
  await transaction.auditLog.create({
    data: {
      userId: actorUserId,
      action: "product_husbandry.verification-withdrawn",
      entityType: "ProductDatasheet",
      entityId: productId,
      metadata,
    },
  });
  // THE WITHDRAWAL CHANGES WHAT THE SHOP MAY SAY (V2.2 S3): the husbandry key goes off at the next round, and the round picks
  // the product by its own timestamps. The names path does not move the product row (a name write must not send the product
  // to the shop), so a withdrawal moves it here, and only then.
  await transaction.product.updateMany({
    where: { id: productId },
    data: { updatedAt: new Date() },
  });
  await transaction.domainEvent.create({
    data: {
      id: randomUUID(),
      eventType: "product.husbandry.verification-withdrawn",
      aggregateType: "Product",
      aggregateId: productId,
      actorUserId,
      payload: metadata,
      occurredAt: new Date(),
    },
  });
  return { ellenorizveAt: null, ellenorizteUserId: null };
}

interface ProductTransaction {
  product: {
    create(args: unknown): Promise<ProductWithRelations>;
    findUnique(args: unknown): Promise<ProductWithRelations | null>;
    update(args: unknown): Promise<ProductWithRelations>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  productCategory: {
    updateMany(args: unknown): Promise<unknown>;
    upsert(args: unknown): Promise<unknown>;
    count(args: unknown): Promise<number>;
  };
  /** A vásárolhatóság előfeltétele: van-e elsődleges webshop-kategória (S2c). */
  storeCategoryProduct: {
    count(args: unknown): Promise<number>;
  };
  /** A webshop-kapcsolók tényei (S1, acrobot 71091): webshop-slug és Medusa-kötés megléte. */
  channelListing: {
    count(args: unknown): Promise<number>;
  };
  externalReference: {
    count(args: unknown): Promise<number>;
  };
  /** A nevek kozvetlen irasa (kartya 20b0dd47): az adatlap sora, a termek sora NELKUL. */
  productDatasheet: {
    upsert(args: unknown): Promise<unknown>;
    /** A tartasi blokk ellenorzesenek visszavonasahoz (V2.2): a tarolt tenyek es az ellenorzes. */
    findUnique(args: unknown): Promise<{
      magyarNev: string | null;
      fenyIgeny: string | null;
      aramlasIgeny: string | null;
      ellenorizveAt: Date | null;
      ellenorizteUserId: string | null;
    } | null>;
  };
  auditLog: {
    create(args: unknown): Promise<unknown>;
  };
  /** Egy kitoltott nev feloldja a mezo megtagadasat (kartya 20b0dd47): elobb a sor, aztan a torles. */
  productDatasheetFieldRefusal: {
    findMany(args: unknown): Promise<
      {
        mezo: string;
        indok: string;
        oka: string;
        createdAt: Date;
      }[]
    >;
    deleteMany(args: unknown): Promise<{ count: number }>;
  };
  domainEvent: {
    create(args: unknown): Promise<unknown>;
  };
  /** A gazda-átvétel ármásolásához (fc5fb5f9): a tükör ára és a változatok. */
  unasProductSnapshot: {
    findUnique(args: unknown): Promise<TakeoverPriceMirror>;
  };
  productVariant: {
    findMany(args: unknown): Promise<TakeoverPriceVariant[]>;
    /** az ár- és az akció-szerkesztő előtte-képéhez (T4.1-D3) */
    findFirst(args: unknown): Promise<VariantPriceBefore | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
    count(args: unknown): Promise<number>;
  };
  /** A képek alt-szövege és sorrendje (4. szelet), feltöltése és törlése (6. szelet). */
  productImage: {
    count(args: unknown): Promise<number>;
    findMany(args: unknown): Promise<Array<{ id: string }>>;
    findFirst(args: unknown): Promise<StoredProductImage | null>;
    aggregate(args: unknown): Promise<{ _max: { sortOrder: number | null } }>;
    create(args: unknown): Promise<{ id: string }>;
    deleteMany(args: unknown): Promise<{ count: number }>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  /** A készletkezelés és a mértékegység átírásának tényei (acrobot 71040): van-e nem nulla készlet vagy foglalás, volt-e mozgás, adták-e el a pénztárban. */
  stockItem: {
    findFirst(args: unknown): Promise<{ id: string } | null>;
  };
  stockMovementLine: {
    count(args: unknown): Promise<number>;
  };
  /** A csomag összetétele (kártya 808dbbbe). */
  productPackageComponent: {
    count(args: unknown): Promise<number>;
    deleteMany(args: unknown): Promise<{ count: number }>;
    createMany(args: unknown): Promise<{ count: number }>;
  };
  salesOrderLine: {
    count(args: unknown): Promise<number>;
  };
  /** A termék sorának zárolása a képlista-írásokhoz (`SELECT ... FOR UPDATE`). */
  $queryRaw(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown>;
  /** Átvételkor a UNAS-forrású szállítási jelzők kézire billennek (T4.1-D3). */
  productShippingProfile: {
    findUnique(
      args: unknown,
    ): Promise<Record<`${ShippingFlag}Source`, ShippingFlagSource> | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  /** A másolt saját ár előzményének kezdő sora (T4.1-D2), ugyanabban a tranzakcióban. */
  productPriceHistory: {
    findFirst(args: unknown): Promise<ArKep | null>;
    create(args: unknown): Promise<unknown>;
  };
  /**
   * A keresési dokumentum írója ezt az egy táblát használja a hívó
   * tranzakciójából. Azért van kiírva ebben a szűk felületben is, mert a
   * dokumentumnak ugyanabban a tranzakcióban kell készülnie, mint a
   * terméknek - lásd `writeSearchDocument`.
   */
  aiProductSearchDocument: {
    upsert(args: unknown): Promise<unknown>;
  };
}

export interface ProductDatabase {
  /** the variants a package may be made of (card 808dbbbe) */
  productVariant: {
    findMany(args: unknown): Promise<unknown[]>;
  };
  /** The store tree's shape and activity, for the list filter of products without a shop category. */
  storeCategory: {
    findMany(
      args: unknown,
    ): Promise<{ id: string; parentId: string | null; isActive: boolean }[]>;
  };
  product: {
    findUnique(args: unknown): Promise<ProductWithRelations | null>;
    findMany(args: unknown): Promise<ProductWithRelations[]>;
    count(args: unknown): Promise<number>;
    update(args: unknown): Promise<ProductWithRelations>;
  };
  category: {
    findMany(
      args: unknown,
    ): Promise<Array<{ id: string; name: string; parentId: string | null }>>;
  };
  brand: {
    findMany(args: unknown): Promise<Array<{ id: string; name: string }>>;
  };
  externalReference: {
    findFirst(args: unknown): Promise<{ externalId: string } | null>;
  };
  /** a feltöltött kép kiolvasásához (T4.1-D3, 6. szelet) */
  productImage: {
    findFirst(args: unknown): Promise<StoredProductImage | null>;
  };
  /** a lista eltérés-szűrőjéhez (a82ed229, 2d): a kézi jelzős sorok és a UNAS-adatuk */
  productShippingProfile: {
    findMany(
      args: unknown,
    ): Promise<Array<StoredShippingProfile & { productId: string }>>;
  };
  unasProductSnapshot: {
    findMany(
      args: unknown,
    ): Promise<Array<{ productId: string; rawPayload: unknown }>>;
  };
  $transaction<T>(
    operation: (transaction: ProductTransaction) => Promise<T>,
    options?: { isolationLevel?: "Serializable"; timeout?: number },
  ): Promise<T>;
}

export const PRODUCT_DATABASE = Symbol("PRODUCT_DATABASE");

/** A composition that may not be stored; the message is the sentence for the page. */
export class PackageRuleConflict extends Error {
  constructor(
    readonly code: PackageRuleCode,
    readonly detail: string,
  ) {
    super(code);
  }
}

const PACKAGE_CANDIDATE_LIMIT = 20;

/** A változat ár-képe írás előtt: a saját ár és a saját akció (T4.1-D3). */
export interface VariantPriceBefore {
  sellingGrossPrice: Prisma.Decimal | null;
  sellingPriceCurrency: string | null;
  sellingSaleGrossPrice: Prisma.Decimal | null;
  sellingSaleStartsAt: Date | null;
  sellingSaleEndsAt: Date | null;
}

const VARIANT_PRICE_BEFORE_SELECT = {
  sellingGrossPrice: true,
  sellingPriceCurrency: true,
  sellingSaleGrossPrice: true,
  sellingSaleStartsAt: true,
  sellingSaleEndsAt: true,
} as const;

/** A saját akció: ár és félig nyitott ablak (`[startsAt, endsAt)`). */
export interface VariantSale {
  grossPrice: Prisma.Decimal;
  startsAt: Date;
  endsAt: Date;
}

/**
 * AZ AKCIÓ ÉS A RENDES ÁR ÜTKÖZÉSE (T4.1-D3). Az akció csak a saját eladási árnál
 * olcsóbb lehet, különben a bolt hamis kedvezményt mutatna; ugyanez fordítva: a
 * rendes ár nem csökkenhet a beállított akció alá. A tranzakcióban dobjuk, tehát
 * semmi nem íródik; a szolgáltatás 409-re fordítja.
 */
/**
 * A KÉSZLETKEZELÉS VAGY A MÉRTÉKEGYSÉG ÁTÍRÁSA TILOS (acrobot 71040): a szabály (`local-product-stock-rules.ts`) nemet mondott; semmi nem íródik, a szolgáltatás 409-re fordítja,
 * a szabály magyar mondatával.
 */
export class StockRuleConflict extends Error {
  constructor(
    readonly code: StockRuleCode,
    readonly detail: string,
  ) {
    super(code);
  }
}

/**
 * A WEBSHOP-KAPCSOLÓ TILOS (S1, acrobot 71091): a szabály (`local-product-webshop-rules.ts`) nemet mondott; semmi nem íródik, a szolgáltatás 409-re fordítja, a szabály magyar mondatával.
 */
export class WebshopRuleConflict extends Error {
  constructor(
    readonly code: WebshopRuleCode,
    readonly detail: string,
  ) {
    super(code);
  }
}

export class VariantSaleConflict extends Error {
  constructor(
    readonly code: "own-price-missing" | "sale-not-lower" | "sale-start-locked",
    readonly sellingGrossPrice: string | null,
    readonly saleGrossPrice: string | null,
  ) {
    super(code);
  }
}

/** Egy kép sora, amennyi a fájljához kell. */
export interface StoredProductImage {
  id: string;
  url: string;
  storageKey: string | null;
  fileName: string | null;
}

const STORED_IMAGE_SELECT = {
  id: true,
  url: true,
  storageKey: true,
  fileName: true,
} as const;

/** Egy feltöltött kép, amit a tároló már őriz. */
export interface UploadedProductImage {
  url: string;
  storageKey: string;
  fileName: string;
}

/** A feltöltés tranzakciójának felső határa: a fájl-írás a termék zárja alatt fut. */
export const UPLOAD_TRANSACTION_TIMEOUT_MS = 30_000;

/** A felületről feltöltött kép forrása; a UNAS-írók csak a `UNAS` sorokat cserélik. */
export const UPLOADED_IMAGE_SOURCE = "OS";

function saleImage(before: VariantPriceBefore): Prisma.JsonObject | null {
  if (
    !before.sellingSaleGrossPrice ||
    !before.sellingSaleStartsAt ||
    !before.sellingSaleEndsAt
  )
    return null;
  return {
    grossPrice: before.sellingSaleGrossPrice.toString(),
    startsAt: before.sellingSaleStartsAt.toISOString(),
    endsAt: before.sellingSaleEndsAt.toISOString(),
  };
}

async function lockProduct(
  transaction: ProductTransaction,
  productId: string,
): Promise<void> {
  await transaction.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${productId} FOR UPDATE`;
}

@Injectable()
export class ProductRepository extends Repository {
  private readonly productDatabase: ProductDatabase;

  constructor(
    @Optional()
    @Inject(PRODUCT_DATABASE)
    productDatabase?: ProductDatabase,
  ) {
    super(prisma);
    this.productDatabase =
      productDatabase ?? (prisma as unknown as ProductDatabase);
  }

  async create(
    input: CreateProductDto,
    actorUserId?: string,
  ): Promise<ProductDetail> {
    const primaryCategoryId = input.primaryCategoryId ?? input.categoryId;
    const now = new Date();
    // két egyidejű létrehozás (egy dupla kattintás) a Serializable tranzakcióban P2034-et kaphat: az egész tranzakció újrafut, és a cikkszám-sorozat új értéket ad (barracuda, #3450)
    return retryOnSerializationConflict(() =>
      this.createOnce(input, actorUserId, primaryCategoryId, now),
    );
  }

  private createOnce(
    input: CreateProductDto,
    actorUserId: string | undefined,
    primaryCategoryId: string | undefined,
    now: Date,
  ): Promise<ProductDetail> {
    return this.productDatabase.$transaction(
      async (transaction) => {
        // a közös helyi cikkszám-sorozat (a beszerzési számla és az ajánlat-BOM is ezt használja): két út nem oszthat ki ugyanazt a kódot
        const sequence =
          (await transaction.$queryRaw`SELECT nextval('"LocalProductSkuSequence"') AS value`) as Array<{
            value: bigint;
          }>;
        const sequenceValue = sequence[0]?.value;
        if (sequenceValue === undefined)
          throw new Error("LOCAL_PRODUCT_SKU_SEQUENCE_FAILED");
        const sellingGrossPrice = input.sellingGrossPrice
          ? new Prisma.Decimal(input.sellingGrossPrice)
          : null;
        const product = await transaction.product.create({
          data: {
            name: input.name,
            description: input.description,
            type: input.productType,
            brandId: input.brandId,
            origin: "LOCAL",
            catalogAuthority: "ACROPORA",
            createdById: actorUserId,
            categoryId: primaryCategoryId,
            stockTracked: input.stockTracked ?? true,
            // a webshopot alapból kihagyja (Balázs, 2026-09-28); piszkozatként csak kifejezett kérésre kerül be, eladhatóvá soha nem magától
            webshopExcluded: input.webshopDraft !== true,
            webshopSellable: false,
            ...(primaryCategoryId
              ? {
                  categories: {
                    create: {
                      categoryId: primaryCategoryId,
                      isPrimary: true,
                      source: "MANUAL",
                    },
                  },
                }
              : {}),
            variants: {
              create: {
                sku: formatLocalProductSku(sequenceValue),
                unit: input.unit ?? "db",
                vatRate:
                  input.vatRate === undefined
                    ? null
                    : new Prisma.Decimal(input.vatRate),
                ...(sellingGrossPrice
                  ? { sellingGrossPrice, sellingPriceCurrency: "HUF" }
                  : {}),
              },
            },
          },
          include: productInclude,
        });
        const variant = product.variants[0];
        // az árelőzmény ugyanabban a tranzakcióban, mint az ár-szerkesztőnél (a D2 szabálya): az első ár is előzmény
        const history =
          variant && sellingGrossPrice
            ? await recordOwnPrice(transaction, {
                productId: product.id,
                variantId: variant.id,
                currency: "HUF",
                grossPrice: sellingGrossPrice,
                saleGrossPrice: null,
                observedAt: now,
              })
            : null;

        await transaction.domainEvent.create({
          data: {
            id: randomUUID(),
            eventType: "product.created",
            aggregateType: "Product",
            aggregateId: product.id,
            actorUserId,
            occurredAt: now,
            schemaVersion: 1,
            payload: {
              name: product.name,
              productType: product.type,
              origin: product.origin,
              catalogAuthority: product.catalogAuthority,
              stockTracked: input.stockTracked ?? true,
              webshopExcluded: input.webshopDraft !== true,
              sku: variant?.sku ?? null,
              priceHistory: history,
            } satisfies Prisma.JsonObject,
          },
        });

        await writeSearchDocument(transaction, product.id);

        return toProductDetail(product);
      },
      { isolationLevel: "Serializable" },
    );
  }

  /**
   * Whether the approved product-knowledge text would replace this product's
   * two texts on the shop's page: the projection's own rows and rule, so the
   * form and the shop cannot disagree. The caller asks only when the
   * projection of that text is on.
   */
  async hasApprovedCopyFor(
    id: string,
    catalogAuthority: string | null,
  ): Promise<boolean> {
    const { copy, facts } = await knowledgeRowsFor(this.productDatabase, id);
    return Boolean(projectedCopy(copy, facts, catalogAuthority)?.description);
  }

  async findById(id: string): Promise<ProductDetail | null> {
    const [product, externalReference] = await Promise.all([
      this.productDatabase.product.findUnique({
        where: { id },
        include: productInclude,
      }),
      this.productDatabase.externalReference.findFirst({
        where: { system: "UNAS", entityType: "Product", entityId: id },
        select: { externalId: true },
      }),
    ]);
    return product
      ? toProductDetail(product, externalReference?.externalId ?? null)
      : null;
  }

  /**
   * AZ ELTÉRÉS-SZŰRŐ (a82ed229, 2d): azok a termékek, ahol egy kézi jelző mást mond, mint a termék UNAS-adata ma
   * (`manualFlagsDifferingFromUnas`, ugyanaz, mint a feltöltés próbájáé). A jelölt csak kézi jelzős sor lehet, és
   * UNAS-adat nélkül nincs mihez eltérni, tehát a halmaz a kézi írások számával nő, nem a katalóguséval.
   */
  private async unasDiffProductIds(): Promise<string[]> {
    const profiles = await this.productDatabase.productShippingProfile.findMany(
      {
        where: {
          OR: SHIPPING_FLAGS.map((flag) => ({ [`${flag}Source`]: "MANUAL" })),
        },
        select: {
          productId: true,
          ...Object.fromEntries(
            SHIPPING_FLAGS.flatMap((flag) => [
              [flag, true],
              [`${flag}Source`, true],
            ]),
          ),
        },
      },
    );
    if (profiles.length === 0) return [];
    const snapshots = await this.productDatabase.unasProductSnapshot.findMany({
      where: { productId: { in: profiles.map((p) => p.productId) } },
      select: { productId: true, rawPayload: true },
    });
    const payload = new Map(snapshots.map((s) => [s.productId, s.rawPayload]));
    return profiles
      .filter(
        (profile) =>
          payload.has(profile.productId) &&
          manualFlagsDifferingFromUnas(
            profile,
            unasShippingProfile(payload.get(profile.productId)),
          ).length > 0,
      )
      .map((profile) => profile.productId);
  }

  /**
   * THE FILTER OF THE SELLABLE PRODUCTS WITHOUT A SHOP CATEGORY (card b926aeaa). The rule is the projection's own, so it
   * runs in code (`isSellableWithoutShopCategory`); the query only drops what can never be sellable.
   */
  private async sellableWithoutShopCategoryIds(): Promise<string[]> {
    const [nodes, candidates] = await Promise.all([
      this.productDatabase.storeCategory.findMany({
        select: { id: true, parentId: true, isActive: true },
      }),
      this.productDatabase.product.findMany({
        where: {
          isActive: true,
          webshopSellable: true,
          webshopExcluded: false,
          webshopHiddenByOs: false,
        },
        select: {
          id: true,
          catalogAuthority: true,
          isActive: true,
          webshopSellable: true,
          webshopHiddenByOs: true,
          webshopExcluded: true,
          variants: { select: { sku: true, isActive: true } },
          storeCategories: { select: { storeCategoryId: true } },
          categories: { select: { categoryId: true } },
        },
      } satisfies Prisma.ProductFindManyArgs),
    ]);
    const tree = new Map(nodes.map((node) => [node.id, node]));
    return (candidates as unknown as (ShopCategoryCandidate & { id: string })[])
      .filter((product) => isSellableWithoutShopCategory(product, tree))
      .map((product) => product.id);
  }

  async list(query: ProductListQueryDto): Promise<ProductListResponse> {
    const and: Prisma.ProductWhereInput[] = [
      ...husbandryFilterMembers(query.husbandry),
      // an `AND` member, not a top-level `id`: the UNAS-difference filter already owns that key
      ...(query.noShopCategory
        ? [{ id: { in: await this.sellableWithoutShopCategoryIds() } }]
        : []),
      // word by word (card 2c24953c): a stored double space or zero-width space no longer hides a name typed with single spaces;
      // the searchable names (card 20b0dd47, Balazs 2026-08-31): the Hungarian, English and German names find it too
      ...everyWordIn<Prisma.ProductWhereInput>(
        searchWords(query.search),
        (word) => [
          { name: { contains: word, mode: "insensitive" } },
          {
            variants: {
              some: { sku: { contains: word, mode: "insensitive" } },
            },
          },
          {
            datasheet: {
              is: {
                OR: [
                  { magyarNev: { contains: word, mode: "insensitive" } },
                  { angolNev: { contains: word, mode: "insensitive" } },
                  { nemetNev: { contains: word, mode: "insensitive" } },
                ],
              },
            },
          },
        ],
      ),
    ];
    const where: Prisma.ProductWhereInput = {
      ...(query.active === undefined ? {} : { isActive: query.active }),
      ...(query.brandId ? { brandId: query.brandId } : {}),
      // a bolti termék: OS-ben felvett, Acropora-gazdájú, készlet nélküli (a pénztár ezt adja el, és a QR-lap ezekre készül)
      ...(query.shopOnly
        ? { origin: "LOCAL", catalogAuthority: "ACROPORA", stockTracked: false }
        : {}),
      ...(query.categoryId
        ? { categories: { some: { categoryId: query.categoryId } } }
        : {}),
      // A listing row is the record that the product is carried on that
      // channel. `isPublished` deliberately has no part in this: no writer
      // sets it, so it is false on every row, and asking for published
      // products would answer with an empty shop.
      ...(query.listedOn
        ? { channelListings: { some: { channel: query.listedOn } } }
        : {}),
      ...(query.shipping === "unasDiff"
        ? { id: { in: await this.unasDiffProductIds() } }
        : shippingFilterWhere(query.shipping)),
      // ONE `AND` array: every filter that needs an AND puts its members here (a second top-level AND key would replace this one)
      ...(and.length > 0 ? { AND: and } : {}),
    };
    const skip = (query.page - 1) * query.pageSize;
    const [items, totalItems] = await Promise.all([
      this.productDatabase.product.findMany({
        where,
        include: productListInclude,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        skip,
        take: query.pageSize,
      }),
      this.productDatabase.product.count({ where }),
    ]);

    return {
      items: items.map((item) => ({
        ...toProductListItem(item),
        // V2.2 S6: the husbandry block's state (null for a product that is not a live animal)
        husbandry: husbandryListState(item as unknown as HusbandryListRow),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  /**
   * A NEVEK KOZVETLEN IRASA (kartya 20b0dd47, acrobot stage-probaja): a magyar, az angol es a nemet nev az ADATLAP sorara
   * kerul, a termek sorat nem erinti. Ez az ut a UNAS-gazdaju termeken is megy (a nevek Acropora-tulajdonuak, a UNAS-
   * szinkron nem irja oket), es ezert a `Product.updatedAt` sem lep: a vetites esedekesseg-jele az, tehat egy nev-iras
   * nem viszi a termeket a boltba (a vetites ugyanugy nem olvassa a neveket). Csak az adott mezok irodnak, az ures nev
   * torol, egy kitoltott nev feloldja a mezo megtagadasat. `null`, ha nincs ilyen termek.
   */
  updateDatasheetNames(
    id: string,
    input: {
      magyarNev?: string | null;
      angolNev?: string | null;
      nemetNev?: string | null;
    },
    actorUserId: string | null = null,
  ): Promise<ProductDetail | null> {
    // CSAK A HAROM NEV: a belso hivo se irhasson itt elhelyezesi igenyt (fenyIgeny, aramlasIgeny) UNAS-gazdaju termeken
    // (barracuda, #2361 review); HTTP-n a globalis ValidationPipe (whitelist + forbidNonWhitelisted) amugy is elutasitja
    const patch = datasheetPatchOf({
      magyarNev: input.magyarNev,
      angolNev: input.angolNev,
      nemetNev: input.nemetNev,
    });
    return this.productDatabase.$transaction(
      async (transaction) => {
        const existing = await transaction.product.findUnique({
          where: { id },
          select: { id: true },
        });
        if (!existing) return null;
        if (patch) {
          const withdrawal = await husbandryVerificationWithdrawal(
            transaction,
            id,
            patch,
            actorUserId,
            "names",
          );
          await transaction.productDatasheet.upsert({
            where: { productId: id },
            create: { productId: id, ...patch, ...withdrawal },
            update: { ...patch, ...withdrawal },
          });
          await resolveRefusedNames(transaction, id, patch, actorUserId);
        }
        const product = await transaction.product.findUnique({
          where: { id },
          include: productInclude,
        });
        return product ? toProductDetail(product) : null;
      },
      { isolationLevel: "Serializable" },
    );
  }

  /**
   * A QR-LAP SORAI (Balázs 2026-12-12): a kért termékek, az első aktív változatukkal, és annyi, amennyi a jogosultság-döntéshez kell (eredet, gazda, készletkezelés). A döntést a szolgáltatás hozza:
   * itt csak olvasunk.
   */
  async posQrSheetRows(ids: string[]): Promise<
    Array<{
      id: string;
      name: string;
      origin: string | null;
      catalogAuthority: string | null;
      stockTracked: boolean;
      variants: Array<{
        sku: string;
        sellingGrossPrice: Prisma.Decimal | null;
      }>;
    }>
  > {
    return (await this.productDatabase.product.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        name: true,
        origin: true,
        catalogAuthority: true,
        stockTracked: true,
        variants: {
          where: { isActive: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 1,
          select: { sku: true, sellingGrossPrice: true },
        },
      },
    })) as unknown as Awaited<ReturnType<ProductRepository["posQrSheetRows"]>>;
  }

  update(id: string, input: UpdateProductDto): Promise<ProductDetail> {
    const primaryCategoryId =
      input.primaryCategoryId !== undefined
        ? input.primaryCategoryId
        : input.categoryId;
    const primaryWasProvided =
      input.primaryCategoryId !== undefined || input.categoryId !== undefined;
    const datasheetPatch = datasheetPatchOf(input);
    return retryOnSerializationConflict(() =>
      this.productDatabase.$transaction(
        async (transaction) => {
          // A VÁSÁROLHATÓVÁ TÉTEL (hamisról igazra) előfeltétele az OS-ben felvett terméken, ugyanabban a tranzakcióban, mint az írás (S1, acrobot 71091).
          // A szerkesztő minden mentésnél elküldi a jelölést, ezért csak a VÁLTOZÁS számít: az már igaz jelölést nem kérdezzük újra.
          if (input.webshopSellable === true) {
            const current = await transaction.product.findUnique({
              where: { id },
              select: {
                origin: true,
                catalogAuthority: true,
                webshopSellable: true,
                webshopExcluded: true,
              },
            });
            const known = current as unknown as {
              origin: string | null;
              catalogAuthority: string | null;
              webshopSellable: boolean;
              webshopExcluded: boolean;
            } | null;
            if (
              known &&
              !known.webshopSellable &&
              known.origin === "LOCAL" &&
              known.catalogAuthority === "ACROPORA"
            ) {
              const verdict = webshopSellableVerdict(
                await this.webshopFacts(transaction, id, known),
              );
              if (!verdict.allowed)
                throw new WebshopRuleConflict(verdict.code, verdict.message);
            }
          }
          const withdrawal = await husbandryVerificationWithdrawal(
            transaction,
            id,
            datasheetPatch,
            null,
            "product-update",
          );
          await transaction.product.update({
            where: { id },
            data: {
              name: input.name,
              description: input.description,
              descriptionLong: input.descriptionLong,
              type: input.productType,
              brandId: input.brandId,
              webshopSellable: input.webshopSellable,
              advisorKind: input.advisorKind,
              ...(datasheetPatch
                ? {
                    datasheet: {
                      upsert: {
                        create: { ...datasheetPatch, ...withdrawal },
                        update: { ...datasheetPatch, ...withdrawal },
                      },
                    },
                  }
                : {}),
              ...(primaryWasProvided ? { categoryId: primaryCategoryId } : {}),
            },
            include: productInclude,
          });
          await resolveRefusedNames(transaction, id, datasheetPatch, null);

          if (primaryWasProvided) {
            await transaction.productCategory.updateMany({
              where: { productId: id, isPrimary: true },
              data: { isPrimary: false },
            });

            if (primaryCategoryId) {
              await transaction.productCategory.upsert({
                where: {
                  productId_categoryId: {
                    productId: id,
                    categoryId: primaryCategoryId,
                  },
                },
                update: { isPrimary: true, source: "MANUAL" },
                create: {
                  productId: id,
                  categoryId: primaryCategoryId,
                  isPrimary: true,
                  source: "MANUAL",
                },
              });
            }
          }

          await writeSearchDocument(transaction, id);

          const product = await transaction.product.findUnique({
            where: { id },
            include: productInclude,
          });

          if (!product) throw new Error("A frissített termék nem található.");
          return toProductDetail(product);
        },
        { isolationLevel: "Serializable" },
      ),
    );
  }

  /**
   * A LEVÉTEL TRANZAKCIÓBAN FUT, ÉS EZ NEM ÓVATOSSÁG.
   *
   * Az `isActive` az egyik olyan mező, amit a keresési dokumentum
   * `isSearchable` jelzője ÁTVESZ, és amit az egyensúly-ellenőrzés a másik
   * oldalon számol. Ha a levétel a termékre lefutna, a dokumentumra pedig nem,
   * a két szám minden egyes archiválás után eltérne - vagyis az az ellenőrzés,
   * ami a néma hibát keresi, maga válna zajossá, és két hét múlva senki nem
   * nézné meg. A két írásnak együtt kell megtörténnie vagy sehogy.
   */
  async archive(id: string): Promise<ProductDetail> {
    return this.productDatabase.$transaction(async (transaction) => {
      const product = await transaction.product.update({
        where: { id },
        data: { isActive: false, archivedAt: new Date() },
        include: productInclude,
      });
      await writeSearchDocument(transaction, id);
      return toProductDetail(product);
    });
  }

  /**
   * Átveszi a termék törzsadat-gazdaságát a UNAS-tól.
   *
   * A váltás FELTÉTELES egyetlen `updateMany` hívásban, és ez nem stílus: két
   * párhuzamos átvétel közül így pontosan az egyik ír, a másik nulla sort
   * érint. Ha előbb olvasnánk és utána írnánk, mindkettő azt hinné, hogy ő
   * váltott, és két esemény kerülne a naplóba ugyanarról az egy váltásról.
   *
   * A visszatérés `changed` mezője azt mondja meg, hogy TÖRTÉNT-E a váltás,
   * nem azt, hogy sikerült-e a hívás. Egy megismételt átvétel nem hiba: a
   * termék attól még a miénk. Esemény viszont csak a VALÓDI váltáskor
   * keletkezik, különben a napló ugyanazt az egy döntést többször mondaná el.
   */
  async takeCatalogAuthority(
    id: string,
    actorUserId?: string,
  ): Promise<{ product: ProductDetail; changed: boolean }> {
    return this.productDatabase.$transaction(
      async (transaction) => {
        const result = await transaction.product.updateMany({
          where: { id, catalogAuthority: "UNAS" },
          data: { catalogAuthority: "ACROPORA" },
        });

        /*
          AZ ÁR AZ ÁTVÉTELLEL EGYÜTT (fc5fb5f9, lásd `takeover-price.ts`): csak
          a VALÓDI váltáskor, és változatonként feltételesen (`sellingGrossPrice:
          null`), hogy egy közben beírt saját árat se írjunk felül.
        */
        let priceSeed: Prisma.JsonObject | null = null;
        if (result.count > 0) {
          const [mirror, variants] = await Promise.all([
            transaction.unasProductSnapshot.findUnique({
              where: { productId: id },
              select: { grossPrice: true, currency: true },
            }),
            transaction.productVariant.findMany({
              where: { productId: id },
              select: {
                id: true,
                sku: true,
                sellingGrossPrice: true,
                unasVariantExtraGrossPrice: true,
              },
              orderBy: { sku: "asc" },
            }),
          ]);
          const steps = takeoverPriceSteps(variants, mirror);
          const takenAt = new Date();
          for (const step of steps)
            if (step.kind === "copy") {
              const copied = await transaction.productVariant.updateMany({
                where: { id: step.variantId, sellingGrossPrice: null },
                data: {
                  sellingGrossPrice: step.sellingGrossPrice,
                  sellingPriceCurrency: step.sellingPriceCurrency,
                },
              });
              // the copy is the variant's FIRST own price: its history starts here, in the same
              // transaction (`own-price-history.ts`); a variant that got a price in the
              // meantime (count 0) was not copied, so it gets no row from this step
              if (copied.count > 0)
                await recordOwnPrice(transaction, {
                  productId: id,
                  variantId: step.variantId,
                  currency: step.sellingPriceCurrency,
                  grossPrice: step.sellingGrossPrice,
                  // a másolt változatnak nem lehet saját akciója: az akció saját árat kér (`setVariantSale`), ez pedig épp az első
                  saleGrossPrice: null,
                  observedAt: takenAt,
                });
            }
          priceSeed = takeoverPriceLog(steps);
        }

        /*
          A UNAS-KÖVETŐ SZÁLLÍTÁSI JELZŐK KÉZIRE (T4.1-D3, `pinUnasShippingFlags`):
          a szinkron ezután nem frissíti őket, tehát a forrásuk se állítsa, hogy
          a UNAS követi. Az érték marad, a gazda a szállítási szerkesztő lesz.
          Egy átvételkor ÉPPEN FUTÓ szinkron-kört is megfog: annak a kihagyás-halmaza a
          kör elején készült, de a jelző-írása (`applyUnasShippingFlags`) csak a még
          `UNAS` forrású jelzőt írja (`updateMany` a forrásra szűrve), tehát a kézire
          billentettet nem írja vissza.
        */
        let shippingFlagsPinned: ShippingFlag[] = [];
        if (result.count > 0) {
          const pin = pinUnasShippingFlags(
            await transaction.productShippingProfile.findUnique({
              where: { productId: id },
              // a forrás-mezők a SHIPPING_FLAGS-ból: egy ötödik jelző kézzel írt listából kimaradna, és
              // csendben nem billenne (barracuda, #2129)
              select: Object.fromEntries(
                SHIPPING_FLAGS.map((flag) => [`${flag}Source`, true]),
              ),
            }),
          );
          if (pin.data) {
            await transaction.productShippingProfile.updateMany({
              where: { productId: id },
              data: pin.data,
            });
            shippingFlagsPinned = pin.flags;
          }
          // the AI search document depends on the owner (description, frozen parameters, searchability): in the same transaction
          await writeSearchDocument(transaction, id);
        }

        if (result.count > 0)
          await transaction.domainEvent.create({
            data: {
              id: randomUUID(),
              eventType: "product.catalog-authority.transferred",
              aggregateType: "Product",
              aggregateId: id,
              actorUserId,
              occurredAt: new Date(),
              schemaVersion: 1,
              payload: {
                from: "UNAS",
                to: "ACROPORA",
                ...(priceSeed ? { priceSeed } : {}),
                ...(shippingFlagsPinned.length ? { shippingFlagsPinned } : {}),
              } satisfies Prisma.JsonObject,
            },
          });

        const product = await transaction.product.findUnique({
          where: { id },
          include: productInclude,
        });

        if (!product) throw new Error("Az átvett termék nem található.");
        return { product: toProductDetail(product), changed: result.count > 0 };
      },
      { isolationLevel: "Serializable" },
    );
  }

  /**
   * A VÁLTOZAT SAJÁT ÁRÁNAK SZERKESZTÉSE (T4.1-D3, 2. szelet). Egy tranzakció:
   *
   * - az ár a változatra, CSAK ha az a termékhez tartozik (`productId` a
   *   where ágban, tehát egy idegen változat-azonosító nem ír semmit);
   * - az előzmény ugyanabban a tranzakcióban (`recordOwnPrice`, a D2 szabálya:
   *   aki a `sellingGrossPrice`-t írja, az írja az előzményt is; csak változáskor
   *   keletkezik sor);
   * - a termék `updatedAt`-je is lép, mert a Medusa-vetítés esedékességét a
   *   termék-sor ideje adja: enélkül az új ár a termék következő, más okú
   *   változásáig nem menne ki;
   * - esemény a régi és az új árral, a végzővel.
   *
   * A pénznem a változat eddigi pénzneme, ennek hiányában forint (a tükör sem
   * hordoz mást, lásd `takeover-price.ts`). `null`: a változat nem ehhez a
   * termékhez tartozik.
   */
  async setVariantSellingPrice(
    productId: string,
    variantId: string,
    grossPrice: Prisma.Decimal,
    actorUserId?: string,
    /** a „most" kívülről: a rendes ár őre csak a még nem lejárt akciót nézi */
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    // két egyidejű mentésből a Serializable tranzakció az egyiket P2034-gyel bontja: az
    // újrapróbál, és a második mentés a frissebb előtte-képpel fut le (barracuda, #2130)
    return retryOnSerializationConflict(() =>
      this.setVariantSellingPriceOnce(
        productId,
        variantId,
        grossPrice,
        actorUserId,
        now,
      ),
    );
  }

  /**
   * A HELYI TERMÉK KÉSZLETKEZELÉSE (kártya 94f8e5d0, acrobot 71040): a szabály a tényekből dönt (`stockTrackingVerdict`), nemnél `StockRuleConflict` és semmi nem íródik; `null`, ha a termék nincs.
   * Egy Serializable tranzakcióban: a tények és az írás közé a SERIALIZABLE írók (a Postgres SSI csak Serializable tranzakciók között fogja meg az ütközést) nem férhetnek. Egy READ COMMITTED
   * pénztári eladás vagy leltár-mozgás a tényolvasás után beszúrhat egy sort, és a kapcsoló ezt nem látja (barracuda, #3457): az ablak egy kattintás és egy közben lefutó eladás. A termék-sor
   * `FOR UPDATE` zárja csak akkor védene, ha a mozgás-írók is zárolnák a sort; ezt előbb mérni kell.
   */
  setStockTracked(
    productId: string,
    next: boolean,
    actorUserId?: string,
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    return retryOnSerializationConflict(() =>
      this.productDatabase.$transaction(
        async (transaction) => {
          const current = (await transaction.product.findUnique({
            where: { id: productId },
            select: {
              origin: true,
              catalogAuthority: true,
              stockTracked: true,
            },
          })) as unknown as {
            origin: string | null;
            catalogAuthority: string | null;
            stockTracked: boolean;
          } | null;
          if (!current) return null;
          const verdict = stockTrackingVerdict(
            await this.localFacts(transaction, productId, current),
            current.stockTracked,
            next,
          );
          if (!verdict.allowed)
            throw new StockRuleConflict(verdict.code, verdict.message);
          if (current.stockTracked !== next) {
            await transaction.product.update({
              where: { id: productId },
              data: { stockTracked: next, updatedAt: now },
            });
            await transaction.domainEvent.create({
              data: {
                id: randomUUID(),
                eventType: "product.stock-tracked.set",
                aggregateType: "Product",
                aggregateId: productId,
                actorUserId,
                occurredAt: now,
                schemaVersion: 1,
                payload: {
                  from: current.stockTracked,
                  to: next,
                } satisfies Prisma.JsonObject,
              },
            });
          }
          const product = await transaction.product.findUnique({
            where: { id: productId },
            include: productInclude,
          });
          if (!product) throw new Error("A termék nem található.");
          return toProductDetail(product);
        },
        { isolationLevel: "Serializable" },
      ),
    );
  }

  /**
   * THE COMPOSITION OF A PACKAGE, REPLACED AS ONE LIST (card 808dbbbe); an empty list means the product is no package.
   * Serializable, so two saves cannot nest two packages into each other. The product row moves (`updatedAt`): that is what
   * sends the new composition and the new number to the shop. An unchanged list writes nothing. `null`: no such product.
   */
  setPackageComponents(
    productId: string,
    components: readonly { variantId: string; quantity: number }[],
    actorUserId?: string,
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    return retryOnSerializationConflict(() =>
      this.productDatabase.$transaction(
        async (transaction) => {
          const current = (await transaction.product.findUnique({
            where: { id: productId },
            select: {
              isPackage: true,
              packageComponents: {
                orderBy: { position: "asc" },
                select: { componentVariantId: true, quantity: true },
              },
            },
          })) as unknown as {
            isPackage: boolean;
            packageComponents: {
              componentVariantId: string;
              quantity: Prisma.Decimal;
            }[];
          } | null;
          if (!current) return null;
          const previousRows = current.packageComponents.map((row) => ({
            variantId: row.componentVariantId,
            quantity: Number(row.quantity),
          }));
          const nextRows = components.map(({ variantId, quantity }) => ({
            variantId,
            quantity,
          }));
          const isPackage = nextRows.length > 0;
          const unchanged =
            current.isPackage === isPackage &&
            previousRows.length === nextRows.length &&
            previousRows.every(
              (row, index) =>
                row.variantId === nextRows[index]!.variantId &&
                row.quantity === nextRows[index]!.quantity,
            );
          if (!unchanged) {
            if (isPackage)
              await this.assertPackageAllowed(
                transaction,
                productId,
                current.isPackage,
                nextRows.map((row) => row.variantId),
              );
            await transaction.productPackageComponent.deleteMany({
              where: { packageProductId: productId },
            });
            if (isPackage)
              await transaction.productPackageComponent.createMany({
                data: nextRows.map((row, position) => ({
                  packageProductId: productId,
                  componentVariantId: row.variantId,
                  quantity: row.quantity,
                  position,
                })),
              });
            await transaction.product.update({
              where: { id: productId },
              data: { isPackage, updatedAt: now },
            });
            await transaction.domainEvent.create({
              data: {
                id: randomUUID(),
                eventType: "product.package-components.set",
                aggregateType: "Product",
                aggregateId: productId,
                actorUserId,
                occurredAt: now,
                schemaVersion: 1,
                payload: {
                  // named apart on purpose: the select guard reads a bare `to` as a same-named constant elsewhere in the file
                  from: {
                    isPackage: current.isPackage,
                    components: previousRows,
                  },
                  to: { isPackage, components: nextRows },
                } satisfies Prisma.JsonObject,
              },
            });
          }
          const product = await transaction.product.findUnique({
            where: { id: productId },
            include: productInclude,
          });
          if (!product) throw new Error("A termék nem található.");
          return toProductDetail(product);
        },
        { isolationLevel: "Serializable" },
      ),
    );
  }

  private async assertPackageAllowed(
    transaction: ProductTransaction,
    productId: string,
    isPackage: boolean,
    variantIds: string[],
  ): Promise<void> {
    const [nonZero, usedInPackages, components] = await Promise.all([
      transaction.stockItem.findFirst({
        where: {
          variant: { productId },
          OR: [{ onHand: { not: 0 } }, { reserved: { not: 0 } }],
        },
        select: { id: true },
      }),
      transaction.productPackageComponent.count({
        where: { componentVariant: { productId } },
      }),
      transaction.productVariant.findMany({
        where: { id: { in: variantIds } },
        select: {
          id: true,
          sku: true,
          isActive: true,
          productId: true,
          product: { select: { isPackage: true } },
        },
      }) as unknown as Promise<
        {
          id: string;
          sku: string;
          isActive: boolean;
          productId: string;
          product: { isPackage: boolean };
        }[]
      >,
    ]);
    const verdict = packageCompositionVerdict(
      {
        productId,
        isPackage,
        hasNonZeroStock: nonZero !== null,
        usedInPackages,
        components: components.map((row) => ({
          variantId: row.id,
          productId: row.productId,
          sku: row.sku,
          isActive: row.isActive,
          productIsPackage: row.product.isPackage,
        })),
      },
      variantIds,
    );
    if (!verdict.allowed)
      throw new PackageRuleConflict(verdict.code, verdict.message);
  }

  /** The variants that may become components of this product: active, of another product that is no package. */
  async packageCandidates(
    productId: string,
    query: string,
  ): Promise<ProductPackageCandidate[]> {
    const words = searchWords(query);
    if (words.length === 0) return [];
    const rows = (await this.productDatabase.productVariant.findMany({
      where: {
        isActive: true,
        product: { isActive: true, isPackage: false, id: { not: productId } },
        AND: everyWordIn<Prisma.ProductVariantWhereInput>(words, (word) => [
          { sku: { contains: word, mode: "insensitive" } },
          { product: { name: { contains: word, mode: "insensitive" } } },
          { barcodes: { some: { code: { contains: word } } } },
        ]),
      },
      select: {
        id: true,
        sku: true,
        name: true,
        product: { select: { name: true } },
      },
      orderBy: { sku: "asc" },
      take: PACKAGE_CANDIDATE_LIMIT,
    })) as {
      id: string;
      sku: string;
      name: string | null;
      product: { name: string };
    }[];
    return rows.map((row) => ({
      variantId: row.id,
      sku: row.sku,
      name: row.name ?? row.product.name,
    }));
  }

  /** A helyi termék változatának mértékegysége (kártya 94f8e5d0, acrobot 71040); `null`, ha a változat nem a termékéé. A szabály: `unitChangeVerdict`. */
  setVariantUnit(
    productId: string,
    variantId: string,
    unit: string,
    actorUserId?: string,
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    return retryOnSerializationConflict(() =>
      this.productDatabase.$transaction(
        async (transaction) => {
          const product = (await transaction.product.findUnique({
            where: { id: productId },
            select: { origin: true, catalogAuthority: true },
          })) as unknown as {
            origin: string | null;
            catalogAuthority: string | null;
          } | null;
          if (!product) return null;
          const before = (await transaction.productVariant.findFirst({
            where: { id: variantId, productId },
            select: { unit: true },
          })) as unknown as { unit: string } | null;
          if (!before) return null;
          const verdict = unitChangeVerdict(
            await this.localFacts(transaction, productId, product),
          );
          if (!verdict.allowed)
            throw new StockRuleConflict(verdict.code, verdict.message);
          if (before.unit !== unit) {
            await transaction.productVariant.updateMany({
              where: { id: variantId, productId },
              data: { unit },
            });
            await transaction.product.update({
              where: { id: productId },
              data: { updatedAt: now },
            });
            await transaction.domainEvent.create({
              data: {
                id: randomUUID(),
                eventType: "product.variant.unit.set",
                aggregateType: "Product",
                aggregateId: productId,
                actorUserId,
                occurredAt: now,
                schemaVersion: 1,
                payload: {
                  variantId,
                  from: before.unit,
                  to: unit,
                } satisfies Prisma.JsonObject,
              },
            });
          }
          const detail = await transaction.product.findUnique({
            where: { id: productId },
            include: productInclude,
          });
          if (!detail) throw new Error("A termék nem található.");
          return toProductDetail(detail);
        },
        { isolationLevel: "Serializable" },
      ),
    );
  }

  /** A szabály tényei egy tranzakcióban: nem nulla készlet vagy foglalás, a mozgás-sorok és a pénztári eladás-sorok száma a termék változatain. */
  /** A webshop-kapcsolók tényei egy termékről (S1). A hívó tranzakciójában fut. */
  private async webshopFacts(
    transaction: ProductTransaction,
    productId: string,
    product: {
      origin: string | null;
      catalogAuthority: string | null;
      webshopSellable: boolean;
      webshopExcluded: boolean;
    },
  ): Promise<WebshopFacts> {
    const [
      activeVariantCount,
      unpricedActiveVariants,
      activeVariantsWithoutVat,
      imageCount,
      primaryWebshopCategories,
      slugRows,
      medusaLinks,
    ] = await Promise.all([
      transaction.productVariant.count({
        where: { productId, isActive: true },
      }),
      transaction.productVariant.count({
        where: { productId, isActive: true, sellingGrossPrice: null },
      }),
      transaction.productVariant.count({
        where: { productId, isActive: true, vatRate: null },
      }),
      transaction.productImage.count({ where: { productId } }),
      // csak AKTÍV webshop-kategória számít: a vetítés az inaktívat kihagyná, és a termék kategória nélkül kerülne ki (barracuda 71396)
      transaction.storeCategoryProduct.count({
        where: {
          productId,
          isPrimary: true,
          storeCategory: { isActive: true },
        },
      }),
      transaction.channelListing.count({
        where: { productId, channel: "WEBSHOP", slug: { not: null } },
      }),
      transaction.externalReference.count({
        where: { system: "MEDUSA", entityType: "Product", entityId: productId },
      }),
    ]);
    return {
      origin: product.origin,
      catalogAuthority: product.catalogAuthority,
      webshopExcluded: product.webshopExcluded,
      webshopSellable: product.webshopSellable,
      hasMedusaLink: medusaLinks > 0,
      activeVariantCount,
      unpricedActiveVariants,
      activeVariantsWithoutVat,
      imageCount,
      hasPrimaryWebshopCategory: primaryWebshopCategories > 0,
      hasWebshopSlug: slugRows > 0,
    };
  }

  /**
   * A WEBSHOPRA FELVÉTEL / KIZÁRÁS (S1, acrobot 71091): a szabály `local-product-webshop-rules.ts`. Serializable tranzakcióban, mint a készletkezelés kapcsolója: a tények és az írás együtt.
   * A felvétel után a slug a tranzakción kívül keletkezik (a hívó, `WebshopSlugService`), mert az egyediségét a saját útja dönti el.
   */
  setWebshopExcluded(
    productId: string,
    next: boolean,
    actorUserId?: string,
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    return retryOnSerializationConflict(() =>
      this.productDatabase.$transaction(
        async (transaction) => {
          const current = (await transaction.product.findUnique({
            where: { id: productId },
            select: {
              origin: true,
              catalogAuthority: true,
              webshopSellable: true,
              webshopExcluded: true,
            },
          })) as unknown as {
            origin: string | null;
            catalogAuthority: string | null;
            webshopSellable: boolean;
            webshopExcluded: boolean;
          } | null;
          if (!current) return null;
          const verdict = webshopExclusionVerdict(
            await this.webshopFacts(transaction, productId, current),
            next,
          );
          if (!verdict.allowed)
            throw new WebshopRuleConflict(verdict.code, verdict.message);
          if (current.webshopExcluded !== next) {
            await transaction.product.update({
              where: { id: productId },
              data: { webshopExcluded: next, updatedAt: now },
            });
            await transaction.domainEvent.create({
              data: {
                id: randomUUID(),
                eventType: "product.webshop-excluded.set",
                aggregateType: "Product",
                aggregateId: productId,
                actorUserId,
                occurredAt: now,
                schemaVersion: 1,
                payload: {
                  from: current.webshopExcluded,
                  to: next,
                } satisfies Prisma.JsonObject,
              },
            });
          }
          const product = await transaction.product.findUnique({
            where: { id: productId },
            include: productInclude,
          });
          if (!product) throw new Error("A termék nem található.");
          return toProductDetail(product);
        },
        { isolationLevel: "Serializable" },
      ),
    );
  }

  /**
   * AZ OS ELREJTÉSE (`webshopHiddenByOs`), BÁRMELY GAZDÁJÚ TERMÉKEN (task os-webshop-kategoria-felulir, acrobot 74679). Serializable tranzakcióban; nincs előfeltétel (az elrejtés mindig megengedett, a feloldás is: a
   * termék ilyenkor a mostani `webshopSellable` és a többi kapu szerint dönt). A termék sora mozdul (`updatedAt`), mert a vetítés esedékesség-vizsgálata enélkül a váltást csak a következő teljes körben látná.
   * A változatlan érték nem ír semmit.
   */
  setWebshopHidden(
    productId: string,
    next: boolean,
    actorUserId?: string,
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    return retryOnSerializationConflict(() =>
      this.productDatabase.$transaction(
        async (transaction) => {
          const current = (await transaction.product.findUnique({
            where: { id: productId },
            select: { webshopHiddenByOs: true },
          })) as unknown as { webshopHiddenByOs: boolean } | null;
          if (!current) return null;
          if (current.webshopHiddenByOs !== next) {
            await transaction.product.update({
              where: { id: productId },
              data: { webshopHiddenByOs: next, updatedAt: now },
            });
            await transaction.domainEvent.create({
              data: {
                id: randomUUID(),
                eventType: "product.webshop-hidden.set",
                aggregateType: "Product",
                aggregateId: productId,
                actorUserId,
                occurredAt: now,
                schemaVersion: 1,
                payload: {
                  from: current.webshopHiddenByOs,
                  to: next,
                } satisfies Prisma.JsonObject,
              },
            });
          }
          const product = await transaction.product.findUnique({
            where: { id: productId },
            include: productInclude,
          });
          if (!product) throw new Error("A termék nem található.");
          return toProductDetail(product);
        },
        { isolationLevel: "Serializable" },
      ),
    );
  }

  /**
   * AZ OS SAJAT RENDELESI KORLATA (`ownMinimumOrderQuantity`, `ownOrderQuantityStep`; acrobot 77810, kartya 53e6be68), barmely gazdaju termeken.
   * Serializable tranzakcioban, mint az elrejtes: a valtozas egy `product.order-limits.set` esemeny (elotte es utana, szovegkent), es a termek sora
   * mozdul (`updatedAt`), hogy a vetites esedekesseg-vizsgalata lassa. A valtozatlan ertek nem ir semmit.
   */
  setOrderLimits(
    productId: string,
    next: {
      minimumOrderQuantity: number | null;
      orderQuantityStep: number | null;
    },
    actorUserId?: string,
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    const text = (value: { toString(): string } | number | null | undefined) =>
      value === null || value === undefined
        ? null
        : new Prisma.Decimal(value.toString()).toString();
    return retryOnSerializationConflict(() =>
      this.productDatabase.$transaction(
        async (transaction) => {
          const current = (await transaction.product.findUnique({
            where: { id: productId },
            select: {
              ownMinimumOrderQuantity: true,
              ownOrderQuantityStep: true,
            },
          })) as unknown as {
            ownMinimumOrderQuantity: { toString(): string } | null;
            ownOrderQuantityStep: { toString(): string } | null;
          } | null;
          if (!current) return null;
          const from = {
            minimumOrderQuantity: text(current.ownMinimumOrderQuantity),
            orderQuantityStep: text(current.ownOrderQuantityStep),
          };
          const to = {
            minimumOrderQuantity: text(next.minimumOrderQuantity),
            orderQuantityStep: text(next.orderQuantityStep),
          };
          if (
            from.minimumOrderQuantity !== to.minimumOrderQuantity ||
            from.orderQuantityStep !== to.orderQuantityStep
          ) {
            await transaction.product.update({
              where: { id: productId },
              data: {
                ownMinimumOrderQuantity:
                  to.minimumOrderQuantity === null
                    ? null
                    : new Prisma.Decimal(to.minimumOrderQuantity),
                ownOrderQuantityStep:
                  to.orderQuantityStep === null
                    ? null
                    : new Prisma.Decimal(to.orderQuantityStep),
                updatedAt: now,
              },
            });
            await transaction.domainEvent.create({
              data: {
                id: randomUUID(),
                eventType: "product.order-limits.set",
                aggregateType: "Product",
                aggregateId: productId,
                actorUserId,
                occurredAt: now,
                schemaVersion: 1,
                payload: { from, to } satisfies Prisma.JsonObject,
              },
            });
          }
          const product = await transaction.product.findUnique({
            where: { id: productId },
            include: productInclude,
          });
          if (!product) throw new Error("A termék nem található.");
          return toProductDetail(product);
        },
        { isolationLevel: "Serializable" },
      ),
    );
  }

  private async localFacts(
    transaction: ProductTransaction,
    productId: string,
    product: { origin: string | null; catalogAuthority: string | null },
  ): Promise<LocalProductFacts> {
    const [nonZero, movementLines, posSaleLines] = await Promise.all([
      transaction.stockItem.findFirst({
        where: {
          variant: { productId },
          OR: [{ onHand: { not: 0 } }, { reserved: { not: 0 } }],
        },
        select: { id: true },
      }),
      transaction.stockMovementLine.count({
        where: { variant: { productId } },
      }),
      transaction.salesOrderLine.count({ where: { variant: { productId } } }),
    ]);
    return {
      origin: product.origin,
      catalogAuthority: product.catalogAuthority,
      hasNonZeroStock: nonZero !== null,
      movementLines,
      posSaleLines,
    };
  }

  /** A változat ÁFA-kulcsa (kártya f95615b5), egy tranzakcióban a domain-eseménnyel; `null`, ha a változat nem a termékéé. */
  async setVariantVatRate(
    productId: string,
    variantId: string,
    vatRate: Prisma.Decimal | null,
    actorUserId?: string,
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    return this.productDatabase.$transaction(async (transaction) => {
      // the select asks for the VAT rate only; the narrow database type names the price editors' before-image
      const before = (await transaction.productVariant.findFirst({
        where: { id: variantId, productId },
        select: { vatRate: true },
      })) as { vatRate: Prisma.Decimal | null } | null;
      if (!before) return null;
      await transaction.productVariant.updateMany({
        where: { id: variantId, productId },
        data: { vatRate },
      });
      await transaction.product.update({
        where: { id: productId },
        data: { updatedAt: now },
      });
      await transaction.domainEvent.create({
        data: {
          id: randomUUID(),
          eventType: "product.variant.vat-rate.set",
          aggregateType: "Product",
          aggregateId: productId,
          actorUserId,
          occurredAt: now,
          schemaVersion: 1,
          payload: {
            variantId,
            from: before.vatRate?.toString() ?? null,
            to: vatRate?.toString() ?? null,
          } satisfies Prisma.JsonObject,
        },
      });
      const product = await transaction.product.findUnique({
        where: { id: productId },
        include: productInclude,
      });
      if (!product) throw new Error("A termék nem található.");
      return toProductDetail(product);
    });
  }

  private setVariantSellingPriceOnce(
    productId: string,
    variantId: string,
    grossPrice: Prisma.Decimal,
    actorUserId: string | undefined,
    now: Date,
  ): Promise<ProductDetail | null> {
    return this.productDatabase.$transaction(
      async (transaction) => {
        const before = await transaction.productVariant.findFirst({
          where: { id: variantId, productId },
          select: VARIANT_PRICE_BEFORE_SELECT,
        });
        if (!before) return null;
        // a futó vagy jövőbeli akció alá a rendes ár nem mehet; a lejárt akció
        // mezői a helyükön maradnak (törlést semmi nem végez), az már nem köt (barracuda, #2147)
        if (
          before.sellingSaleGrossPrice &&
          before.sellingSaleEndsAt &&
          before.sellingSaleEndsAt > now &&
          !before.sellingSaleGrossPrice.lessThan(grossPrice)
        )
          throw new VariantSaleConflict(
            "sale-not-lower",
            grossPrice.toString(),
            before.sellingSaleGrossPrice.toString(),
          );
        const currency = before.sellingPriceCurrency ?? "HUF";
        await transaction.productVariant.updateMany({
          where: { id: variantId, productId },
          data: {
            sellingGrossPrice: grossPrice,
            sellingPriceCurrency: currency,
          },
        });
        const history = await recordOwnPrice(transaction, {
          productId,
          variantId,
          currency,
          grossPrice,
          // a mentés pillanatában futó akció: a bolt annak az árát mutatja tovább, a sor ne állítsa az ellenkezőjét
          saleGrossPrice: isOwnSaleActive(before, now)
            ? before.sellingSaleGrossPrice
            : null,
          observedAt: now,
        });
        await transaction.product.update({
          where: { id: productId },
          data: { updatedAt: now },
        });
        await transaction.domainEvent.create({
          data: {
            id: randomUUID(),
            eventType: "product.variant.selling-price.set",
            aggregateType: "Product",
            aggregateId: productId,
            actorUserId,
            occurredAt: now,
            schemaVersion: 1,
            payload: {
              variantId,
              from: before.sellingGrossPrice?.toString() ?? null,
              to: grossPrice.toString(),
              currency,
              history,
            } satisfies Prisma.JsonObject,
          },
        });
        const product = await transaction.product.findUnique({
          where: { id: productId },
          include: productInclude,
        });
        if (!product) throw new Error("A termék nem található.");
        return toProductDetail(product);
      },
      { isolationLevel: "Serializable" },
    );
  }

  /**
   * A VÁLTOZAT SAJÁT AKCIÓJA (T4.1-D3, akciós ár 1. szelet): beállítás vagy, `null`
   * akcióval, törlés. Az akció a saját eladási árnál olcsóbb kell legyen
   * (`VariantSaleConflict`). A termék `updatedAt`-je lép, és esemény íródik, mint
   * az árnál.
   *
   * AMIT EZ A SZELET SZÁNDÉKOSAN NEM CSINÁL: az akció sem a boltba (vetítés), sem
   * az árelőzménybe nem kerül. A kettő együtt jön a következő szeletben, a
   * határidős esedékességgel, hogy az előzmény mindig azt rögzítse, amit a vevő
   * a boltban látott: egy most írt akció-sor egy olyan árat állítana, amit a bolt
   * még nem mutat.
   */
  async setVariantSale(
    productId: string,
    variantId: string,
    sale: VariantSale | null,
    actorUserId?: string,
    /** a „most" kívülről: a futó akció kezdetének őre ehhez mér */
    now: Date = new Date(),
  ): Promise<ProductDetail | null> {
    return retryOnSerializationConflict(() =>
      this.productDatabase.$transaction(
        async (transaction) => {
          const before = await transaction.productVariant.findFirst({
            where: { id: variantId, productId },
            select: VARIANT_PRICE_BEFORE_SELECT,
          });
          if (!before) return null;
          if (sale && !before.sellingGrossPrice)
            throw new VariantSaleConflict(
              "own-price-missing",
              null,
              sale.grossPrice.toString(),
            );
          if (sale && !sale.grossPrice.lessThan(before.sellingGrossPrice!))
            throw new VariantSaleConflict(
              "sale-not-lower",
              before.sellingGrossPrice!.toString(),
              sale.grossPrice.toString(),
            );
          /*
            A FUTÓ AKCIÓ KEZDETE NEM MOZDUL (barracuda, #2219). Az Omnibus a csökkentés kezdete előtti 30 napot nézi,
            és a saját akció kezdete a változat mezője (`currentReductionStart`): egy későbbre tett kezdet az ablakba
            húzná ugyanennek az akciónak a korábbi, akciós sorait, és az akció a saját referenciája lenne (acrobot
            41899 ezt kizárja). Az ár és a vég módosítható; új kezdet törléssel és új akcióval jár.
          */
          if (
            sale &&
            isOwnSaleActive(before, now) &&
            sale.startsAt.getTime() !== before.sellingSaleStartsAt!.getTime()
          )
            throw new VariantSaleConflict(
              "sale-start-locked",
              before.sellingGrossPrice?.toString() ?? null,
              sale.grossPrice.toString(),
            );
          await transaction.productVariant.updateMany({
            where: { id: variantId, productId },
            data: {
              sellingSaleGrossPrice: sale?.grossPrice ?? null,
              sellingSaleStartsAt: sale?.startsAt ?? null,
              sellingSaleEndsAt: sale?.endsAt ?? null,
            },
          });
          return this.touchAndRead(transaction, productId, actorUserId, {
            eventType: sale ? OWN_SALE_SET_EVENT : OWN_SALE_CLEARED_EVENT,
            payload: {
              variantId,
              from: saleImage(before),
              to: sale
                ? {
                    grossPrice: sale.grossPrice.toString(),
                    startsAt: sale.startsAt.toISOString(),
                    endsAt: sale.endsAt.toISOString(),
                  }
                : null,
            },
          });
        },
        { isolationLevel: "Serializable" },
      ),
    );
  }

  /**
   * EGY KÉP ALT-SZÖVEGE (T4.1-D3, 4. szelet). Csak a termék saját képén (`productId`
   * a where ágban); a termék `updatedAt`-je lép, mert a Medusa-vetítés esedékessége a
   * termék-sorból olvas, és az alt a termék metaadatában megy ki. `null`: a kép nem
   * ehhez a termékhez tartozik.
   */
  async setImageAltText(
    productId: string,
    imageId: string,
    altText: string | null,
    actorUserId?: string,
  ): Promise<ProductDetail | null> {
    return this.productDatabase.$transaction(async (transaction) => {
      const written = await transaction.productImage.updateMany({
        where: { id: imageId, productId },
        data: { altText },
      });
      if (written.count === 0) return null;
      return this.touchAndRead(transaction, productId, actorUserId, {
        eventType: "product.image.alt-text.set",
        payload: { imageId, altText },
      });
    });
  }

  /**
   * A KÉPEK SORRENDJE: a `sortOrder` a megadott sorrend indexe. A lista a termék
   * MINDEN képét pontosan egyszer tartalmazza, különben semmi nem íródik (`null`):
   * egy hiányzó kép a régi sorszámával a többi közé csúszna, egy idegen pedig egy
   * másik termék sorrendjét írná.
   */
  async setImageOrder(
    productId: string,
    imageIds: string[],
    actorUserId?: string,
  ): Promise<ProductDetail | null> {
    return this.productDatabase.$transaction(async (transaction) => {
      // egy közben feltöltött vagy törölt kép ne csússzon a beolvasás és az írás közé (barracuda, #2139)
      await lockProduct(transaction, productId);
      const own = await transaction.productImage.findMany({
        where: { productId },
        select: { id: true },
      });
      const ownIds = new Set(own.map((image) => image.id));
      if (
        imageIds.length !== ownIds.size ||
        new Set(imageIds).size !== imageIds.length ||
        imageIds.some((id) => !ownIds.has(id))
      )
        return null;
      for (const [sortOrder, id] of imageIds.entries())
        await transaction.productImage.updateMany({
          where: { id, productId },
          data: { sortOrder },
        });
      return this.touchAndRead(transaction, productId, actorUserId, {
        eventType: "product.image.order.set",
        payload: { imageIds },
      });
    });
  }

  /**
   * EGY FELTÖLTÖTT KÉP A LISTA VÉGÉRE (T4.1-D3, 6. szelet). A termék sora
   * zárolva: két egyidejű feltöltés ne kapja ugyanazt a sorszámot, és egy
   * sorrend-írás ne hagyja ki az újat. A `[productId, url]` egyedi kulcs ütközése
   * (ugyanaz a kép másodszor) P2002-vel dob; a hívó dönt róla.
   *
   * A FÁJLT A HÍVÓ A ZÁR ALATT ÍRJA (`storeFile`), a sor előtt (a sor csak létező
   * fájlra mutathat, a másoló mintája). A zár előtt írva egy egyidejű törlés
   * takarítása a sor létrejötte előtt elvihette volna (barracuda, #2142): a
   * takarítás ugyanezt a zárat veszi fel (`releaseImageFileIfUnused`).
   */
  async addUploadedImage(
    productId: string,
    image: UploadedProductImage,
    storeFile: () => Promise<void>,
    actorUserId?: string,
  ): Promise<ProductDetail> {
    return this.productDatabase.$transaction(
      async (transaction) => {
        await lockProduct(transaction, productId);
        await storeFile();
        const last = await transaction.productImage.aggregate({
          where: { productId },
          _max: { sortOrder: true },
        });
        const created = await transaction.productImage.create({
          data: {
            productId,
            url: image.url,
            storageKey: image.storageKey,
            fileName: image.fileName,
            sortOrder: (last._max.sortOrder ?? -1) + 1,
            source: UPLOADED_IMAGE_SOURCE,
          },
          select: { id: true },
        });
        return this.touchAndRead(transaction, productId, actorUserId, {
          eventType: "product.image.uploaded",
          payload: { imageId: created.id, fileName: image.fileName },
        });
      },
      // a fájl-írás a zár alatt fut: egy 10 MB-os kép lassú lemezre írva elérheti a
      // Prisma 5 mp-es alapértelmezését (barracuda, #2145)
      { timeout: UPLOAD_TRANSACTION_TIMEOUT_MS },
    );
  }

  /**
   * EGY KÉP TÖRLÉSE (T4.1-D3, 6. szelet). Csak ennek a terméknek a képe; idegen
   * vagy nem létező azonosítóra `null`, és semmi nem íródik. A törölt sort
   * visszaadja, mert a fájlt a hívó a tranzakció UTÁN viszi el: egy visszagörgetett
   * törlés után a sor megmarad, és a fájljának is meg kell maradnia.
   */
  async removeImage(
    productId: string,
    imageId: string,
    actorUserId?: string,
  ): Promise<{ product: ProductDetail; removed: StoredProductImage } | null> {
    return this.productDatabase.$transaction(async (transaction) => {
      await lockProduct(transaction, productId);
      const removed = await transaction.productImage.findFirst({
        where: { id: imageId, productId },
        select: STORED_IMAGE_SELECT,
      });
      if (!removed) return null;
      await transaction.productImage.deleteMany({
        where: { id: imageId, productId },
      });
      const product = await this.touchAndRead(
        transaction,
        productId,
        actorUserId,
        {
          eventType: "product.image.removed",
          payload: { imageId, url: removed.url },
        },
      );
      return { product, removed };
    });
  }

  /**
   * EGY KÉP FÁJLJÁNAK TAKARÍTÁSA, CSAK HA MÁR NINCS RÁ SOR (barracuda, #2142). A
   * termék zárja alatt: egy közben futó újrafeltöltés vagy előtte írta a sort
   * (akkor a fájl marad), vagy utána írja a fájlt (akkor újra felteszi). `true`,
   * ha a fájl ment.
   */
  async releaseImageFileIfUnused(
    productId: string,
    url: string,
    releaseFile: () => Promise<void>,
  ): Promise<boolean> {
    return this.productDatabase.$transaction(async (transaction) => {
      await lockProduct(transaction, productId);
      const still = await transaction.productImage.findFirst({
        where: { productId, url },
        select: STORED_IMAGE_SELECT,
      });
      if (still) return false;
      await releaseFile();
      return true;
    });
  }

  /** Egy kép sora a fájl kiolvasásához; csak ennek a terméknek a képe. */
  findImage(
    productId: string,
    imageId: string,
  ): Promise<StoredProductImage | null> {
    return this.productDatabase.productImage.findFirst({
      where: { id: imageId, productId },
      select: STORED_IMAGE_SELECT,
    });
  }

  /** A termék esedékessé tétele a vetítésnek, az esemény, és a friss részletek. */
  private async touchAndRead(
    transaction: ProductTransaction,
    productId: string,
    actorUserId: string | undefined,
    event: { eventType: string; payload: Prisma.JsonObject },
  ): Promise<ProductDetail> {
    const now = new Date();
    await transaction.product.update({
      where: { id: productId },
      data: { updatedAt: now },
    });
    await transaction.domainEvent.create({
      data: {
        id: randomUUID(),
        eventType: event.eventType,
        aggregateType: "Product",
        aggregateId: productId,
        actorUserId,
        occurredAt: now,
        schemaVersion: 1,
        payload: event.payload,
      },
    });
    const product = await transaction.product.findUnique({
      where: { id: productId },
      include: productInclude,
    });
    if (!product) throw new Error("A termék nem található.");
    return toProductDetail(product);
  }

  async listCategoryOptions(): Promise<CatalogOption[]> {
    const categories = await this.productDatabase.category.findMany({
      select: { id: true, name: true, parentId: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    const byId = new Map(categories.map((category) => [category.id, category]));

    const labelFor = (category: (typeof categories)[number]) => {
      const labels = [category.name];
      const visited = new Set([category.id]);
      let parentId = category.parentId;
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parent = byId.get(parentId);
        if (!parent) break;
        labels.unshift(parent.name);
        parentId = parent.parentId;
      }
      return labels.join(" / ");
    };

    return categories
      .map((category) => ({ id: category.id, label: labelFor(category) }))
      .sort((left, right) =>
        left.label.localeCompare(right.label, "hu", { sensitivity: "base" }),
      );
  }

  async listBrandOptions(): Promise<CatalogOption[]> {
    const brands = await this.productDatabase.brand.findMany({
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return brands.map((brand) => ({ id: brand.id, label: brand.name }));
  }
}
