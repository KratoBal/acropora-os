import type { Prisma } from "@acropora/database";

/**
 * THE STOCK-LESS LOCAL PRODUCT THE TILL MAY SELL, IN ONE PLACE (card 94f8e5d0; Balázs 2026-12-12 12:27 UTC; the 4th point of #3452,
 * acrobot 70991). A product entered in the OS (`catalogAuthority` ACROPORA) without stock tracking (`stockTracked` false) is sold at the
 * till only when it HAS its own gross price and VAT rate. The search showed only such variants, but the sale's lookup did not ask, so
 * a variant without any price of its own could be sold too. Both now use this one condition: a variant without a price or a VAT rate
 * is neither found nor sold. What it does NOT do (barracuda, #3454): bind the sold price to the stored one; the cart price stays
 * editable at the till, as for a UNAS product.
 */
export const SELLABLE_UNTRACKED_LOCAL_VARIANT = {
  isActive: true,
  product: {
    isActive: true,
    catalogAuthority: "ACROPORA",
    stockTracked: false,
  },
  sellingGrossPrice: { not: null },
  vatRate: { not: null },
} as const satisfies Prisma.ProductVariantWhereInput;
