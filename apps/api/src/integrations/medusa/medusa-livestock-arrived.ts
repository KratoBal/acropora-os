import { budapestDayKey } from "../../dashboard/budapest-day.js";
import type { LivestockKind } from "./medusa-livestock.policy.js";

/**
 * WHEN A LIVE ANIMAL LAST ARRIVED (card e4352fe7; the storefront's "Most érkezett" row, murena 71385): a JSON text on the product's
 * metadata key `livestock_arrived`, `{"v":1,"arrived_on":"2026-12-10"}`. Apart from `livestock_arrival`, which says what is COMING;
 * both can be true at once (a batch came last week, the next one is ordered).
 *
 * THE DAY IS THE RECEIPT'S, NOT THE INVOICE'S (barracuda's plan review, 71386): the stock movement of a supplier invoice is written,
 * already POSTED, when the receipt is recorded or a draft's receipt is closed (`purchase-invoice-close.service.ts`: a draft has no
 * movement); its `occurredAt` and `postedAt` are both the invoice's date (`inventory-movement-writer.ts`), which can be days before
 * the animals came. So the moment is the movement's `createdAt`, as the shop's (Budapest) day.
 *
 * ONLY A REAL RECEIPT COUNTS:
 *   - a `PURCHASE_RECEIPT`, POSTED, of a supplier invoice (`referenceType: "PurchaseInvoice"`); a correction's movement has its own
 *     reference type (`PurchaseInvoiceCorrection`), so a fix to an old invoice never makes a month-old animal fresh
 *   - of an invoice that is still POSTED: a cancelled invoice keeps its receipt movement (the reversal is a RETURN_OUT beside it)
 *   - a line with a positive quantity
 * The OS sets no window: which arrivals are "recent" is the storefront's call, so the key only changes on a new receipt.
 *
 * PAIR: the storefront's reader (murena's A v2 row). Two repos, no shared package: if the strings differ, the row shows nothing.
 */
export const LIVESTOCK_ARRIVED_VERSION = 1;

/** The movements that are a real receipt of a supplier invoice; the runner (the day) and the scheduler (the due source) share it. */
export const ARRIVAL_RECEIPT_MOVEMENT = {
  type: "PURCHASE_RECEIPT",
  status: "POSTED",
  referenceType: "PurchaseInvoice",
} as const;

type ReceiptLineRow = {
  variant: { productId: string };
  movement: { createdAt: Date; referenceId: string | null };
};

/** The two reads the rule needs; the Prisma client or a transaction, a fake in the spec. */
export type ArrivalReceiptSource = {
  stockMovementLine: {
    findMany(args: {
      where: Record<string, unknown>;
      select: Record<string, unknown>;
    }): Promise<ReceiptLineRow[]>;
  };
  purchaseInvoice: {
    findMany(args: {
      where: Record<string, unknown>;
      select: Record<string, unknown>;
    }): Promise<{ id: string }[]>;
  };
};

/**
 * THE LATEST REAL RECEIPT OF EACH PRODUCT: either of the given products (the runner), or of every product with a receipt since a
 * moment (the scheduler). Products with none are left out of the map.
 */
export async function latestArrivalReceipts(
  db: ArrivalReceiptSource,
  scope: { productIds: readonly string[] } | { since: Date },
): Promise<Map<string, Date>> {
  if ("productIds" in scope && scope.productIds.length === 0) return new Map();
  const lines = await db.stockMovementLine.findMany({
    where: {
      quantity: { gt: 0 },
      ...("productIds" in scope
        ? { variant: { productId: { in: [...scope.productIds] } } }
        : {}),
      movement: {
        ...ARRIVAL_RECEIPT_MOVEMENT,
        ...("since" in scope ? { createdAt: { gt: scope.since } } : {}),
      },
    },
    select: {
      variant: { select: { productId: true } },
      movement: { select: { createdAt: true, referenceId: true } },
    },
  });
  const invoiceIds = [
    ...new Set(
      lines
        .map((line) => line.movement.referenceId)
        .filter((id): id is string => !!id),
    ),
  ];
  if (invoiceIds.length === 0) return new Map();
  // a cancelled invoice keeps its receipt movement; only a still-POSTED invoice's receipt is an arrival
  const posted = new Set(
    (
      await db.purchaseInvoice.findMany({
        where: { id: { in: invoiceIds }, status: "POSTED" },
        select: { id: true },
      })
    ).map((row) => row.id),
  );
  const latest = new Map<string, Date>();
  for (const line of lines) {
    const invoiceId = line.movement.referenceId;
    if (!invoiceId || !posted.has(invoiceId)) continue;
    const at = line.movement.createdAt;
    const productId = line.variant.productId;
    const before = latest.get(productId);
    if (!before || at > before) latest.set(productId, at);
  }
  return latest;
}

/**
 * THE CANCELLATION OF A RECEIPT, PER PRODUCT (card e4352fe7, the gap left by #3476): a supplier invoice's cancellation writes no
 * receipt, only a `RETURN_OUT` of the invoice (`purchase-invoice-cancel.service.ts`; the receipt movement goes `REVERSED`). The
 * projection already reads the day without the cancelled invoice, but without this the product would not be due, and the shop would
 * keep showing the cancelled day until the product's next, unrelated projection. The latest such moment per product since `since`;
 * the scheduler only (the runner reads the arrivals themselves). No quantity rule: the reversal's line is the receipt's negation.
 */
export const ARRIVAL_CANCEL_MOVEMENT = {
  type: "RETURN_OUT",
  status: "POSTED",
  referenceType: "PurchaseInvoice",
} as const;

export async function latestArrivalCancellations(
  db: ArrivalReceiptSource,
  since: Date,
): Promise<Map<string, Date>> {
  const lines = await db.stockMovementLine.findMany({
    where: {
      movement: { ...ARRIVAL_CANCEL_MOVEMENT, createdAt: { gt: since } },
    },
    select: {
      variant: { select: { productId: true } },
      movement: { select: { createdAt: true, referenceId: true } },
    },
  });
  const latest = new Map<string, Date>();
  for (const line of lines) {
    const productId = line.variant.productId;
    const before = latest.get(productId);
    if (!before || line.movement.createdAt > before)
      latest.set(productId, line.movement.createdAt);
  }
  return latest;
}

/** The key's value: only for a live animal (its kind from the category tree) with a real receipt; otherwise none. */
export function livestockArrivedMetadata(
  arrivedAt: Date | null | undefined,
  kind: LivestockKind | null,
): string | null {
  if (!kind || !arrivedAt || Number.isNaN(arrivedAt.getTime())) return null;
  return JSON.stringify({
    v: LIVESTOCK_ARRIVED_VERSION,
    arrived_on: budapestDayKey(arrivedAt),
  });
}
