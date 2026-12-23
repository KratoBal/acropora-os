/**
 * ONE LOCK PER PRODUCT BETWEEN THE INVOICE'S STOCK AND THE SHOP PROJECTOR (card 24a40d20, barracuda 8862/8865).
 *
 * The projector reads the OS stock and writes it into the shop's `stocked_quantity`; an invoice books the OS stock and
 * settles the shop's reservation. Without a shared lock the projector could write a number read before the booking, or
 * between the booking and the settlement. Both hold this lock: the projector over its read and write, the invoice over
 * its booking and settlement.
 *
 * The lock lives in its own transaction that does nothing else: the booking commits in ITS transaction before the shop
 * is called. Its timeout is above every shop call made inside it, or the lock would end while a call still runs. The key differs from the stock writer's (`variantId:warehouseId`), which the booking takes inside.
 * Several products are locked in sorted order, so two invoices cannot wait for each other.
 */
export const WEBSHOP_STOCK_LOCK_TIMEOUT_MS = 240_000;
/**
 * The limit of every shop call made under the lock (the settle and restore have their own 30 s). The projector makes at
 * most five per variant, the invoice two: their sum, and one wait for another holder, stays under the lock's timeout.
 */
export const WEBSHOP_STOCK_SHOP_CALL_TIMEOUT_MS = 15_000;

export const webshopStockLockKey = (productId: string): string =>
  `webshop-stock-product:${productId}`;

export interface StockLockDatabase {
  $transaction<T>(
    job: (transaction: {
      $executeRaw(
        query: TemplateStringsArray,
        ...values: unknown[]
      ): Promise<unknown>;
    }) => Promise<T>,
    options?: { timeout?: number; maxWait?: number },
  ): Promise<T>;
}

export const withWebshopStockLock = <T>(
  database: StockLockDatabase,
  productIds: readonly string[],
  job: () => Promise<T>,
): Promise<T> => {
  const sorted = [...new Set(productIds)].sort();
  if (!sorted.length) return job();
  return database.$transaction(
    async (transaction) => {
      for (const productId of sorted)
        await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${webshopStockLockKey(productId)}, 0))`;
      return job();
    },
    { timeout: WEBSHOP_STOCK_LOCK_TIMEOUT_MS, maxWait: 60_000 },
  );
};
