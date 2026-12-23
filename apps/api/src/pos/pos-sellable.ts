import type { Prisma } from "@acropora/database";

import { resolvePriceSource } from "../integrations/medusa/medusa-price-source.js";
import { SUPPORTED_CURRENCY } from "../integrations/medusa/medusa-pricing.policy.js";

/**
 * WHAT THE TILL FINDS AND SELLS, IN ONE PLACE (card ddadadf0; acrobot 79228 and 79232, 2026-12-23).
 *
 * A UNAS-mastered product is exactly what it was. An Acropora-mastered one (taken over, or entered in the OS, stock-tracked or not) is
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

/**
 * An Acropora-mastered variant's price at the till (its own, the running own sale included, by the rule the shop's projection and the
 * quote use), and what keeps it from being sold, or `null`. A price without a stored currency is the shop's forint.
 */
export function tillOwnPrice(
  variant: TillOwnPriceFacts,
  vatRate: Prisma.Decimal | null,
  now: Date,
): { grossPrice: Prisma.Decimal | null; unsellableReason: string | null } {
  const decision = resolvePriceSource({
    authority: "ACROPORA",
    mirror: null,
    own: variant,
    ownSale: variant,
    variantSurcharge: null,
    now,
  });
  const own = decision.ok ? decision.price : null;
  const forint =
    (own?.sellingPriceCurrency ?? SUPPORTED_CURRENCY) === SUPPORTED_CURRENCY;
  const grossPrice = forint ? (own?.sellingGrossPrice ?? null) : null;
  const missing = [
    ...(grossPrice
      ? []
      : [forint ? "nincs eladási ára" : "az eladási ára nem forintban van"]),
    ...(vatRate ? [] : ["nincs ÁFA-kulcsa"]),
  ];
  return {
    grossPrice,
    unsellableReason: missing.length ? missing.join(" és ") : null,
  };
}
