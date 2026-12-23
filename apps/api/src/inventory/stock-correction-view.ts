import { Prisma } from "@acropora/database";
import type {
  StockCorrectionComponentView,
  StockCorrectionView,
} from "@acropora/types";

import {
  LOCATED_STOCK_DETAIL,
  STOCK_CORRECTION_REFERENCE_TYPE,
  stockCorrectionVerdict,
} from "./stock-correction.js";

/**
 * WHAT THE PRODUCT PAGE SHOWS BEFORE A CORRECTION (card f4ee9eb6): per variant the MAIN warehouse's stock (the value the write is
 * guarded by) and the reason it cannot be set, from the same rule the write uses; a package's components with their products
 * (the write refuses a package, its stock is theirs); and the latest corrections, so who changed what and why can be looked up.
 * Read only: it creates nothing, not even the main warehouse.
 */

const HISTORY_LIMIT = 10;

export interface StockCorrectionViewDatabase {
  product: { findUnique(args: unknown): Promise<unknown> };
  warehouse: { findFirst(args: unknown): Promise<{ id: string } | null> };
  stockMovement: { findMany(args: unknown): Promise<unknown> };
}

interface ViewProductRow {
  id: string;
  type: string;
  catalogAuthority: string | null;
  stockTracked: boolean;
  isPackage: boolean;
  packageComponents: ComponentRow[];
  variants: Array<{
    id: string;
    sku: string;
    name: string | null;
    unit: string;
    isActive: boolean;
    stockItems: Array<{
      warehouseId: string;
      locationId: string | null;
      lotId: string | null;
      onHand: Prisma.Decimal;
      reserved: Prisma.Decimal;
    }>;
  }>;
}

interface ComponentRow {
  quantity: Prisma.Decimal;
  componentVariant: {
    sku: string;
    name: string | null;
    productId: string;
    product: { name: string };
  };
}

interface HistoryMovementRow {
  id: string;
  referenceId: string;
  occurredAt: Date;
  note: string | null;
  performedBy: { displayName: string } | null;
  lines: Array<{ signedQuantity: Prisma.Decimal | null }>;
}

/** `null`: no such product. */
export async function readStockCorrectionView(
  database: StockCorrectionViewDatabase,
  productId: string,
): Promise<StockCorrectionView | null> {
  const product = (await database.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      type: true,
      catalogAuthority: true,
      stockTracked: true,
      isPackage: true,
      packageComponents: {
        orderBy: { position: "asc" },
        select: {
          quantity: true,
          componentVariant: {
            select: {
              sku: true,
              name: true,
              productId: true,
              product: { select: { name: true } },
            },
          },
        },
      },
      variants: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          sku: true,
          name: true,
          unit: true,
          isActive: true,
          stockItems: {
            select: {
              warehouseId: true,
              locationId: true,
              lotId: true,
              onHand: true,
              reserved: true,
            },
          },
        },
      },
    },
  })) as ViewProductRow | null;
  if (!product) return null;

  const warehouse = await database.warehouse.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });

  const variants = product.variants
    .map((variant) => {
      const inWarehouse = variant.stockItems.filter(
        (item) => item.warehouseId === warehouse?.id,
      );
      const item = inWarehouse.find(
        (row) => row.locationId === null && row.lotId === null,
      );
      const verdict = stockCorrectionVerdict({
        catalogAuthority: product.catalogAuthority,
        stockTracked: product.stockTracked,
        type: product.type,
        isPackageProduct: product.isPackage,
        variantActive: variant.isActive,
      });
      const located = inWarehouse.some(
        (row) => row.locationId !== null || row.lotId !== null,
      );
      return {
        active: variant.isActive,
        view: {
          variantId: variant.id,
          sku: variant.sku,
          name: variant.name,
          unit: variant.unit,
          onHand: (item?.onHand ?? new Prisma.Decimal(0)).toString(),
          reserved: (item?.reserved ?? new Prisma.Decimal(0)).toString(),
          refusal: verdict
            ? { code: verdict.code, message: verdict.detail }
            : located
              ? { code: "LOCATED_STOCK", message: LOCATED_STOCK_DETAIL }
              : null,
        },
      };
    })
    // an inactive variant is listed only while it still holds stock
    .filter((entry) => entry.active || entry.view.onHand !== "0")
    .map((entry) => entry.view);

  return {
    productId: product.id,
    variants,
    isPackage: product.isPackage,
    packageComponents: product.isPackage
      ? product.packageComponents.map(toComponentView)
      : [],
    history: await readHistory(database, product.variants),
  };
}

function toComponentView(row: ComponentRow): StockCorrectionComponentView {
  const variant = row.componentVariant;
  return {
    sku: variant.sku,
    qty: row.quantity.toString(),
    productId: variant.productId,
    name: variant.name
      ? `${variant.product.name} (${variant.name})`
      : variant.product.name,
  };
}

async function readHistory(
  database: StockCorrectionViewDatabase,
  variants: ViewProductRow["variants"],
): Promise<StockCorrectionView["history"]> {
  if (variants.length === 0) return [];
  const skuById = new Map(variants.map((variant) => [variant.id, variant.sku]));
  const movements = (await database.stockMovement.findMany({
    where: {
      referenceType: STOCK_CORRECTION_REFERENCE_TYPE,
      referenceId: { in: [...skuById.keys()] },
    },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    take: HISTORY_LIMIT,
    select: {
      id: true,
      referenceId: true,
      occurredAt: true,
      note: true,
      performedBy: { select: { displayName: true } },
      lines: { select: { signedQuantity: true } },
    },
  })) as HistoryMovementRow[];
  return movements.map((movement) => ({
    movementId: movement.id,
    variantId: movement.referenceId,
    sku: skuById.get(movement.referenceId) ?? "",
    occurredAt: movement.occurredAt.toISOString(),
    delta: movement.lines
      .reduce(
        (sum, line) => sum.plus(line.signedQuantity ?? 0),
        new Prisma.Decimal(0),
      )
      .toString(),
    reason: movement.note,
    performedBy: movement.performedBy?.displayName ?? null,
  }));
}
