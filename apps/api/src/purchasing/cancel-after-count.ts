import { ConflictException } from "@nestjs/common";
import { Prisma } from "@acropora/database";

export const CANCEL_QUESTION_CODE = "CANCEL_AFTER_COUNT_REQUIRED";

/** One posted line of an invoice's movements: what it did to the stock, and when. */
export interface InvoiceStockEffect {
  variantId: string;
  /** signed: a receipt is positive, a correction's take-out negative */
  quantity: Prisma.Decimal;
  postedAt: Date;
}

export interface CancelQuantity {
  /** everything the invoice put on the stock, whenever */
  net: Prisma.Decimal;
  /** the part posted after the product's last closed count, or all of it when the product was not counted since */
  sinceCount: Prisma.Decimal;
  /** the count that set this product's stock AFTER goods of the invoice were booked in; null when there is none */
  countedAt: Date | null;
}

/**
 * WHAT A CANCEL MAY TAKE BACK AFTER A STOCK COUNT (card 57e708f0). Closing a count sets the stock to the counted number, whatever was booked
 * before (`inventory-count.repository.ts`): from then on the goods of an invoice booked in earlier are in the stock because they were COUNTED,
 * not because of the invoice. Taking the invoice's quantity off would then take counted goods off the shelf.
 *
 * Only the products whose stock a later count really set are concerned: a product the count left empty, and goods booked in after it, are the
 * invoice's own, as before.
 */
export function cancelQuantities(
  effects: readonly InvoiceStockEffect[],
  lastCountOf: ReadonlyMap<string, Date>,
): Map<string, CancelQuantity> {
  const result = new Map<string, CancelQuantity>();
  const before = new Map<string, Prisma.Decimal>();
  const zero = new Prisma.Decimal(0);
  for (const effect of effects) {
    const counted = lastCountOf.get(effect.variantId);
    const isBefore = counted !== undefined && effect.postedAt < counted;
    const seen = result.get(effect.variantId);
    result.set(effect.variantId, {
      net: (seen?.net ?? zero).plus(effect.quantity),
      sinceCount: (seen?.sinceCount ?? zero).plus(
        isBefore ? zero : effect.quantity,
      ),
      countedAt: null,
    });
    if (isBefore)
      before.set(
        effect.variantId,
        (before.get(effect.variantId) ?? zero).plus(effect.quantity),
      );
  }
  for (const [variantId, quantity] of before)
    if (quantity.greaterThan(0))
      result.get(variantId)!.countedAt = lastCountOf.get(variantId)!;
  return result;
}

const day = (at: Date) =>
  at.toLocaleDateString("hu-HU", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

/**
 * THE QUESTION THE SERVER PUTS BEFORE ANYTHING MOVES. Whether the goods left the shop after the count (sent back to the supplier) or only the
 * invoice was wrong is in none of our data, so a person says it; without an answer nothing is cancelled.
 */
export function cancelQuestion(
  products: ReadonlyArray<{ name: string; countedAt: Date }>,
): ConflictException {
  const latest = products.reduce(
    (at, product) => (product.countedAt > at ? product.countedAt : at),
    products[0]!.countedAt,
  );
  const names = products.slice(0, 3).map((product) => product.name);
  const rest = products.length - names.length;
  return new ConflictException({
    code: CANCEL_QUESTION_CODE,
    message: `A számla felvétele óta leltár volt (${day(latest)}), és a számla ${products.length} termékének készletét már az adja, amit ott számoltatok: ${names.join(", ")}${rest > 0 ? ` és még ${rest}` : ""}. Elment ez az áru a leltár óta, például visszaküldtétek?`,
  });
}
