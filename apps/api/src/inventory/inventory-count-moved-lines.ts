import { Prisma } from "@acropora/database";
import type {
  InventoryCountMovedLine,
  InventoryCountMoveKind,
} from "@acropora/types";

/**
 * WHAT MOVED WHILE THE COUNT WAS OPEN (card faac4e7e, acrobot 78832). The close sets every product to its counted number, so a piece sold
 * or received after its shelf was counted is lost unless the number was corrected. This lists the moves; it warns and never blocks.
 *
 * The time of a move is the movement's `createdAt`, never `occurredAt`: a receipt's `occurredAt` is the invoice date, days earlier.
 */
export interface CountedLineRow {
  id: string;
  variantId: string;
  countedQty: Prisma.Decimal | null;
  countedAt: Date | null;
  variant: { sku: string; product: { name: string } };
}

export interface MovementLineRow {
  variantId: string;
  signedQuantity: Prisma.Decimal | null;
  movement: { type: string; idempotencyKey: string | null; createdAt: Date };
}

/** Every stock-moving write since the start; a reservation moves the free stock only, the shelf stays as counted. */
export function countMovementsWhere(count: {
  id: string;
  warehouseId: string;
  createdAt: Date;
}) {
  return {
    variant: { inventoryCountLines: { some: { inventoryCountId: count.id } } },
    movement: {
      sourceWarehouseId: count.warehouseId,
      createdAt: { gte: count.createdAt },
      type: { notIn: ["RESERVATION", "RESERVATION_RELEASE"] },
    },
  };
}

function kindOf(movement: MovementLineRow["movement"]): InventoryCountMoveKind {
  if (movement.idempotencyKey?.startsWith("UNAS_ORDER:"))
    return "OLD_SHOP_ORDER";
  if (movement.type === "SALE") return "SALE";
  if (movement.type === "PURCHASE_RECEIPT") return "RECEIPT";
  return "OTHER";
}

/** The moved lines, the ones certainly moved after their number was written first, then by SKU. */
export function movedCountLines(
  lines: readonly CountedLineRow[],
  movements: readonly MovementLineRow[],
): InventoryCountMovedLine[] {
  const byVariant = new Map<string, MovementLineRow[]>();
  for (const row of movements)
    byVariant.set(row.variantId, [
      ...(byVariant.get(row.variantId) ?? []),
      row,
    ]);
  return lines
    .flatMap((line) => {
      const moves = byVariant.get(line.variantId);
      if (!moves) return [];
      const last = new Date(
        Math.max(...moves.map((move) => move.movement.createdAt.getTime())),
      );
      return [
        {
          lineId: line.id,
          sku: line.variant.sku,
          productName: line.variant.product.name,
          countedQty: line.countedQty?.toString() ?? null,
          netMoved: moves
            .reduce(
              (sum, move) => sum.plus(move.signedQuantity ?? 0),
              new Prisma.Decimal(0),
            )
            .toString(),
          lastMovedAt: last.toISOString(),
          movedAfterCount: line.countedAt !== null && last >= line.countedAt,
          kinds: [...new Set(moves.map((move) => kindOf(move.movement)))],
        },
      ];
    })
    .sort(
      (left, right) =>
        Number(right.movedAfterCount) - Number(left.movedAfterCount) ||
        left.sku.localeCompare(right.sku, "hu"),
    );
}
