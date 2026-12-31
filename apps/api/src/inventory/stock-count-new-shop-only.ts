import { Prisma } from "@acropora/database";

/**
 * A STOCK COUNT THAT ONLY THE NEW SHOP GETS (card faac4e7e; Balázs, 2026-12-22 16:53 UTC, Discord 1584977123465240718: "A leltar mar
 * csak az uj boltba megy fel").
 *
 * What goes out to UNAS is an ABSOLUTE number, re-read from the StockItem when it is sent. So not queueing the count's own lines is
 * not enough: the first sale, receipt or repair after the count would send the counted number to the old shop. The worker cannot be
 * switched off either, it carries the store's sales to the old shop until the switchover. Therefore, for a count closed at or after
 * the instant below, the count writes no outbox row, and every later publish subtracts the count's corrections: the old shop goes on
 * from the number it had before the count, moved only by the real sales and receipts.
 *
 * `STOCK_COUNT_NEW_SHOP_ONLY_FROM` is an ISO instant WITH its offset (`2027-01-02T00:00:00Z`). Unset: today's behaviour, every count
 * goes to UNAS. It is an instant and not an on/off flag, because the earlier counts are already in the old shop's numbers and must
 * not be subtracted. Any other value is a configuration error and fails the start.
 *
 * ONE PRODUCT CORRECTED BY HAND AFTERWARDS (stock-correction.ts) IS THE SAME: it puts right what the count got wrong, so the old shop does
 * not get it either, and it is subtracted with the count's lines.
 *
 * ONCE A COUNT IS CLOSED UNDER IT, THE VALUE MUST STAY while the stock push runs: clearing it, or moving it past the count, sends the
 * counted numbers to the old shop with the next movement of each product.
 */
export function stockCountNewShopOnlyFrom(
  environment: NodeJS.ProcessEnv = process.env,
): Date | null {
  const value = environment.STOCK_COUNT_NEW_SHOP_ONLY_FROM?.trim();
  if (!value) return null;
  const shape =
    /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  const instant = new Date(value);
  // `new Date` rolls a 31st of February over to March instead of refusing it
  const dayExists =
    shape !== null &&
    !Number.isNaN(Date.parse(shape[1]!)) &&
    new Date(shape[1]!).toISOString().startsWith(shape[1]!);
  if (!dayExists || Number.isNaN(instant.getTime()))
    throw new Error("INVALID_STOCK_COUNT_NEW_SHOP_ONLY_FROM");
  return instant;
}

/** Whether a count closed at `closedAt` stays out of the old shop. */
export function isStockCountNewShopOnly(
  closedAt: Date,
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  const from = stockCountNewShopOnlyFrom(environment);
  return from !== null && closedAt.getTime() >= from.getTime();
}

export const STOCK_COUNT_REFERENCE_TYPE = "InventoryCount";
/** One product's stock set by hand (stock-correction.ts). */
export const STOCK_CORRECTION_REFERENCE_TYPE = "StockCorrection";

/** The `StockMovementLine` filter of the corrections UNAS never got. */
export function heldStockCountLinesWhere(params: {
  from: Date;
  variantIds: string[];
  warehouseId?: string;
}) {
  return {
    variantId: { in: params.variantIds },
    movement: {
      referenceType: {
        in: [STOCK_COUNT_REFERENCE_TYPE, STOCK_CORRECTION_REFERENCE_TYPE],
      },
      occurredAt: { gte: params.from },
      ...(params.warehouseId ? { sourceWarehouseId: params.warehouseId } : {}),
    },
  };
}

export interface HeldStockCountLine {
  variantId: string;
  signedQuantity: Prisma.Decimal | null;
}

/** The held corrections summed per variant. A line without its sign cannot be subtracted, and guessing would publish a wrong number. */
export function sumHeldStockCountLines(
  lines: HeldStockCountLine[],
): Map<string, Prisma.Decimal> {
  const held = new Map<string, Prisma.Decimal>();
  for (const line of lines) {
    if (line.signedQuantity === null)
      throw new Error("STOCK_COUNT_LINE_WITHOUT_SIGN");
    held.set(
      line.variantId,
      (held.get(line.variantId) ?? new Prisma.Decimal(0)).plus(
        line.signedQuantity,
      ),
    );
  }
  return held;
}
