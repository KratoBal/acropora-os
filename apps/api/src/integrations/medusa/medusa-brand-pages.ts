import type { BrandShopPage } from "@acropora/types";
import type { Prisma } from "@acropora/database";

import {
  MedusaAdminHttpError,
  type MedusaAdminClient,
} from "./medusa-admin.client.js";
import {
  brandRecord,
  brandRecordDiffers,
  OS_BRAND_FOR_SHOP_SELECT,
  type OsBrandForShop,
} from "./medusa-brand-module.policy.js";

/**
 * THE BRAND PAGES, CARRIED TO THE SHOP ON THEIR OWN (card 5f75af52). Until now a brand's record left only with one of its products: a
 * saved text waited for the next round, and to get it out every product of the brand was sent again, ahead of the ordinary price changes.
 * Here the record goes alone: right after the save, and again in every round, which makes up for a save the shop did not answer.
 *
 * WHAT IS WAITING is read, not remembered: a brand whose `updatedAt` is not the one that was last carried out. The carried one is kept on
 * a row of its own in the general link table, like the stock's (`medusa-inventory-sync.ts`). It is compared for equality, not for order: a
 * save still being stored while a run reads carries an earlier time than that run, and an order test would lose it.
 *
 * ONLY A BRAND THAT CAN HAVE A PAGE: shown (active, not archived), with a product that may go to the shop. The shop shows no page
 * of a brand without products, and the first product carries the record along (`carryBrandPage`).
 *
 * AND A PAGE THAT IS OUT IS COMPARED AGAIN AFTER A DAY: the mark says what we sent, not what the shop holds today.
 */
export const BRAND_PAGE_REFERENCE = {
  system: "MEDUSA",
  entityType: "BrandPage",
} as const;

/** A product that can stand behind a brand page. */
export const PRODUCT_FOR_BRAND_PAGE = {
  isActive: true,
  webshopExcluded: false,
} as const;

type BrandRow = OsBrandForShop & { updatedAt: Date };
export type BrandPageReference = {
  entityId: string;
  lastSyncedAt: Date | null;
  metadata: Prisma.JsonValue | null;
};

export interface BrandPagesDatabase {
  brand: { findMany(args: unknown): Promise<BrandRow[]> };
  externalReference: {
    findMany(args: unknown): Promise<BrandPageReference[]>;
    upsert(args: unknown): Promise<unknown>;
  };
}

export type BrandPagesClient = Pick<
  MedusaAdminClient,
  "fetchBrand" | "setBrand"
>;

export interface BrandPagesReport {
  /** Taken by the run: saved and not out yet, or due for the daily look. */
  waiting: number;
  written: number;
  /** The shop already held the same. */
  unchanged: number;
  failed: number;
  /** The first failure, for the log; without the shop's answer body. */
  reason: string | null;
}

const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

const field = (
  reference: Pick<BrandPageReference, "metadata"> | null | undefined,
  key: "carriedVersion" | "failedVersion" | "failedAt",
): string | null => {
  const stored = reference?.metadata;
  return stored && typeof stored === "object" && !Array.isArray(stored)
    ? text(stored[key])
    : null;
};

const version = (brand: { updatedAt: Date }): string =>
  brand.updatedAt.toISOString();

export const brandPageWaits = (
  brand: { updatedAt: Date },
  reference: Pick<BrandPageReference, "metadata"> | null | undefined,
): boolean => field(reference, "carriedVersion") !== version(brand);

/** What the editor says of the brand's page in the shop. */
export function brandShopPage(
  enabled: boolean,
  brand: { isActive: boolean; archivedAt: Date | null; updatedAt: Date },
  hasProduct: boolean,
  reference: Pick<BrandPageReference, "metadata" | "lastSyncedAt"> | null,
): BrandShopPage {
  if (!enabled) return { state: "off" };
  if (!brand.isActive || brand.archivedAt) return { state: "archived" };
  if (!hasProduct) return { state: "no-product" };
  if (brandPageWaits(brand, reference)) {
    // a failure of an EARLIER version says nothing of this one
    const failedAt =
      field(reference, "failedVersion") === version(brand)
        ? field(reference, "failedAt")
        : null;
    return failedAt ? { state: "failed", failedAt } : { state: "waiting" };
  }
  return {
    state: "carried",
    ...(reference?.lastSyncedAt
      ? { carriedAt: reference.lastSyncedAt.toISOString() }
      : {}),
  };
}

const reasonOf = (error: unknown): string =>
  error instanceof MedusaAdminHttpError
    ? `HTTP ${error.status}`
    : error instanceof Error
      ? error.message
      : String(error);

/** The shop refused THIS record; anything else (no answer, 429, a 5xx, a bad key) would meet the next brand too. */
const refusedThisOne = (error: unknown): boolean =>
  error instanceof MedusaAdminHttpError &&
  [400, 409, 422].includes(error.status);

/**
 * A PAGE THAT IS OUT IS COMPARED AGAIN AFTER A DAY, A FEW IN A RUN. One read each, and a write only if the shop holds something else. They were all marked in the
 * same first round, so without the limit they would all come back in the same one; three an hour goes round 72 brands a day (28 in the shop at the end of 2026).
 */
const LOOK_AGAIN_AFTER_MS = 24 * 60 * 60_000;
const LOOK_AGAIN_AT_ONCE = 3;

const markBrandPage = (
  database: BrandPagesDatabase,
  brandId: string,
  data: Record<string, unknown>,
) =>
  database.externalReference.upsert({
    where: {
      system_entityType_entityId: {
        ...BRAND_PAGE_REFERENCE,
        entityId: brandId,
      },
    },
    // the shop addresses the record by OUR id (`/admin/brands/:os_brand_id`), so that is the external one too
    create: {
      ...BRAND_PAGE_REFERENCE,
      entityId: brandId,
      externalId: brandId,
      ...data,
    },
    update: data,
  });

/** The record of a brand just read: compared, written if it differs, and marked with the version it was read at. */
async function carryOne(
  database: BrandPagesDatabase,
  client: BrandPagesClient,
  brand: BrandRow,
  now: () => Date,
): Promise<"applied" | "unchanged"> {
  const wanted = brandRecord(brand);
  const differs = brandRecordDiffers(await client.fetchBrand(brand.id), wanted);
  if (differs) await client.setBrand(brand.id, wanted);
  await markBrandPage(database, brand.id, {
    lastSyncedAt: now(),
    metadata: { carriedVersion: version(brand) },
  });
  return differs ? "applied" : "unchanged";
}

async function run(
  database: BrandPagesDatabase,
  connect: () => Promise<BrandPagesClient>,
  now: () => Date,
): Promise<BrandPagesReport> {
  const [brands, references] = await Promise.all([
    database.brand.findMany({
      where: {
        isActive: true,
        archivedAt: null,
        products: { some: PRODUCT_FOR_BRAND_PAGE },
      },
      select: { ...OS_BRAND_FOR_SHOP_SELECT, updatedAt: true },
      // the last saved first: after a long outage the one somebody is looking at does not wait for the others
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    }),
    database.externalReference.findMany({
      where: BRAND_PAGE_REFERENCE,
      select: { entityId: true, lastSyncedAt: true, metadata: true },
    }),
  ]);
  const byBrand = new Map(references.map((row) => [row.entityId, row]));
  const lookAgain = now().getTime() - LOOK_AGAIN_AFTER_MS;
  const lookedAt = (brand: BrandRow) =>
    byBrand.get(brand.id)?.lastSyncedAt?.getTime() ?? 0;
  const [saved, out] = [true, false].map((waits) =>
    brands.filter(
      (brand) => brandPageWaits(brand, byBrand.get(brand.id)) === waits,
    ),
  ) as [BrandRow[], BrandRow[]];
  const waiting = [
    ...saved,
    ...out
      .filter((brand) => lookedAt(brand) < lookAgain)
      .sort((a, b) => lookedAt(a) - lookedAt(b))
      .slice(0, LOOK_AGAIN_AT_ONCE),
  ];
  const report: BrandPagesReport = {
    waiting: waiting.length,
    written: 0,
    unchanged: 0,
    failed: 0,
    reason: null,
  };
  const markFailed = async (brand: BrandRow) => {
    report.failed += 1;
    await markBrandPage(database, brand.id, {
      metadata: {
        carriedVersion: field(byBrand.get(brand.id), "carriedVersion"),
        failedVersion: version(brand),
        failedAt: now().toISOString(),
      },
    });
  };

  let client: BrandPagesClient | null = null;
  for (const [index, brand] of waiting.entries()) {
    try {
      client ??= await connect();
      const step = await carryOne(database, client, brand, now);
      report[step === "applied" ? "written" : "unchanged"] += 1;
    } catch (error) {
      report.reason ??= reasonOf(error);
      if (refusedThisOne(error)) {
        await markFailed(brand);
        continue;
      }
      // the shop does not answer: the rest is not tried one by one, only marked, and the next round takes them up
      for (const left of waiting.slice(index)) await markFailed(left);
      break;
    }
  }
  return report;
}

/*
  ONE WRITER AT A TIME IN THE PROCESS, WHOEVER ASKS: a save, the round's step, or a product on its way out. Each reads the brand when its turn comes, so the one
  that goes last writes the newest text, and what it writes and the version it marks come from the same reading (barracuda, #3826: a product read before a
  save used to put the old text back after it, under the mark of the new one).

  ANOTHER PROCESS (a command run by hand, the old container while a new one starts) is not in this line. Whatever it leaves behind is found by the daily look.
*/
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const mine = last.then(task);
  last = mine.catch(() => undefined);
  return mine;
}

/** Every waiting brand, and a few of the ones nobody has compared for a day. */
export const carryBrandPages = (
  database: BrandPagesDatabase,
  connect: () => Promise<BrandPagesClient>,
  now: () => Date = () => new Date(),
): Promise<BrandPagesReport> => inTurn(() => run(database, connect, now));

/** One brand, for a product on its way out (`MedusaBrandModuleService`): as it stands NOW, not as the product was read with it. */
export const carryBrandPage = (
  database: Pick<BrandPagesDatabase, "brand"> & {
    externalReference: Pick<BrandPagesDatabase["externalReference"], "upsert">;
  },
  client: BrandPagesClient,
  brandId: string,
  now: () => Date = () => new Date(),
): Promise<"applied" | "unchanged"> =>
  inTurn(async () => {
    const [brand] = await database.brand.findMany({
      where: { id: brandId, isActive: true, archivedAt: null },
      select: { ...OS_BRAND_FOR_SHOP_SELECT, updatedAt: true },
    });
    // archived since the product was read: its event sends the product again
    return brand
      ? carryOne(database as BrandPagesDatabase, client, brand, now)
      : "unchanged";
  });

export const describeBrandPages = (report: BrandPagesReport): string =>
  `Márkaoldalak a webshopba: ${report.waiting} várt, ${report.written} kiment, ${report.unchanged} már így állt, ` +
  `${report.failed} nem sikerült${report.reason ? ` (${report.reason})` : ""}`;
