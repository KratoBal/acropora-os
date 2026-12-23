import { createHash } from "node:crypto";

import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import { applyUnasShippingFlags } from "../../products/shipping-profile-sources.js";
import { kellUjArSor } from "./unas-ar-tortenet.js";
import { utolsoTukorArSor } from "./unas-ar-tortenet-olvaso.js";
import type {
  CanonicalUnasProduct,
  UnasApiCategory,
  UnasApiProduct,
  UnasApiStock,
  UnasProductIdentitySnapshot,
  UnasProductSyncDiff,
  UnasProductSyncSummary,
} from "@acropora/types";

import {
  unasVariantKey,
  unasVariantLabel,
  unasVariantSku,
} from "../../common/unas-variant.util.js";
import { writeSearchDocument } from "../../integrations/ai-product-search/ai-product-search.writer.js";
import { resolveSimilarProducts } from "./unas-similar-products.mapping.js";

/**
 * HANY FELOLDATLAN HIVATKOZAST NEVEZUNK MEG A NAPLOBAN.
 *
 * A TELJES szam a szamlalobol megy ki; ez a lista csak MINTA. Egy tizezres
 * felsorolas ugyanaz, mint a nulla: senki nem olvassa el, es a valodi jel
 * elvesz benne. Tiz eleg ahhoz, hogy valaki a UNAS feluleten megnezze, MI az.
 */
const UNRESOLVED_MINTA = 10;
import { syncUnasPackageComposition } from "./unas-package-composition.js";
import {
  describeSkipped,
  partitionByUnasAuthority,
  type SkippedProduct,
} from "./unas-write-policy.js";
import {
  descriptionImageReferences,
  ownImageReferenceHosts,
} from "./description-image-references.js";

const json = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const eventId = (...parts: string[]) =>
  createHash("sha256").update(parts.join("|")).digest("hex");
const categorySlug = (category: UnasApiCategory) =>
  `unas-${category.externalId}-${
    category.name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "category"
  }`;
const absoluteHttpUrl = (candidate: string | null) => {
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
};
const snapshotData = (product: CanonicalUnasProduct, syncedAt: Date) => ({
  netPrice: product.netPrice,
  grossPrice: product.grossPrice,
  saleNetPrice: product.saleNetPrice,
  saleGrossPrice: product.saleGrossPrice,
  saleStartsAt: product.saleStartsAt ? new Date(product.saleStartsAt) : null,
  saleEndsAt: product.saleEndsAt ? new Date(product.saleEndsAt) : null,
  priceDisplay: product.priceDisplay,
  descriptionShort: product.descriptionShort,
  descriptionLong: product.descriptionLong,
  descriptionShortIsHtml: product.descriptionShortIsHtml,
  descriptionLongIsHtml: product.descriptionLongIsHtml,
  productUrl: product.productUrl,
  sefUrl: product.sefUrl,
  manufacturerUrl: product.manufacturerUrl,
  vatRate: product.vatRate,
  minimumOrderQuantity: product.minimumOrderQuantity,
  maximumOrderQuantity: product.maximumOrderQuantity,
  orderQuantityStep: product.orderQuantityStep,
  backorderAllowed: product.backorderAllowed,
  variantStockEnabled:
    product.variantStockEnabled === true || product.variantStocks.length > 0,
  lowStockThreshold: product.lowStockThreshold,
  reportedStock: product.reportedStock,
  reportedStockSyncedAt:
    product.variantStocks.length > 0
      ? null
      : product.reportedStock !== null
        ? syncedAt
        : undefined,
  isPackageProduct: product.isPackageProduct,
  packageComponents: json(product.packageComponents),
  primaryCategoryExternalId: product.primaryCategoryExternalId,
  alternativeCategoryExternalIds: json(product.alternativeCategoryExternalIds),
  images: json(product.images),
  parameters: json(product.parameters),
  seo: json(product.seo),
  rawPayload: json(product.rawPayload),
});
const ACTIVE_SYNC_KEY = "UNAS_PRODUCTS";
const STALE_RUN_AFTER_MS = 15 * 60_000;

/**
 * A UNAS `base` STATUSZ NEGY ERTEKE, ES AMELYIK KETTO A BOLTBAN AL.
 *
 * A UNAS sajat dokumentacioja szerint: 0=inaktiv, 1=aktiv, 2=aktiv/uj,
 * 3=aktiv/nem vasarolhato. A szabaly 2026-09-04-ig CSAK az `1` erteket fogadta
 * el, es ezzel 54 olyan termeket zart ki, ami MA elo es megvasarolhato.
 *
 * HAROM FUGGETLEN MERES VAGOTT EGYBE a dokumentacioval (acrobot es polip,
 * 2026-09-04): a `base=0` lapok 404-et adnak; a `base=1` es a `base=2` lapok
 * 200-at ES azonos vasarlasi jelolo-szamot; a `base=3` lapok 200-at, de
 * kevesebb gombbal.
 *
 * ES A `3` SZANDEKOSAN KIMARAD. Az "aktiv, de nem vasarolhato" -- vagyis rokona
 * az `Inquire=1` csoportnak, amit ez a szabaly szinten kizar. Egy termek,
 * amit meg lehet nezni, de nem lehet megvenni, NEM "eladhato a webshopban", es
 * a bevetele kulon dontes, nem ennek a javitasnak a mellekhatasa.
 */
const WEBSHOP_LISTED_BASE_STATUSES = new Set(["1", "2"]);

/// OS-side import rule only: it never writes to UNAS or Medusa.
export function webshopSellableFromUnas(
  product: Pick<UnasApiProduct, "externalStatus" | "inquireOnly">,
): boolean {
  const isListedInWebshop =
    product.externalStatus !== null &&
    product.externalStatus !== undefined &&
    WEBSHOP_LISTED_BASE_STATUSES.has(product.externalStatus);
  const isInquiryOnly = product.inquireOnly === true;
  return isListedInWebshop && !isInquiryOnly;
}

async function closeRetiredVariantOutbox(
  transaction: Prisma.TransactionClient,
  variantIds: string[],
  syncedAt: Date,
) {
  if (variantIds.length === 0) return;
  await transaction.unasStockSyncOutbox.updateMany({
    where: {
      variantId: { in: variantIds },
      status: { in: ["PENDING", "PROCESSING", "FAILED", "DEAD_LETTER"] },
    },
    data: {
      status: "SUCCEEDED",
      lastError: null,
      leaseExpiresAt: null,
      resolutionNote: "unas_variant_mapping_retired:product_sync",
      processedAt: syncedAt,
    },
  });
}

async function syncProductVariants(
  transaction: Prisma.TransactionClient,
  productId: string,
  source: CanonicalUnasProduct,
  syncedAt: Date,
) {
  const hasVariantStock =
    source.variantStockEnabled === true || source.variantStocks.length > 0;
  if (hasVariantStock && source.variantStocks.length === 0)
    throw new Error(`UNAS_VARIANT_STOCK_ROWS_MISSING:${source.sku}`);

  const expected = hasVariantStock
    ? source.variantStocks.map((stock) => {
        const key = unasVariantKey(stock.values);
        if (!key) throw new Error(`UNAS_VARIANT_VALUES_MISSING:${source.sku}`);
        return {
          key,
          sku: unasVariantSku(source.sku, key),
          name: `${source.name} — ${unasVariantLabel(stock.values)}`,
          values: stock.values,
          reportedStock: stock.reportedStock,
          extraGrossPrice: stock.extraGrossPrice,
        };
      })
    : [
        {
          key: null,
          sku: source.sku,
          name: source.name,
          values: null,
          reportedStock: source.reportedStock,
          /**
           * A VALTOZAT NELKULI TERMEKNEK NINCS FELARA, ES EZ NEM UGYANAZ,
           * MINT A NULLA: nincs tengely, tehat nincs mihez felarat rendelni.
           */
          extraGrossPrice: null,
        },
      ];
  const keys = expected.flatMap((item) => (item.key ? [item.key] : []));
  if (new Set(keys).size !== keys.length)
    throw new Error(`DUPLICATE_UNAS_VARIANT_COMBINATION:${source.sku}`);

  const existing = await transaction.productVariant.findMany({
    where: { productId },
    select: { id: true, sku: true, unasVariantKey: true, isActive: true },
  });

  if (!hasVariantStock) {
    const mapped = existing.filter((item) => item.unasVariantKey === null);
    if (mapped.length > 1)
      throw new Error(`UNAS_MIRROR_VARIANT_CARDINALITY:${source.sku}`);
    const target = mapped[0];
    if (target) {
      await transaction.productVariant.update({
        where: { id: target.id },
        data: {
          sku: source.sku,
          name: source.name,
          unit: source.unit ?? "db",
          vatRate: source.vatRate,
          manufacturerPartNumber: source.manufacturerPartNumber,
          secondaryUnit: source.secondaryUnit,
          secondaryUnitFactor: source.secondaryUnitFactor,
          isActive: true,
          unasBaseSku: source.sku,
          unasVariantValues: Prisma.DbNull,
          unasReportedStock: source.reportedStock,
          unasReportedStockSyncedAt:
            source.reportedStock === null ? null : syncedAt,
        },
      });
    } else {
      await transaction.productVariant.create({
        data: {
          productId,
          sku: source.sku,
          name: source.name,
          unit: source.unit ?? "db",
          vatRate: source.vatRate,
          manufacturerPartNumber: source.manufacturerPartNumber,
          secondaryUnit: source.secondaryUnit,
          secondaryUnitFactor: source.secondaryUnitFactor,
          unasBaseSku: source.sku,
          unasReportedStock: source.reportedStock,
          unasReportedStockSyncedAt:
            source.reportedStock === null ? null : syncedAt,
        },
      });
    }
    const retired = existing.filter(
      (item) => item.unasVariantKey !== null && item.isActive,
    );
    if (retired.length > 0) {
      await transaction.productVariant.updateMany({
        where: { id: { in: retired.map((item) => item.id) } },
        data: { isActive: false },
      });
      await closeRetiredVariantOutbox(
        transaction,
        retired.map((item) => item.id),
        syncedAt,
      );
    }
    return;
  }

  // The old single aggregate variant is kept as inactive history instead
  // of being assigned to an arbitrary first UNAS combination.
  const legacy = existing.filter((item) => item.unasVariantKey === null);
  if (legacy.length > 0) {
    await transaction.productVariant.updateMany({
      where: { id: { in: legacy.map((item) => item.id) } },
      data: { isActive: false, unasBaseSku: source.sku },
    });
    await closeRetiredVariantOutbox(
      transaction,
      legacy.map((item) => item.id),
      syncedAt,
    );
  }

  const activeKeys = new Set(keys);
  const retired = existing.filter(
    (item) => item.unasVariantKey && !activeKeys.has(item.unasVariantKey),
  );
  if (retired.length > 0) {
    await transaction.productVariant.updateMany({
      where: { id: { in: retired.map((item) => item.id) } },
      data: { isActive: false },
    });
    await closeRetiredVariantOutbox(
      transaction,
      retired.map((item) => item.id),
      syncedAt,
    );
  }

  for (const item of expected) {
    const mapped = existing.find(
      (candidate) => candidate.unasVariantKey === item.key,
    );
    const data = {
      sku: item.sku,
      name: item.name,
      unit: source.unit ?? "db",
      vatRate: source.vatRate,
      manufacturerPartNumber: source.manufacturerPartNumber,
      secondaryUnit: source.secondaryUnit,
      secondaryUnitFactor: source.secondaryUnitFactor,
      isActive: true,
      unasBaseSku: source.sku,
      unasVariantKey: item.key,
      unasVariantValues: json(item.values),
      unasVariantExtraGrossPrice: item.extraGrossPrice,
      unasReportedStock: item.reportedStock,
      unasReportedStockSyncedAt: syncedAt,
    };
    if (mapped)
      await transaction.productVariant.update({
        where: { id: mapped.id },
        data,
      });
    else
      await transaction.productVariant.create({
        data: { productId, ...data },
      });
  }
}

@Injectable()
export class UnasProductSyncRepository extends Repository {
  constructor() {
    super(prisma);
  }

  async getCursor(): Promise<Date | null> {
    const cursor = await prisma.integrationCursor.findUnique({
      where: { provider_stream: { provider: "UNAS", stream: "PRODUCTS" } },
    });
    return cursor?.lastSuccessfulWindowEnd ?? null;
  }

  async getStockCursor(): Promise<Date | null> {
    const cursor = await prisma.integrationCursor.findUnique({
      where: { provider_stream: { provider: "UNAS", stream: "STOCKS" } },
    });
    return cursor?.lastSuccessfulWindowEnd ?? null;
  }

  async createRun(input: {
    kind: "FULL" | "INCREMENTAL";
    windowStart: Date | null;
    windowEnd: Date;
  }): Promise<string> {
    try {
      const run = await prisma.$transaction(async (transaction) => {
        await transaction.unasProductSyncRun.updateMany({
          where: {
            activeKey: ACTIVE_SYNC_KEY,
            status: "RUNNING",
            updatedAt: { lt: new Date(Date.now() - STALE_RUN_AFTER_MS) },
          },
          data: {
            activeKey: null,
            status: "FAILED",
            completedAt: new Date(),
            errorCode: "UNAS_PRODUCT_SYNC_STALE",
          },
        });
        return transaction.unasProductSyncRun.create({
          data: {
            ...input,
            activeKey: ACTIVE_SYNC_KEY,
            status: "RUNNING",
            startedAt: new Date(),
          },
        });
      });
      return run.id;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException("UNAS_PRODUCT_SYNC_ALREADY_RUNNING");
      throw error;
    }
  }

  async heartbeat(runId: string): Promise<void> {
    const result = await prisma.unasProductSyncRun.updateMany({
      where: { id: runId, activeKey: ACTIVE_SYNC_KEY, status: "RUNNING" },
      data: { updatedAt: new Date() },
    });
    if (!result.count) throw new Error("UNAS_PRODUCT_SYNC_RUN_NOT_ACTIVE");
  }

  async getRun(runId: string) {
    const run = await prisma.unasProductSyncRun.findUnique({
      where: { id: runId },
      select: {
        id: true,
        kind: true,
        status: true,
        windowStart: true,
        windowEnd: true,
        startedAt: true,
        completedAt: true,
        productsSeen: true,
        createdCount: true,
        updatedCount: true,
        unchangedCount: true,
        conflictCount: true,
        missingCount: true,
        skippedCount: true,
        skippedSourceChangedCount: true,
        similarRelationsWritten: true,
        similarReferencesUnresolved: true,
        accessoryRelationsWritten: true,
        accessoryReferencesUnresolved: true,
        errorCode: true,
      },
    });
    if (!run) throw new NotFoundException("UNAS_PRODUCT_SYNC_RUN_NOT_FOUND");
    return run;
  }

  listRuns(limit: number) {
    return prisma.unasProductSyncRun.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      select: {
        id: true,
        kind: true,
        status: true,
        windowStart: true,
        windowEnd: true,
        startedAt: true,
        completedAt: true,
        productsSeen: true,
        createdCount: true,
        updatedCount: true,
        unchangedCount: true,
        conflictCount: true,
        missingCount: true,
        skippedCount: true,
        skippedSourceChangedCount: true,
        similarRelationsWritten: true,
        similarReferencesUnresolved: true,
        accessoryRelationsWritten: true,
        accessoryReferencesUnresolved: true,
        errorCode: true,
      },
    });
  }

  async identitySnapshots(): Promise<UnasProductIdentitySnapshot[]> {
    const references = await prisma.externalReference.findMany({
      where: { system: "UNAS", entityType: "Product" },
      orderBy: { externalId: "asc" },
    });
    const products = await prisma.product.findMany({
      where: { id: { in: references.map((item) => item.entityId) } },
      select: {
        id: true,
        rawSourceHash: true,
        mirrorState: true,
        variants: {
          where: { isActive: true },
          select: { sku: true, unasBaseSku: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 1,
        },
      },
    });
    const byId = new Map(products.map((product) => [product.id, product]));
    return references.flatMap((reference) => {
      const product = byId.get(reference.entityId);
      const sku =
        reference.externalKey ??
        product?.variants[0]?.unasBaseSku ??
        product?.variants[0]?.sku;
      return product && sku
        ? [
            {
              productId: product.id,
              externalId: reference.externalId,
              sku,
              canonicalHash: product.rawSourceHash,
              mirrorState: product.mirrorState,
            },
          ]
        : [];
    });
  }

  async markFailed(runId: string, errorCode: string): Promise<void> {
    await prisma.unasProductSyncRun.updateMany({
      where: { id: runId, status: "RUNNING" },
      data: {
        activeKey: null,
        status: "FAILED",
        completedAt: new Date(),
        errorCode: errorCode.slice(0, 200),
      },
    });
  }

  async apply(
    runId: string,
    diffs: readonly UnasProductSyncDiff[],
    windowStart: Date | null,
    windowEnd: Date,
    categories: readonly UnasApiCategory[],
    deletedExternalIds: readonly string[],
    stocks: readonly UnasApiStock[],
  ): Promise<UnasProductSyncSummary> {
    return prisma.$transaction(
      async (transaction) => {
        const run = await transaction.unasProductSyncRun.findUniqueOrThrow({
          where: { id: runId },
        });
        if (run.status !== "RUNNING")
          throw new Error(`INVALID_SYNC_RUN_STATE:${run.status}`);
        if (diffs.some((diff) => diff.action === "CONFLICT"))
          throw new Error("UNAS_PRODUCT_IDENTITY_CONFLICT");
        const ownHosts = ownImageReferenceHosts();

        /**
         * Egy idegen termék a listában KIMARAD, nem állítja meg a köteget.
         *
         * Eddig egyetlen olyan sor, aminek a törzsadatát már mi gondozzuk,
         * eldobta az EGÉSZ szinkront: a bolt aznap nem kapott árukészletet
         * egy termék miatt. Egy termék kihagyása a termék baja; a köteg
         * eldobása mindenkié.
         *
         * A kihagyás nem néma: számoljuk és kiírjuk, azonosítóval.
         */
        const existingProductIds = diffs.flatMap((diff) =>
          diff.action === "CREATE" ? [] : [diff.productId!],
        );
        const skippedProductIds = new Set<string>();
        const skipped: SkippedProduct[] = [];
        if (existingProductIds.length > 0) {
          const managedProducts = await transaction.product.findMany({
            where: { id: { in: existingProductIds } },
            select: { id: true, origin: true, catalogAuthority: true },
          });
          const partition = partitionByUnasAuthority(
            existingProductIds,
            managedProducts,
          );
          for (const entry of partition.skipped) {
            skipped.push(entry);
            skippedProductIds.add(entry.productId);
          }
        }

        // Materialize every UNAS category locally, including ones with
        // state "deleted". UNAS's getCategory endpoint has no state filter
        // and always returns live and deleted categories together; a live
        // category's parent can itself be deleted in UNAS. If we only
        // materialized "live" categories, a live child under a deleted
        // parent could never resolve its parentId, and the whole sync
        // transaction would fail with UNAS_CATEGORY_PARENT_NOT_FOUND. The
        // Category schema has no active/inactive flag today, so a deleted
        // UNAS category is stored as an ordinary-looking local row; only
        // its ExternalReference distinguishes it as UNAS-sourced.
        const categoryIds = new Map<string, string>();
        for (const category of categories) {
          const reference = await transaction.externalReference.findUnique({
            where: {
              system_entityType_externalId: {
                system: "UNAS",
                entityType: "Category",
                externalId: category.externalId,
              },
            },
          });
          const entity = reference
            ? await transaction.category.update({
                where: { id: reference.entityId },
                data: { name: category.name, slug: categorySlug(category) },
              })
            : await transaction.category.create({
                data: { name: category.name, slug: categorySlug(category) },
              });
          categoryIds.set(category.externalId, entity.id);
          if (reference)
            await transaction.externalReference.update({
              where: { id: reference.id },
              data: { entityId: entity.id, lastSyncedAt: windowEnd },
            });
          else
            await transaction.externalReference.create({
              data: {
                system: "UNAS",
                entityType: "Category",
                entityId: entity.id,
                externalId: category.externalId,
                lastSyncedAt: windowEnd,
              },
            });
        }
        const existingCategoryReferences =
          await transaction.externalReference.findMany({
            where: { system: "UNAS", entityType: "Category" },
          });
        for (const reference of existingCategoryReferences)
          categoryIds.set(reference.externalId, reference.entityId);
        for (const category of categories) {
          const id = categoryIds.get(category.externalId)!;
          const parentId = category.parentExternalId
            ? categoryIds.get(category.parentExternalId)
            : null;
          if (category.parentExternalId && !parentId)
            throw new Error(
              `UNAS_CATEGORY_PARENT_NOT_FOUND:child=${category.externalId}:parent=${category.parentExternalId}`,
            );
          await transaction.category.update({
            where: { id },
            data: { parentId },
          });
        }

        const counts = { CREATE: 0, UPDATE: 0, UNCHANGED: 0, CONFLICT: 0 };
        /**
         * A KIHAGYÁS ÁLLANDÓ, EZ VISZONT ESEMÉNY.
         *
         * A `skipped.length` minden futásnál ugyanazokat a termékeket számolja,
         * tehát a száma futásról futásra ugyanaz - egy szám, ami sosem
         * változik, nem jelzés, hanem alapzaj.
         *
         * Ez a számláló azt méri, hogy a kihagyottak közül hánynál változott
         * meg a FORRÁS is ugyanabban a futásban: vagyis a boltban átírtak egy
         * terméket, amit mi vettünk át, és a változás nem jött át. A legtöbb
         * futáson nulla, és pontosan akkor nem az, amikor egy termék elkezd
         * elavulni nálunk.
         *
         * Az adat itt már a kezünkben van: a kihagyás a különbség-ciklus
         * elején történik, ahol a `diff.action` értéke ismert. Nem kell hozzá
         * új lekérdezés.
         */
        let skippedSourceChanged = 0;
        /**
         * AMIT A MASODIK MENET FELDOLGOZ: csak az, amit ez a futas IRT.
         *
         * A kihagyott (nem a mi gondozasunkban levo) es a VALTOZATLAN termekek
         * nincsenek benne. A valtozatlanoknal ez tudatos kompromisszum, es van
         * ara: ha egy korabban feloldatlan hivatkozas celpontja MOST jott letre,
         * a valtozatlan forras kapcsolata nem all helyre ebben a futasban.
         *
         * ITT KORABBAN AZ ALLT, HOGY "egy teljes osszevetes lezarja, mert ott
         * minden termek irodik". EZ HAMIS VOLT, ES MERVE (2026-09-15):
         *
         *   a fenti `if (diff.action === "UNCHANGED") { ...; continue; }`
         *   MODFUGGETLEN -- a `run.kind` az EGESZ fajlban egyetlen helyen
         *   szerepel, es ott a HIANYZO (exportbol kiesett) termekek
         *   torles-felismereset kapcsolja, nem azt, hogy a valtozatlanok
         *   irodjanak.
         *
         * Vagyis a FULL futas sem irja ujra a valtozatlan termekek kapcsolatait.
         * MA NINCS olyan futasi mod, ami ezt a hianyt lezarna.
         *
         * ES EZ ROSSZABB VOLT A HIANYNAL MAGANAL: aki a mondatot elolvasta, azt
         * hitte, van kiutunk, es nem keresett tovabb. A hiany nagysagrendje
         * ebbol all elo -- a stage-en 1310 forras-termekbol 56-nak van
         * kapcsolat-sora (acrobot merese).
         *
         * A FELOLDAS IRANYA (acrobot dontese, 2026-09-15): NEM a napi szinkron
         * felnagyitasa, hanem egy KULON, kezzel inditott teljes
         * kapcsolat-ujraepites. Egy EGYSZERI adossagot egyszeri futassal kell
         * torleszteni. Amig az nincs meg, ez a bekezdes HIANYT ir le, nem
         * megoldast.
         *
         * A masik irany rosszabb lenne: minden futasban minden termek osszes
         * kapcsolatat ujrairni akkor is, amikor a forras-adat beture ugyanaz.
         * A kepek es a kategoriak ugyanezt a szabalyt kovetik.
         */
        const writtenProducts: Array<{
          productId: string;
          externalId: string;
          similarProducts: CanonicalUnasProduct["similarProducts"];
          accessoryProducts: CanonicalUnasProduct["accessoryProducts"];
        }> = [];
        for (const diff of diffs) {
          // A kihagyott termék a számlálókba sem kerül bele: nem az történt
          // vele, hogy változatlan maradt, hanem hogy hozzá sem nyúltunk.
          if (diff.productId && skippedProductIds.has(diff.productId)) {
            if (diff.action !== "UNCHANGED") skippedSourceChanged += 1;
            continue;
          }
          counts[diff.action] += 1;
          const sourceUpdatedAt = diff.product.sourceUpdatedAt
            ? new Date(diff.product.sourceUpdatedAt)
            : null;
          const sourceCreatedAt = diff.product.sourceCreatedAt
            ? new Date(diff.product.sourceCreatedAt)
            : null;
          if (diff.action === "UNCHANGED") {
            await transaction.externalReference.update({
              where: {
                system_entityType_externalId: {
                  system: "UNAS",
                  entityType: "Product",
                  externalId: diff.product.externalId,
                },
              },
              data: { lastSyncedAt: windowEnd },
            });
            continue;
          }

          const product =
            diff.action === "CREATE"
              ? await transaction.product.create({
                  data: {
                    name: diff.product.name,
                    description: diff.product.descriptionShort,
                    /**
                     * A HOSSZU LEIRAS IS BEKERUL, es ez nem uj lehivas: a mezo
                     * MAR MEGERKEZIK a UNAS-tol es a pillanatkepbe is bekerul
                     * (ugyanennek a fajlnak a 61. sora) -- eddig csak a Product
                     * rekordba nem irtuk be.
                     *
                     * MIERT KELL: merve a publikalt termekeken, 105-nek CSAK
                     * hosszu leirasa van. Azok a lapok ma URESEN erkeznenek meg
                     * a boltba, pedig a mai webshopon a `tab_description_content`
                     * blokkban ott all a szovegük.
                     */
                    descriptionLong: diff.product.descriptionLong,
                    type: "PHYSICAL",
                    origin: "UNAS",
                    catalogAuthority: "UNAS",
                    mirrorSource: "UNAS",
                    mirrorState: "ACTIVE",
                    sourceCreatedAt,
                    sourceUpdatedAt,
                    lastSyncedAt: windowEnd,
                    rawSourceHash: diff.product.canonicalHash,
                    webshopSellable: webshopSellableFromUnas(diff.product),
                  },
                })
              : await transaction.product.update({
                  where: { id: diff.productId! },
                  data: {
                    name: diff.product.name,
                    description: diff.product.descriptionShort,
                    /**
                     * A HOSSZU LEIRAS IS BEKERUL, es ez nem uj lehivas: a mezo
                     * MAR MEGERKEZIK a UNAS-tol es a pillanatkepbe is bekerul
                     * (ugyanennek a fajlnak a 61. sora) -- eddig csak a Product
                     * rekordba nem irtuk be.
                     *
                     * MIERT KELL: merve a publikalt termekeken, 105-nek CSAK
                     * hosszu leirasa van. Azok a lapok ma URESEN erkeznenek meg
                     * a boltba, pedig a mai webshopon a `tab_description_content`
                     * blokkban ott all a szovegük.
                     */
                    descriptionLong: diff.product.descriptionLong,
                    mirrorSource: "UNAS",
                    mirrorState: "ACTIVE",
                    sourceCreatedAt,
                    sourceUpdatedAt,
                    lastSyncedAt: windowEnd,
                    missingSince: null,
                    rawSourceHash: diff.product.canonicalHash,
                    webshopSellable: webshopSellableFromUnas(diff.product),
                  },
                });

          await syncProductVariants(
            transaction,
            product.id,
            diff.product,
            windowEnd,
          );
          const references = [
            ...descriptionImageReferences(
              diff.product.descriptionShort,
              ownHosts,
            ).map((reference) => ({ ...reference, descriptionPart: "short" })),
            ...descriptionImageReferences(
              diff.product.descriptionLong,
              ownHosts,
            ).map((reference) => ({ ...reference, descriptionPart: "long" })),
          ];
          await transaction.productDescriptionImageReference.deleteMany({
            where: { productId: product.id },
          });
          const uniqueReferences = [
            ...new Map(
              references.map((reference) => [
                `${reference.descriptionPart}|${reference.url}`,
                reference,
              ]),
            ).values(),
          ];
          if (uniqueReferences.length)
            await transaction.productDescriptionImageReference.createMany({
              data: uniqueReferences.map((reference) => ({
                productId: product.id,
                descriptionPart: reference.descriptionPart,
                url: reference.url,
                host: reference.host,
                isOwn: reference.isOwn,
              })),
            });

          const referenceByEntity =
            await transaction.externalReference.findUnique({
              where: {
                system_entityType_entityId: {
                  system: "UNAS",
                  entityType: "Product",
                  entityId: product.id,
                },
              },
            });
          if (referenceByEntity)
            await transaction.externalReference.update({
              where: { id: referenceByEntity.id },
              data: {
                externalId: diff.product.externalId,
                externalKey: diff.product.sku,
                lastSyncedAt: windowEnd,
              },
            });
          else
            await transaction.externalReference.create({
              data: {
                system: "UNAS",
                entityType: "Product",
                entityId: product.id,
                externalId: diff.product.externalId,
                externalKey: diff.product.sku,
                lastSyncedAt: windowEnd,
              },
            });
          await transaction.channelListing.upsert({
            where: {
              productId_channel: { productId: product.id, channel: "UNAS" },
            },
            create: {
              productId: product.id,
              channel: "UNAS",
              externalStatus: diff.product.externalStatus,
              productUrl: diff.product.productUrl,
              slug: diff.product.sefUrl,
              seoTitle: diff.product.seo.title,
              seoDescription: diff.product.seo.description,
              seoKeywords: diff.product.seo.keywords,
              seoRobots: diff.product.seo.robots,
              backorderAllowed: diff.product.backorderAllowed ?? false,
              sourceCreatedAt,
              sourceUpdatedAt,
            },
            update: {
              externalStatus: diff.product.externalStatus,
              productUrl: diff.product.productUrl,
              slug: diff.product.sefUrl,
              seoTitle: diff.product.seo.title,
              seoDescription: diff.product.seo.description,
              seoKeywords: diff.product.seo.keywords,
              seoRobots: diff.product.seo.robots,
              backorderAllowed: diff.product.backorderAllowed ?? false,
              sourceCreatedAt,
              sourceUpdatedAt,
            },
          });
          /**
           * AZ AR NYOMA A FELULIRAS ELE KERUL, ES EZ A SORREND KOTOTT.
           *
           * A `upsert` alatta LECSERELI a tukor-sort: a `UnasProductSnapshot`
           * `productId`-je UNIQUE, tehat termekenkent EGY sor all, es minden
           * szinkron felulirja. Ami nem hagy nyomot, az visszamenoleg NEM
           * potolhato -- az Omnibus harminc napos ablaka pedig az elso akcio
           * pillanataban all be.
           *
           * A SOR CSAK VALTOZASKOR keletkezik. Kivéve az elsot: ha meg egy sor
           * sincs a termekhez, az `INITIAL` -- kulonben egy harminc napig
           * valtozatlan arnal nincs mihez merni, es epp az a leggyakoribb eset.
           *
           * A PENZNEM MA MINDIG `null`, es ez merve van: a UNAS kanonikus
           * termek-alakja nem hordoz penznemet (a `currency` csak a
           * RENDELESEKEN all). Az oszlop akkor telik meg, amikor a sajat arunk
           * taplalja a tortenetet -- addig a `null` azt mondja, amit tud.
           */
          const arKep = {
            currency: null,
            netPrice: diff.product.netPrice,
            grossPrice: diff.product.grossPrice,
            saleNetPrice: diff.product.saleNetPrice,
            saleGrossPrice: diff.product.saleGrossPrice,
          };
          // CSAK A TUKOR-SOROK: egy OWN (sajat ar) sor nem "utolso tukor-ar"
          const utolsoArSor = await utolsoTukorArSor(transaction, product.id);
          if (kellUjArSor(utolsoArSor, arKep)) {
            await transaction.productPriceHistory.create({
              data: {
                productId: product.id,
                ...arKep,
                source: utolsoArSor ? "UNAS_SYNC" : "INITIAL",
                observedAt: windowEnd,
              },
            });
          }

          await transaction.unasProductSnapshot.upsert({
            where: { productId: product.id },
            create: {
              productId: product.id,
              ...snapshotData(diff.product, windowEnd),
            },
            update: snapshotData(diff.product, windowEnd),
          });
          // a szállítási jelzők (a82ed229): a nem kézi jelzők a UNAS mai
          // beállítását követik, ugyanabban a tranzakcióban
          await applyUnasShippingFlags(
            transaction,
            product.id,
            diff.product.rawPayload,
          );
          if (diff.product.isPackageProduct) {
            const packageVariants = await transaction.productVariant.findMany({
              where: { productId: product.id },
              select: { id: true },
            });
            await transaction.unasStockSyncOutbox.updateMany({
              where: {
                variantId: {
                  in: packageVariants.map((variant) => variant.id),
                },
                status: {
                  in: ["PENDING", "PROCESSING", "FAILED", "DEAD_LETTER"],
                },
              },
              data: {
                status: "SUCCEEDED",
                lastError: null,
                leaseExpiresAt: null,
                resolutionNote:
                  "package_product_not_stock_managed:product_sync",
                processedAt: windowEnd,
              },
            });
          }
          const categoryExternalIds = [
            diff.product.primaryCategoryExternalId,
            ...diff.product.alternativeCategoryExternalIds,
          ].filter((item): item is string => Boolean(item));
          const resolvedCategories = categoryExternalIds.map((externalId) => {
            const categoryId = categoryIds.get(externalId);
            if (!categoryId)
              throw new Error("UNAS_CATEGORY_REFERENCE_NOT_FOUND");
            return { externalId, categoryId };
          });
          await transaction.productCategory.deleteMany({
            where: { productId: product.id, source: "UNAS" },
          });
          if (resolvedCategories.length)
            await transaction.productCategory.createMany({
              data: resolvedCategories.map((category, index) => ({
                productId: product.id,
                categoryId: category.categoryId,
                isPrimary:
                  category.externalId ===
                  diff.product.primaryCategoryExternalId,
                sortOrder: index,
                source: "UNAS",
              })),
              skipDuplicates: true,
            });
          await transaction.product.update({
            where: { id: product.id },
            data: {
              categoryId: diff.product.primaryCategoryExternalId
                ? categoryIds.get(diff.product.primaryCategoryExternalId)
                : null,
            },
          });
          const normalizedImages = diff.product.images.map((image, index) => {
            const url = absoluteHttpUrl(image.sefUrl);
            if (!url) throw new Error("UNAS_IMAGE_URL_NOT_ABSOLUTE");
            return {
              productId: product.id,
              url,
              sortOrder: image.type === "base" ? 0 : index + 1,
              altText: image.alt,
              fileName: image.filename,
              source: "UNAS",
            };
          });
          await transaction.productImage.deleteMany({
            where: { productId: product.id, source: "UNAS" },
          });
          if (normalizedImages.length)
            await transaction.productImage.createMany({
              data: normalizedImages,
              skipDuplicates: true,
            });
          await transaction.domainEvent.create({
            data: {
              id: eventId(runId, diff.action, diff.product.externalId),
              eventType:
                diff.reason === "RESTORE"
                  ? "unas-product.restored"
                  : diff.action === "CREATE"
                    ? "unas-product.created"
                    : "unas-product.updated",
              aggregateType: "Product",
              aggregateId: product.id,
              correlationId: runId,
              payload: json({
                externalId: diff.product.externalId,
                sku: diff.product.sku,
                canonicalHash: diff.product.canonicalHash,
              }),
              occurredAt: windowEnd,
            },
          });
          writtenProducts.push({
            productId: product.id,
            externalId: diff.product.externalId,
            similarProducts: diff.product.similarProducts,
            accessoryProducts: diff.product.accessoryProducts,
          });
          await writeSearchDocument(transaction, product.id);
        }

        // package compositions: after the batch, when every component's variant exists
        await syncUnasPackageComposition(transaction);

        /**
         * A HASONLO TERMEKEK KAPCSOLATAI: MASODIK MENET, ES SZANDEKOSAN AZ.
         *
         * Egy kapcsolat KET termeket kot ossze, tehat a forras irasakor a celpont
         * meg nem feltetlenul letezik: ugyanabban a kotegben keletkezhet, kesobb.
         * Ezert a kapcsolatok a termek-ciklus UTAN irodnak, amikor a tranzakcio
         * mar minden sort lat.
         *
         * A TERKEP A TELJES KATALOGUSBOL EPUL, NEM A FUTASBOL, ES EZ NEM
         * ELOVIGYAZATOSSAG. A szinkronnak van INKREMENTALIS modja: olyankor a
         * koteg csak az ablakban valtozott termekeket hozza, a hivatkozasok
         * celpontjai viszont tulnyomorest az ablakon KIVUL allnak. Egy terkep, ami
         * csak a koteg termekeit ismeri, majdnem minden hivatkozast feloldatlanul
         * hagyna -- es mivel az iras torol, mielott ujrair, a kapcsolatok
         * ELTUNNENEK. A szamlalo nőne, es az lenne az egyetlen jel.
         *
         * A lekerdezes a TRANZAKCION BELUL fut, tehat a most keletkezett
         * termekeket is latja: nem kell kulon gyujteni oket a ciklusban.
         */
        const productIdsByExternalId = new Map(
          (
            await transaction.externalReference.findMany({
              where: { system: "UNAS", entityType: "Product" },
              select: { externalId: true, entityId: true },
            })
          ).map((reference) => [reference.externalId, reference.entityId]),
        );
        let similarRelationsWritten = 0;
        let similarReferencesUnresolved = 0;
        /**
         * A FELOLDATLANOK MAGUK, NEM CSAK A SZAMUK -- ES CSAK EZ A HAROMBOL.
         *
         * A `resolveSimilarProducts` harom okot szamol kulon, es a sajat
         * fejlece mondja ki, hogy `unresolved` az EGYETLEN, ami ADATVESZTES:
         * az onhivatkozas es a duplikatum szandekos kihagyas. Egy naplosor,
         * ami mind a harmat "elveszett"-kent mutatna, epp a valodit rejtene
         * el a zajban.
         *
         * A LISTA KORLATOS (`UNRESOLVED_MINTA`), mert egy tizezres felsorolas
         * ugyanaz, mint a nulla: senki nem olvassa el. A TELJES szam a
         * szamlalobol megy ki mellette.
         */
        const similarUnresolvedMinta: string[] = [];
        let similarReferencesSelf = 0;
        let similarReferencesDuplicate = 0;
        let accessoryRelationsWritten = 0;
        let accessoryReferencesUnresolved = 0;
        const accessoryUnresolvedMinta: string[] = [];
        let accessoryReferencesSelf = 0;
        let accessoryReferencesDuplicate = 0;
        for (const written of writtenProducts) {
          const mapping = resolveSimilarProducts({
            sourceExternalId: written.externalId,
            sourceProductId: written.productId,
            similarProducts: written.similarProducts,
            productIdsByExternalId,
          });
          similarReferencesUnresolved += mapping.unresolved.length;
          for (const hianyzo of mapping.unresolved)
            if (similarUnresolvedMinta.length < UNRESOLVED_MINTA)
              similarUnresolvedMinta.push(
                `${written.externalId}->${hianyzo.externalId} (${hianyzo.sku})`,
              );
          similarReferencesSelf += mapping.selfReferences;
          similarReferencesDuplicate += mapping.duplicates;
          await transaction.productRelation.deleteMany({
            where: {
              sourceProductId: written.productId,
              relationType: "SIMILAR",
              source: "UNAS",
            },
          });
          if (mapping.targets.length === 0) continue;
          const created = await transaction.productRelation.createMany({
            data: mapping.targets.map((target, index) => ({
              sourceProductId: written.productId,
              targetProductId: target.productId,
              relationType: "SIMILAR" as const,
              sortOrder: index,
              source: "UNAS",
            })),
            skipDuplicates: true,
          });
          similarRelationsWritten += created.count;
        }

        /**
         * A KIEGESZITO KAPCSOLATOK: KULON MENET, UGYANAZZAL AZ ALAKKAL.
         *
         * A ket ciklus SZANDEKOSAN nincs osszevonva. Egy kozos menet egyetlen
         * `deleteMany` hivast igenyelne `relationType: { in: [...] }` alakban
         * -- es akkor egy hibas felderites AZ EGYIK FAJTAT is torolne a masik
         * javitasa kozben. Kulon torles, kulon iras, kulon szamlalo: a ket
         * kapcsolat-fajta nem tud egymason keresztul serulni.
         *
         * A `resolveSimilarProducts` NEVE hasonlo termeket mond, a MUNKAJA
         * viszont hivatkozas-feloldas: kulso azonositok leforditasa a mi
         * termek-azonositoinkra, onhivatkozas es duplikatum kiszurésével. A
         * modul atnevezese minden importot es minden NEVRE hivatkozo halot
         * erintene, a nyereseg pedig kozmetikai -- ezert marad a nev, es all
         * itt ez a mondat helyette.
         */
        for (const written of writtenProducts) {
          const mapping = resolveSimilarProducts({
            sourceExternalId: written.externalId,
            sourceProductId: written.productId,
            similarProducts: written.accessoryProducts,
            productIdsByExternalId,
          });
          accessoryReferencesUnresolved += mapping.unresolved.length;
          for (const hianyzo of mapping.unresolved)
            if (accessoryUnresolvedMinta.length < UNRESOLVED_MINTA)
              accessoryUnresolvedMinta.push(
                `${written.externalId}->${hianyzo.externalId} (${hianyzo.sku})`,
              );
          accessoryReferencesSelf += mapping.selfReferences;
          accessoryReferencesDuplicate += mapping.duplicates;
          await transaction.productRelation.deleteMany({
            where: {
              sourceProductId: written.productId,
              relationType: "ACCESSORY",
              source: "UNAS",
            },
          });
          if (mapping.targets.length === 0) continue;
          const created = await transaction.productRelation.createMany({
            data: mapping.targets.map((target, index) => ({
              sourceProductId: written.productId,
              targetProductId: target.productId,
              relationType: "ACCESSORY" as const,
              sortOrder: index,
              source: "UNAS",
            })),
            skipDuplicates: true,
          });
          accessoryRelationsWritten += created.count;
        }

        let missingCount = 0;
        const seenExternalIds = diffs.map((diff) => diff.product.externalId);
        const missingReferences = new Map<
          string,
          { entityId: string; externalId: string }
        >();
        if (run.kind === "FULL") {
          const absent = await transaction.externalReference.findMany({
            where: {
              system: "UNAS",
              entityType: "Product",
              ...(seenExternalIds.length
                ? { externalId: { notIn: seenExternalIds } }
                : {}),
            },
          });
          for (const reference of absent)
            missingReferences.set(reference.externalId, reference);
        }
        if (deletedExternalIds.length) {
          const deleted = await transaction.externalReference.findMany({
            where: {
              system: "UNAS",
              entityType: "Product",
              externalId: { in: [...deletedExternalIds] },
            },
          });
          for (const reference of deleted)
            missingReferences.set(reference.externalId, reference);
        }
        if (missingReferences.size) {
          const missingProductIds = [
            ...new Set(
              [...missingReferences.values()].map(
                (reference) => reference.entityId,
              ),
            ),
          ];
          const managedMissingProducts = await transaction.product.findMany({
            where: { id: { in: missingProductIds } },
            select: { id: true, origin: true, catalogAuthority: true },
          });
          /**
           * A MÁSODIK fék, ugyanazzal a hibával, egy másik ágon.
           *
           * Ha csak a termék-ágat javítottuk volna, egy vegyes köteg
           * továbbra is elhasalna ITT - és a "vegyes köteg nem áll meg"
           * teszt zöld lehetne úgy, hogy a készlet-ág közben törik.
           */
          const missingPartition = partitionByUnasAuthority(
            missingProductIds,
            managedMissingProducts,
          );
          for (const entry of missingPartition.skipped) {
            skipped.push(entry);
            skippedProductIds.add(entry.productId);
          }

          for (const reference of missingReferences.values()) {
            if (skippedProductIds.has(reference.entityId)) continue;
            const result = await transaction.product.updateMany({
              where: {
                id: reference.entityId,
                OR: [
                  { mirrorState: null },
                  { mirrorState: { not: "MISSING" } },
                ],
              },
              data: {
                mirrorState: "MISSING",
                missingSince: windowEnd,
              },
            });
            if (!result.count) continue;
            missingCount += result.count;
            await transaction.domainEvent.create({
              data: {
                id: eventId(runId, "MISSING", reference.externalId),
                eventType: "unas-product.missing",
                aggregateType: "Product",
                aggregateId: reference.entityId,
                correlationId: runId,
                payload: json({ externalId: reference.externalId }),
                occurredAt: windowEnd,
              },
            });
            await writeSearchDocument(transaction, reference.entityId);
          }
        }

        // Product LastModTime and stock movements are separate UNAS
        // streams. Always apply the dedicated getStock result, including
        // when the corresponding getProduct row was UNCHANGED or absent
        // from this incremental window.
        if (stocks.length > 0) {
          const stockReferences = await transaction.externalReference.findMany({
            where: {
              system: "UNAS",
              entityType: "Product",
              externalId: {
                in: stocks.map((stock) => stock.externalId),
              },
            },
          });
          const productIdByExternalId = new Map(
            stockReferences.map((reference) => [
              reference.externalId,
              {
                productId: reference.entityId,
                sku: reference.externalKey,
              },
            ]),
          );
          for (const stock of stocks) {
            const reference = productIdByExternalId.get(stock.externalId);
            if (!reference) continue;
            if (reference.sku && reference.sku !== stock.sku)
              throw new Error("UNAS_STOCK_IDENTITY_CONFLICT");
            const key = unasVariantKey(stock.variantValues);
            const updatedVariant = await transaction.productVariant.updateMany({
              where: {
                productId: reference.productId,
                isActive: true,
                unasVariantKey: key || null,
              },
              data: {
                unasReportedStock: stock.reportedStock,
                unasReportedStockSyncedAt: windowEnd,
              },
            });
            if (updatedVariant.count !== 1)
              throw new Error(
                `UNAS_STOCK_VARIANT_NOT_RESOLVED:${stock.sku}:${key || "base"}`,
              );
            if (!key)
              await transaction.unasProductSnapshot.updateMany({
                where: { productId: reference.productId },
                data: {
                  reportedStock: stock.reportedStock,
                  reportedStockSyncedAt: windowEnd,
                },
              });
          }
        }

        await transaction.integrationCursor.upsert({
          where: { provider_stream: { provider: "UNAS", stream: "PRODUCTS" } },
          create: {
            provider: "UNAS",
            stream: "PRODUCTS",
            lastSuccessfulWindowEnd: windowEnd,
          },
          update: { lastSuccessfulWindowEnd: windowEnd },
        });
        await transaction.integrationCursor.upsert({
          where: { provider_stream: { provider: "UNAS", stream: "STOCKS" } },
          create: {
            provider: "UNAS",
            stream: "STOCKS",
            lastSuccessfulWindowEnd: windowEnd,
          },
          update: { lastSuccessfulWindowEnd: windowEnd },
        });
        await transaction.unasProductSyncRun.update({
          where: { id: runId },
          data: {
            activeKey: null,
            status: "APPLIED",
            completedAt: new Date(),
            productsSeen: diffs.length,
            createdCount: counts.CREATE,
            updatedCount: counts.UPDATE,
            unchangedCount: counts.UNCHANGED,
            conflictCount: counts.CONFLICT,
            missingCount,
            skippedCount: skipped.length,
            skippedSourceChangedCount: skippedSourceChanged,
            /**
             * A KAPCSOLAT-SZAMOK IS A SORBA MENNEK, es ezert: a naplo a
             * kontener indulasakor kezdodik, tehat egy ujratelepites utan a
             * tegnapi futas vesztesege mar sehol nincs meg.
             *
             * NEGY SZAM A NYOLCBOL: a valasz tipusonkent negyet ad, de az
             * onhivatkozas es a duplikatum SZANDEKOS kihagyas -- azok a
             * naplosorban maradnak. Itt az ADATVESZTES all, es MELLE a nevezo.
             */
            similarRelationsWritten,
            similarReferencesUnresolved,
            accessoryRelationsWritten,
            accessoryReferencesUnresolved,
          },
        });

        // A kihagyás nem néma: a számon kívül a termékek azonosítója is
        // kimegy, mert egy szám önmagában nem mondja meg, MELYIK maradt ki.
        if (skipped.length > 0)
          console.warn(
            `[UnasProductSync] ${skipped.length} termék kimaradt, ebből ` +
              `${skippedSourceChanged} olyan, aminél a forrás is változott ` +
              `(run ${runId}). ${describeSkipped(skipped)}`,
          );
        /**
         * AZ ELVESZETT HIVATKOZAS NEM NEMA -- UGYANAZ AZ ALAK, MINT A
         * KIHAGYOTT TERMEKEKNEL, ES UGYANAZZAL AZ INDOKKAL.
         *
         * A szamok EDDIG IS eljutottak a hivohoz (a valaszban es a kozos
         * tipusban, integracios teszttel). A RES A FUTAS UTAN VOLT: az
         * `UnasProductSyncRun` sor EGYETLEN relacio-szamlalot sem tarol, es az
         * UTEMEZO -- ami tizenot percenkent fut -- eldobja az eredmenyt. Vagyis
         * a napi futasok vesztesegei sehol nem maradtak meg.
         *
         * CSAK A FELOLDATLANT NAPLOZZUK. Az onhivatkozas es a duplikatum a
         * `resolveSimilarProducts` sajat fejlece szerint SZANDEKOS kihagyas,
         * nem adatvesztes -- egy sor, ami mind a harmat egyben mutatna, a
         * valodit rejtene el.
         *
         * ES A SZAM MELLE AZONOSITO IS MEGY, mert egy szam nem mondja meg,
         * MELYIK veszett el. A lista korlatos; a teljes szam a mondat elejen
         * all.
         *
         * AMIT EZ NEM OLD MEG: a tartos nyilvantartast. Egy naplosor
         * visszakeresheto, amig a naplo el -- egy masnapi kerdesre ("mennyi
         * veszett el a heten?") a futas SORABA irt mezo valaszolna. Az sema-
         * valtozas es migracio, tehat kulon dontes.
         */
        if (similarReferencesUnresolved > 0)
          console.warn(
            `[UnasProductSync] ${similarReferencesUnresolved} hasonló-hivatkozás ` +
              `feloldatlan (run ${runId}). Minta: ` +
              `${similarUnresolvedMinta.join(", ")}`,
          );
        if (accessoryReferencesUnresolved > 0)
          console.warn(
            `[UnasProductSync] ${accessoryReferencesUnresolved} kiegészítő-hivatkozás ` +
              `feloldatlan (run ${runId}). Minta: ` +
              `${accessoryUnresolvedMinta.join(", ")}`,
          );

        return {
          runId,
          status: "APPLIED",
          productsSeen: diffs.length,
          counts,
          missingCount,
          skippedCount: skipped.length,
          skippedSourceChangedCount: skippedSourceChanged,
          similarRelationsWritten,
          similarReferencesUnresolved,
          similarReferencesSelf,
          similarReferencesDuplicate,
          accessoryRelationsWritten,
          accessoryReferencesUnresolved,
          accessoryReferencesSelf,
          accessoryReferencesDuplicate,
          windowStart: windowStart?.toISOString() ?? null,
          windowEnd: windowEnd.toISOString(),
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10_000,
        timeout: 120_000,
      },
    );
  }
}
