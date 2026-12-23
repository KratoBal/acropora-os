import type { Prisma } from "@acropora/database";
import type { ProductListItem } from "@acropora/types";

import { resolvePriceSource } from "../integrations/medusa/medusa-price-source.js";
import type { OwnSaleRow } from "./own-sale.js";

/** Where a shown price came from; the meaning of each value is on `ProductListItem.priceSource`. */
export type ShownPriceSource = ProductListItem["priceSource"];

/** The price columns of the variant that speaks for the product: the first ACTIVE one. */
export interface ShownPriceVariant extends OwnSaleRow {
  sellingGrossPrice: Prisma.Decimal | null;
  sellingPriceCurrency: string | null;
}

export interface ShownPrice {
  grossPrice: string | null;
  saleGrossPrice: string | null;
  source: ShownPriceSource;
}

/**
 * THE ONE PRICE A COLLEAGUE SEES FOR A PRODUCT (the product list, the product page's summary, the homepage picks).
 *
 * The rule is not new: for an ACROPORA-mastered product `resolvePriceSource` decides, the same function that sends the
 * price to the shop, so the screen and the shop cannot name two different numbers. Until the catalogue takeover (T7a)
 * these screens read the UNAS mirror for every product; after it the mirror row is FROZEN, and an edited own price
 * would never have shown.
 *
 * - ACROPORA, own price set: the own price, and the own sale while it runs. The frozen mirror's sale never shows here.
 * - ACROPORA, no own price: the frozen mirror, NAMED as such ("unas_frozen"). It is the shop's last number, not ours.
 * - UNAS-mastered, or no authority set: the mirror, exactly as before.
 * - No mirror row at all: the variant's own price.
 */
export function shownPrice(input: {
  catalogAuthority: string | null;
  mirror: {
    grossPrice: Prisma.Decimal | null;
    saleGrossPrice: Prisma.Decimal | null;
  } | null;
  variant: ShownPriceVariant | null | undefined;
  now: Date;
}): ShownPrice {
  const { mirror, variant, now } = input;
  const ownPrice = variant?.sellingGrossPrice ?? null;

  if (input.catalogAuthority === "ACROPORA" && variant && ownPrice !== null) {
    const decision = resolvePriceSource({
      authority: "ACROPORA",
      mirror: null,
      own: {
        sellingGrossPrice: ownPrice,
        sellingPriceCurrency: variant.sellingPriceCurrency,
      },
      ownSale: variant,
      variantSurcharge: null,
      now,
    });
    if (decision.ok)
      return {
        // with a sale the regular price stays the list price; a "sale" that is not lower is not one, and the price is what the shop charges
        grossPrice:
          (
            decision.sale?.regular ?? decision.price
          ).sellingGrossPrice?.toString() ?? null,
        saleGrossPrice: decision.sale?.amount.toString() ?? null,
        source: "own",
      };
  }

  if (mirror)
    return {
      grossPrice: mirror.grossPrice?.toString() ?? null,
      saleGrossPrice: mirror.saleGrossPrice?.toString() ?? null,
      source: input.catalogAuthority === "ACROPORA" ? "unas_frozen" : "unas",
    };

  return {
    grossPrice: ownPrice?.toString() ?? null,
    saleGrossPrice: null,
    source: ownPrice === null ? "none" : "own",
  };
}
