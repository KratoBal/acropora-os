import type { Prisma } from "@acropora/database";

/**
 * THE STOCK-LESS LOCAL PRODUCT THE TILL MAY SELL, IN ONE PLACE (card 94f8e5d0; Balázs 2026-12-12 12:27 UTC; the 4th point of #3452,
 * acrobot 70991). A product entered in the OS (`catalogAuthority` ACROPORA) without stock tracking (`stockTracked` false) is sold at the
 * till only with its OWN gross price and VAT rate. The search showed only such variants, but the sale's lookup did not ask, so a
 * variant without a price could be sold at whatever price the client sent. Both now use this one condition: a variant without a price
 * or a VAT rate is neither found nor sold.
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
