import type { Prisma } from "@acropora/database";
import type {
  PosPaymentMethod,
  PosSaleDetail,
  PosSaleLineDetail,
  PosSaleListItem,
  SalesOrderLineSyncStatus,
} from "@acropora/types";

import { posReturnedGross, posReturnedPoints } from "./pos-return.rules.js";

// Hand-written instead of `Prisma.SalesOrderGetPayload<...>`: several of the
// fields read here (warehouseId, soldById, paymentMethod, unasInvoiceStatus,
// completedAt on SalesOrder; syncStatus, syncError on SalesOrderLine) were
// added to the schema in the same change as this module, and the Prisma
// Client checked into node_modules hasn't been regenerated against it
// (sandbox has no network access to the Prisma engine registry). Once
// `pnpm --filter @acropora/database prisma:generate` runs locally, the real
// generated types will structurally match these.
export interface SalesOrderWithRelations {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: PosPaymentMethod | null;
  currency: string;
  totalNet: Prisma.Decimal;
  totalTax: Prisma.Decimal;
  totalGross: Prisma.Decimal;
  discountPercent: Prisma.Decimal | null;
  customerId?: string | null;
  /** A pontból fizetett rész (4. szelet); a `totalGross` az áru értéke marad. */
  loyaltyRedeemedPoints?: number | null;
  loyaltyRedeemedHuf?: Prisma.Decimal | null;
  createdAt: Date;
  completedAt: Date | null;
  customer: { displayName: string } | null;
  soldBy: { displayName: string } | null;
  lines: Array<{
    id: string;
    variantId: string | null;
    sku: string;
    description: string;
    quantity: Prisma.Decimal;
    unit: string;
    unitNet: Prisma.Decimal;
    taxRate: Prisma.Decimal;
    lineGross: Prisma.Decimal;
    discountPercent: Prisma.Decimal | null;
    syncStatus: SalesOrderLineSyncStatus;
    syncError: string | null;
  }>;
}

type AuthorityOfLine = {
  product: { catalogAuthority: "UNAS" | "ACROPORA" | null };
} | null;

/** The sale as the detail reads it: with what ties each line to its outbox rows. */
export type PosSaleSyncRecord = Omit<SalesOrderWithRelations, "lines"> & {
  lines: Array<
    SalesOrderWithRelations["lines"][number] & {
      variant?: AuthorityOfLine;
      posStock?: Array<{ variantId: string; variant?: AuthorityOfLine }>;
    }
  >;
  posReturns?: { id: string }[];
};

export interface SalesOrderListWithRelations {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: PosPaymentMethod | null;
  totalGross: Prisma.Decimal;
  createdAt: Date;
  customer: { displayName: string } | null;
  soldBy: { displayName: string } | null;
  posReturns: {
    totalGross: Prisma.Decimal;
    loyaltyHuf: Prisma.Decimal;
    loyaltyPoints: number;
  }[];
  _count: { lines: number };
}

function toLineDetail(
  line: SalesOrderWithRelations["lines"][number],
): PosSaleLineDetail {
  return {
    id: line.id,
    variantId: line.variantId,
    sku: line.sku,
    productName: line.description,
    quantity: line.quantity.toString(),
    unit: line.unit,
    unitNet: line.unitNet.toString(),
    taxRate: line.taxRate.toString(),
    lineGross: line.lineGross.toString(),
    discountPercent: line.discountPercent?.toString() ?? null,
    syncStatus: line.syncStatus,
    syncError: line.syncError,
  };
}

export function toPosSaleDetail(order: SalesOrderWithRelations): PosSaleDetail {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    paymentMethod: order.paymentMethod,
    customerName: order.customer?.displayName ?? null,
    soldByName: order.soldBy?.displayName ?? null,
    currency: order.currency,
    totalNet: order.totalNet.toString(),
    totalTax: order.totalTax.toString(),
    totalGross: order.totalGross.toString(),
    discountPercent: order.discountPercent?.toString() ?? null,
    ...(order.loyaltyRedeemedPoints
      ? {
          loyaltyRedeemedPoints: order.loyaltyRedeemedPoints,
          loyaltyRedeemedHuf: order.loyaltyRedeemedHuf?.toString() ?? null,
        }
      : {}),
    createdAt: order.createdAt.toISOString(),
    completedAt: order.completedAt?.toISOString() ?? null,
    lines: order.lines.map(toLineDetail),
  };
}

export function toPosSaleListItem(
  order: SalesOrderListWithRelations,
): PosSaleListItem {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    paymentMethod: order.paymentMethod,
    customerName: order.customer?.displayName ?? null,
    soldByName: order.soldBy?.displayName ?? null,
    totalGross: order.totalGross.toString(),
    returnedGross: posReturnedGross(order.posReturns),
    returnedPoints: posReturnedPoints(order.posReturns),
    lineCount: order._count.lines,
    createdAt: order.createdAt.toISOString(),
  };
}
