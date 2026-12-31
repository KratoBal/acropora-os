import { Prisma, prisma } from "@acropora/database";

import { webshopStockSettleEnabled } from "../../billing/webshop-stock-settle.js";
import { ensureMainWarehouse } from "../../common/warehouse.util.js";
import {
  WEBSHOP_STOCK_SHOP_CALL_TIMEOUT_MS,
  withWebshopStockLock,
  type StockLockDatabase,
} from "../../common/webshop-stock-lock.js";
import type { ProjectableStock } from "./medusa-inventory-projection.service.js";
import {
  packageShopStock,
  type PackageShopStockDatabase,
} from "./medusa-package-stock.js";

/** The projector's read and write of one product's stock, as one step against the invoice (card 24a40d20). */
export type WebshopStockGate = <T>(
  stock: ProjectableStock,
  job: (stock: ProjectableStock) => Promise<T>,
) => Promise<T>;

/** The inventory projector's client: its calls are bounded while the gate is on. */
export const gatedTimeoutMs = (
  env: NodeJS.ProcessEnv = process.env,
): number | undefined =>
  webshopStockSettleEnabled(env)
    ? WEBSHOP_STOCK_SHOP_CALL_TIMEOUT_MS
    : undefined;

/** The stock as it stands now, in the main warehouse; a missing row is zero, as the caller's own read makes it. */
export async function currentStock(
  database: typeof prisma,
  stock: ProjectableStock,
): Promise<ProjectableStock> {
  const variant = await database.productVariant.findFirst({
    where: { productId: stock.osProductId, sku: stock.sku },
    select: { id: true },
  });
  if (!variant) return stock;
  const warehouse = await ensureMainWarehouse(database);
  // a csomagnál a friss szám is az összetevőkből jön, különben a zár alatti olvasás a saját sort írná vissza a boltba
  const pack = await packageShopStock(
    // a cast, not a structural check: comparing the whole Prisma client with the narrow shape exhausts tsc's heap
    database as unknown as PackageShopStockDatabase,
    stock.osProductId,
    warehouse.id,
  );
  if (pack.kind === "components")
    return {
      ...stock,
      onHand: pack.quantity,
      reserved: new Prisma.Decimal(0),
    };
  const row = await database.stockItem.findFirst({
    where: {
      variantId: variant.id,
      warehouseId: warehouse.id,
      locationId: null,
      lotId: null,
    },
    select: { onHand: true, reserved: true },
  });
  return row ? { ...stock, onHand: row.onHand, reserved: row.reserved } : stock;
}

/**
 * With `WEBSHOP_STOCK_SETTLE` on, the projector holds the product lock over a fresh read and its write, so it cannot
 * write a number read before an invoice's booking or between the booking and the settlement. Off, nothing changes.
 */
export const webshopStockGate = (
  env: NodeJS.ProcessEnv = process.env,
  database: typeof prisma = prisma,
): WebshopStockGate => {
  if (!webshopStockSettleEnabled(env)) return (stock, job) => job(stock);
  return (stock, job) =>
    withWebshopStockLock(
      database as unknown as StockLockDatabase,
      [stock.osProductId],
      async () => job(await currentStock(database, stock)),
    );
};
