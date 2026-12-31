import { Prisma } from "@acropora/database";

import {
  availableToSell,
  type StockRowForSale,
} from "../../inventory/available-to-sell.js";
import type { OwnSaleRow } from "../../products/own-sale.js";
import { listPriceFromDecision } from "../../quotes/quote-costing.js";
import { resolvePriceSource } from "../medusa/medusa-price-source.js";
import type { AiProductSearchHit } from "./ai-product-search.types.js";

/** An active variant of a product WE own, as much of it as its price and stock need. */
export interface OwnOfferVariant extends OwnSaleRow {
  sellingGrossPrice: Prisma.Decimal | null;
  sellingPriceCurrency: string | null;
  vatRate: Prisma.Decimal | null;
  /** The main warehouse's own row only (no location, no lot): the one the till and the shop read. */
  stockItems: StockRowForSale[];
  /** At least one row once a corrected stocktake counted the variant (`CORRECTED_COUNT_LINE`). */
  inventoryCountLines: readonly unknown[];
}

/**
 * OUR OWN PRICE FOR AN ACROPORA-MASTERED PRODUCT (T7a, card ec5ba51e). The rule is the shop's (`resolvePriceSource`),
 * the running own sale included, so the assistant says what the shop charges.
 *
 * NULL MEANS "WE DO NOT SAY A PRICE", and three cases end there: an active variant has no own price (the frozen UNAS
 * number is never said to a customer instead), the active variants cost different amounts (the hit has one price, and
 * it would be false for one of them), or there is no active variant. The net is null when the VAT rate is missing or
 * differs between the variants; the gross still stands.
 */
export function ownPrice(
  variants: readonly OwnOfferVariant[],
  now: Date,
): AiProductSearchHit["price"] {
  const priced = variants.map((variant) => {
    const decision = resolvePriceSource({
      authority: "ACROPORA",
      mirror: null,
      own: variant,
      ownSale: variant,
      variantSurcharge: null,
      now,
    });
    return {
      gross: decision.ok ? decision.price.sellingGrossPrice : null,
      currency: decision.ok ? decision.price.sellingPriceCurrency : null,
      vatRate: variant.vatRate,
      net: listPriceFromDecision(decision, variant.vatRate).unitNet,
    };
  });
  const first = priced[0];
  if (!first?.gross?.greaterThan(0)) return null;
  const { gross, currency, vatRate, net } = first;
  if (
    !priced.every(
      (row) => row.gross?.equals(gross) && row.currency === currency,
    )
  )
    return null;
  const sameVat = priced.every(
    (row) => vatRate !== null && row.vatRate?.equals(vatRate),
  );
  return {
    net: sameVat ? (net?.toDecimalPlaces(4).toNumber() ?? null) : null,
    gross: gross.toNumber(),
    currency,
    source: "acropora",
    // read from our own live table: true at the moment of the answer
    at: now.toISOString(),
  };
}

/**
 * OUR OWN STOCK, AS THE SHOP MAY SELL IT: `onHand - reserved` per variant, rounded down and never below zero PER
 * VARIANT (a shortage of one variant does not take away from another one, which the shop still sells).
 *
 * WHAT WE DO NOT KNOW IS NULL, NOT ZERO, because a customer reads this: a variant with no stock row, and one no
 * corrected stocktake has counted yet, cannot make a zero (the content agent's product data says the same). A positive
 * sum stands beside them ("at least this many"). A package's stock lives in its parts, and a product without stock
 * tracking has none to say: null.
 */
export function ownStock(
  product: { stockTracked: boolean; isPackage: boolean },
  variants: readonly OwnOfferVariant[],
  now: Date,
): AiProductSearchHit["stock"] {
  if (!product.stockTracked || product.isPackage) return null;
  let sum = new Prisma.Decimal(0);
  let zeroIsKnown = variants.length > 0;
  for (const variant of variants) {
    if (
      variant.stockItems.length === 0 ||
      variant.inventoryCountLines.length === 0
    )
      zeroIsKnown = false;
    for (const item of variant.stockItems) {
      const available = availableToSell(item).floor();
      if (available.greaterThan(0)) sum = sum.plus(available);
    }
  }
  if (sum.isZero() && !zeroIsKnown) return null;
  return {
    quantity: sum.toNumber(),
    source: "acropora",
    at: now.toISOString(),
  };
}
