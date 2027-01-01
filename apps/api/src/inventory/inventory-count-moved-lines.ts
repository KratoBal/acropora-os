import type { Prisma } from "@acropora/database";
import type {
  InventoryCountMove,
  InventoryCountMovedLine,
  InventoryCountMoveKind,
} from "@acropora/types";

/**
 * WHAT MOVED SINCE THE COUNT STARTED (acrobot 88688; barracuda). The close sets every product to its counted number, so a piece sold
 * or received after its shelf was counted is lost unless somebody counts it again. The close asks for a tick on this list, and reads it
 * again inside its own transaction.
 *
 * Measured from the START of the count, not from the line's own time: an uploaded sheet stamps every line with the upload, not with the
 * counting. The time of a move is the movement's `createdAt`: a receipt's `occurredAt` is the supplier invoice's date, days earlier.
 */
const moveSelect = {
  variantId: true,
  signedQuantity: true,
  movement: {
    select: {
      type: true,
      referenceType: true,
      referenceId: true,
      note: true,
      createdAt: true,
    },
  },
} satisfies Prisma.StockMovementLineSelect;

export type CountMoveRow = Prisma.StockMovementLineGetPayload<{
  select: typeof moveSelect;
}>;

export interface CountMoveDatabase {
  stockMovementLine: {
    findMany(args: {
      where: Prisma.StockMovementLineWhereInput;
      select: typeof moveSelect;
      orderBy: Prisma.StockMovementLineOrderByWithRelationInput[];
    }): Promise<CountMoveRow[]>;
  };
}

/** The moves by variant, the oldest first. A reservation moves the free stock only, the shelf stays as counted. */
export async function readCountMoves(
  database: CountMoveDatabase,
  count: { warehouseId: string; createdAt: Date },
): Promise<Map<string, CountMoveRow[]>> {
  const rows = await database.stockMovementLine.findMany({
    where: {
      movement: {
        // the shared writer puts the warehouse of every kind of move here
        sourceWarehouseId: count.warehouseId,
        createdAt: { gte: count.createdAt },
        type: { notIn: ["RESERVATION", "RESERVATION_RELEASE"] },
      },
    },
    select: moveSelect,
    orderBy: [{ movement: { createdAt: "asc" } }, { id: "asc" }],
  });
  const byVariant = new Map<string, CountMoveRow[]>();
  for (const row of rows) {
    const moves = byVariant.get(row.variantId);
    if (moves) moves.push(row);
    else byVariant.set(row.variantId, [row]);
  }
  return byVariant;
}

/** A line added during the count starts from the stock of that moment: what moved before it is in no number of it. */
export function movesOfLine(
  moves: ReadonlyMap<string, CountMoveRow[]>,
  line: { variantId: string; addedAt: Date | string | null | undefined },
): CountMoveRow[] {
  const all = moves.get(line.variantId) ?? [];
  if (!line.addedAt) return all;
  const added = new Date(line.addedAt);
  return all.filter((move) => move.movement.createdAt >= added);
}

export interface MovedOrder {
  orderNumber: string;
  channel: string;
}

export function movedOrderIds(
  moves: ReadonlyMap<string, CountMoveRow[]>,
): string[] {
  const ids = [...moves.values()]
    .flat()
    .filter((move) => move.movement.referenceType === "SalesOrder")
    .flatMap((move) => move.movement.referenceId ?? []);
  return [...new Set(ids)];
}

function kindOf(
  movement: CountMoveRow["movement"],
  order: MovedOrder | undefined,
): InventoryCountMoveKind {
  const back = movement.type === "RETURN_IN";
  switch (movement.referenceType) {
    case "SalesOrder":
      if (order?.channel === "POS") return back ? "POS_RETURN" : "POS_SALE";
      return back ? "ORDER_CANCELLED" : "ORDER";
    case "PosReturn":
      return "POS_RETURN";
    case "Invoice":
      return back ? "INVOICE_CANCELLED" : "INVOICE";
    case "PurchaseInvoice":
    case "PurchaseInvoiceCorrection":
      return movement.type === "PURCHASE_RECEIPT"
        ? "RECEIPT"
        : "RECEIPT_CHANGED";
    case "PosInternalUse":
      return "INTERNAL_USE";
    case "MortalityRecord":
      return "MORTALITY";
    case "StockCorrection":
      return "CORRECTION";
    default:
      return "OTHER";
  }
}

function toMove(
  row: CountMoveRow,
  orders: ReadonlyMap<string, MovedOrder>,
): InventoryCountMove {
  const order =
    row.movement.referenceType === "SalesOrder" && row.movement.referenceId
      ? orders.get(row.movement.referenceId)
      : undefined;
  return {
    at: row.movement.createdAt.toISOString(),
    quantity: row.signedQuantity?.toString() ?? null,
    kind: kindOf(row.movement, order),
    reference: order?.orderNumber ?? documentNumber(row.movement),
  };
}

/** Invoices and till returns carry their own number in the note; any other note is a person's text, which is not for this list. */
function documentNumber(movement: CountMoveRow["movement"]): string | null {
  return movement.referenceType === "Invoice" ||
    movement.referenceType === "PosReturn"
    ? movement.note
    : null;
}

export interface CountedLine {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  countedQty: string | null;
  countedAt?: string | null;
  countedByName?: string | null;
  addedAt?: string | null;
}

/** The lines whose stock moved: those moved after their number was written first, then by SKU. */
export function movedCountLines(
  lines: readonly CountedLine[],
  moves: ReadonlyMap<string, CountMoveRow[]>,
  orders: ReadonlyMap<string, MovedOrder>,
): InventoryCountMovedLine[] {
  return lines
    .flatMap((line) => {
      const own = movesOfLine(moves, {
        variantId: line.variantId,
        addedAt: line.addedAt,
      });
      const last = own.at(-1);
      if (!last) return [];
      return [
        {
          lineId: line.id,
          sku: line.sku,
          productName: line.productName,
          countedQty: line.countedQty,
          countedAt: line.countedAt ?? null,
          countedByName: line.countedByName ?? null,
          movedAfterCount:
            !!line.countedAt &&
            last.movement.createdAt >= new Date(line.countedAt),
          moves: own.map((move) => toMove(move, orders)),
        },
      ];
    })
    .sort(
      (left, right) =>
        Number(right.movedAfterCount) - Number(left.movedAfterCount) ||
        left.sku.localeCompare(right.sku, "hu"),
    );
}
