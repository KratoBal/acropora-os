import { prisma, type Prisma } from "@acropora/database";
import { Logger } from "@nestjs/common";

import { everyWordIn, searchWords } from "../common/search-words.js";

/** A search shows this many; the catalog is asked for more, because not everything in it is in the shop. */
export const SHOP_VARIANT_LIMIT = 20;
const CATALOG_LIMIT = 60;
/** SKUs in one question: a longer list in a query string is where parsers begin to differ. */
const SKUS_AT_ONCE = 20;

const logger = new Logger("WebshopVariantSearch");

/** A case-insensitive question is an ILIKE, where `%`, `_` and a backslash are signs of a pattern: here the text is meant as typed. */
const asTyped = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/**
 * The SKUs of the OS catalog a search means: first the one typed or scanned whole (the SKU or a barcode), then those that hold every
 * typed word in the name or the SKU, by name. What can never be in the shop is left out: with a common word it would use up the list.
 * Never more than `CATALOG_LIMIT`: every twenty of them is a question to the shop.
 */
export async function catalogSkus(query: string): Promise<string[]> {
  const words = searchWords(query);
  if (!words.length) return [];
  const inShop = {
    isActive: true,
    product: { isActive: true, archivedAt: null, webshopExcluded: false },
  } satisfies Prisma.ProductVariantWhereInput;
  const whole = query.trim();
  const exact = await prisma.productVariant.findMany({
    where: {
      ...inShop,
      OR: [
        { sku: { equals: asTyped(whole), mode: "insensitive" } },
        { barcodes: { some: { code: whole } } },
      ],
    },
    select: { sku: true },
    orderBy: { sku: "asc" },
    take: CATALOG_LIMIT,
  });
  const rows = await prisma.productVariant.findMany({
    where: {
      ...inShop,
      AND: everyWordIn<Prisma.ProductVariantWhereInput>(
        words.map(asTyped),
        (word) => [
          { sku: { contains: word, mode: "insensitive" } },
          { name: { contains: word, mode: "insensitive" } },
          { product: { name: { contains: word, mode: "insensitive" } } },
        ],
      ),
    },
    select: { sku: true },
    orderBy: [{ product: { name: "asc" } }, { sku: "asc" }],
    take: CATALOG_LIMIT,
  });
  return [...new Set([...exact, ...rows].map((row) => row.sku))].slice(
    0,
    CATALOG_LIMIT,
  );
}

/**
 * WHAT A COLLEAGUE FINDS WHEN ADDING A PRODUCT TO A WEBSHOP ORDER (measured on the test shop, 2027-01-02): Medusa's own `q` reads the
 * descriptions too and ranks nothing, so "krill" gave twenty fish that eat krill and no krill. The catalog says WHICH products are meant,
 * by name and SKU as the till does; the shop says which of them it has, and under what id. Only when none of them is there is the
 * shop's own text search asked, and the same when the catalog cannot be read.
 */
export async function findShopVariants<Row extends { sku: string | null }>(
  query: string,
  ask: {
    catalog(query: string): Promise<string[]>;
    bySku(skus: string[]): Promise<Row[]>;
    byText(query: string): Promise<Row[]>;
    offered(row: Row): boolean;
  },
): Promise<Row[]> {
  // without a letter or a digit nothing is meant, and the shop's search would read a "%" as a pattern for everything
  if (!/[\p{L}\p{N}]/u.test(query)) return [];
  const skus = await ask.catalog(query).catch((error: unknown) => {
    // the shop's own search still answers, but worse: without this line nobody knows why
    logger.warn(
      `the catalog could not be searched: ${error instanceof Error ? error.name : typeof error}`,
    );
    return [];
  });
  if (skus.length) {
    const place = new Map(skus.map((sku, index) => [sku, index]));
    const parts: string[][] = [];
    for (let at = 0; at < skus.length; at += SKUS_AT_ONCE)
      parts.push(skus.slice(at, at + SKUS_AT_ONCE));
    const named = (await Promise.all(parts.map((part) => ask.bySku(part))))
      .flat()
      .filter((row) => row.sku !== null && place.has(row.sku))
      .filter(ask.offered)
      .sort((a, b) => place.get(a.sku!)! - place.get(b.sku!)!);
    if (named.length) return named.slice(0, SHOP_VARIANT_LIMIT);
  }
  return (await ask.byText(query)).filter(ask.offered);
}
