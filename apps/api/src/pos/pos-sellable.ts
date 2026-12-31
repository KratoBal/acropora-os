import type { Prisma } from "@acropora/database";

import {
  resolvePriceSource,
  type MirrorPriceRow,
  type PriceSourceDecision,
} from "../integrations/medusa/medusa-price-source.js";
import { SUPPORTED_CURRENCY } from "../integrations/medusa/medusa-pricing.policy.js";

/**
 * WHAT THE TILL FINDS AND SELLS, IN ONE PLACE (card ddadadf0; acrobot 79228 and 79232, 2026-12-23).
 *
 * A UNAS-mastered product is found and sold as ever, at the old shop's price: its running sale and the variant's surcharge included
 * (Balázs, 2026-12-31: the sale price holds in the shop too, and the till says so). An Acropora-mastered one (taken over, or entered in the OS, stock-tracked or not) is
 * found and, when it has its OWN gross price and a VAT rate, sold: after the catalogue takeover (T7a) every product is Acropora-mastered,
 * and after the stock count every shop sale goes through this till. One without a price or a VAT rate is still SHOWN, with what it
 * lacks, and the sale refuses it with the same words, so a client cannot sell it at a price of its own.
 *
 * Whether a number goes to the old shop is not decided here: that stays with the product's master (`syncToUnas`).
 */

/** The search: active variants (the caller's filter) of active products with a known master. */
export const TILL_SEARCH_PRODUCTS = [
  { product: { isActive: true, catalogAuthority: "UNAS" } },
  { product: { isActive: true, catalogAuthority: "ACROPORA" } },
] satisfies Prisma.ProductVariantWhereInput[];

/** The sale's lookup by id. The UNAS branch asks what it asked before; an Acropora one must be what the search can show. */
export const TILL_SALE_PRODUCTS = [
  { product: { catalogAuthority: "UNAS" } },
  { isActive: true, product: { isActive: true, catalogAuthority: "ACROPORA" } },
] satisfies Prisma.ProductVariantWhereInput[];

export interface TillOwnPriceFacts {
  sellingGrossPrice: Prisma.Decimal | null;
  sellingPriceCurrency: string | null;
  sellingSaleGrossPrice: Prisma.Decimal | null;
  sellingSaleStartsAt: Date | null;
  sellingSaleEndsAt: Date | null;
}

/** The select of those facts. */
export const TILL_OWN_PRICE_SELECT = {
  sellingGrossPrice: true,
  sellingPriceCurrency: true,
  sellingSaleGrossPrice: true,
  sellingSaleStartsAt: true,
  sellingSaleEndsAt: true,
} as const satisfies Prisma.ProductVariantSelect;

/** What the till charges for one piece, and the regular price it crosses out while a sale runs (`null`: no sale, or not a lower one). */
export interface TillPrice {
  grossPrice: Prisma.Decimal | null;
  regularGrossPrice: Prisma.Decimal | null;
}

/** A price without a stored currency is the shop's forint; one in another currency is no price at the till. */
function tillPriceOf(
  decision: PriceSourceDecision,
): TillPrice & { forint: boolean } {
  const price = decision.ok ? decision.price : null;
  const forint =
    (price?.sellingPriceCurrency ?? SUPPORTED_CURRENCY) === SUPPORTED_CURRENCY;
  const grossPrice = forint ? (price?.sellingGrossPrice ?? null) : null;
  return {
    forint,
    grossPrice,
    regularGrossPrice:
      grossPrice && decision.ok
        ? (decision.sale?.regular.sellingGrossPrice ?? null)
        : null,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The old shop's sale runs through its LAST DAY, and the mirror keeps that day as a bare date, its midnight. Read as an instant the sale
 * was over before the shop opened that day.
 */
export function throughLastDay<Row extends { saleEndsAt: Date | null }>(
  mirror: Row,
): Row {
  return mirror.saleEndsAt
    ? { ...mirror, saleEndsAt: new Date(mirror.saleEndsAt.getTime() + DAY_MS) }
    : mirror;
}

/**
 * A UNAS-mastered variant's price at the till: the old shop's, by the rule the quote uses. A sale price of zero is no sale: the till would
 * sell the goods for nothing.
 */
export function tillMirrorPrice(
  mirror: MirrorPriceRow | null,
  variantSurcharge: Prisma.Decimal | null,
  now: Date,
): TillPrice {
  const { grossPrice, regularGrossPrice } = tillPriceOf(
    resolvePriceSource({
      authority: "UNAS",
      mirror: mirror?.saleGrossPrice?.greaterThan(0)
        ? throughLastDay(mirror)
        : mirror && { ...mirror, saleGrossPrice: null },
      own: { sellingGrossPrice: null, sellingPriceCurrency: null },
      ownSale: null,
      variantSurcharge,
      now,
    }),
  );
  return { grossPrice, regularGrossPrice };
}

/**
 * An Acropora-mastered variant's price at the till (its own, the running own sale included, by the rule the shop's projection and the
 * quote use), and what keeps it from being sold, or `null`.
 */
export function tillOwnPrice(
  variant: TillOwnPriceFacts,
  vatRate: Prisma.Decimal | null,
  now: Date,
): TillPrice & { unsellableReason: string | null } {
  const { forint, grossPrice, regularGrossPrice } = tillPriceOf(
    resolvePriceSource({
      authority: "ACROPORA",
      mirror: null,
      own: variant,
      ownSale: variant,
      variantSurcharge: null,
      now,
    }),
  );
  const missing = [
    ...(grossPrice
      ? []
      : [forint ? "nincs eladási ára" : "az eladási ára nem forintban van"]),
    ...(vatRate ? [] : ["nincs ÁFA-kulcsa"]),
  ];
  return {
    grossPrice,
    regularGrossPrice,
    unsellableReason: missing.length ? missing.join(" és ") : null,
  };
}
