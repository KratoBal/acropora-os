import { prisma } from "@acropora/database";

import {
  asTheOldShopSells,
  isSaleActive,
} from "../integrations/medusa/medusa-price-source.js";
import { isAcroporaMasteredVariant } from "../products/catalog-authority.js";
import { isOwnSaleActive } from "../products/own-sale.js";

/**
 * AZ AKKOR AKCIÓS VÁLTOZATOK az eladás tételei közül: utánuk nem jár pont (Balázs, emlék 2935), sem a UNAS, sem a webshop egyenlegén.
 * Akciós, ha a változat SAJÁT akciója fut (`isOwnSaleActive`) VAGY a termék UNAS-tükrében fut akció (`isSaleActive`): kétség esetén
 * nem jár pont, mert egy elmaradt pont pótolható, egy jogtalanul jóváírt a vevőé.
 */
export async function variantsOnSale(
  variantIds: readonly string[],
  now: Date,
): Promise<Set<string>> {
  const ids = [...new Set(variantIds)];
  if (ids.length === 0) return new Set();
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      productId: true,
      sellingSaleGrossPrice: true,
      sellingSaleStartsAt: true,
      sellingSaleEndsAt: true,
      product: { select: { catalogAuthority: true } },
    },
  });
  const mirrors = await prisma.unasProductSnapshot.findMany({
    where: {
      productId: { in: variants.map((variant) => variant.productId) },
    },
    select: {
      productId: true,
      grossPrice: true,
      currency: true,
      saleGrossPrice: true,
      saleStartsAt: true,
      saleEndsAt: true,
    },
  });
  const mirrorByProduct = new Map(mirrors.map((row) => [row.productId, row]));
  return new Set(
    variants
      .filter((variant) => {
        // az átvett termék tükre befagyott: az abban álló (akár vég nélküli) UNAS-akció már nem akció
        const mirror = isAcroporaMasteredVariant(variant)
          ? undefined
          : mirrorByProduct.get(variant.productId);
        return (
          isOwnSaleActive(variant, now) ||
          (mirror ? isSaleActive(asTheOldShopSells(mirror), now) : false)
        );
      })
      .map((variant) => variant.id),
  );
}
