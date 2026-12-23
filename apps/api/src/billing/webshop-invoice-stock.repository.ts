import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

import type { StockLockDatabase } from "../common/webshop-stock-lock.js";
import { withWebshopStockLock } from "../common/webshop-stock-lock.js";
import {
  planInvoiceStock,
  STOCK_MOVING_TYPES,
} from "./billing-document-stock.js";
import { stockPlanContext } from "./billing-document-stock.repository.js";
import { webshopStockSinceDay } from "./webshop-stock-settle.js";

export const WEBSHOP_STOCK_AUDIT = {
  settled: "billing.webshop_stock.settled",
  restored: "billing.webshop_stock.restored",
} as const;

export type WebshopStockMark = keyof typeof WEBSHOP_STOCK_AUDIT;

/** An issued webshop invoice whose lines move stock. */
export interface WebshopInvoiceFacts {
  id: string;
  orderId: string;
  userId: string | null;
  storno: { id: string; invoiceNumber: string | null } | null;
  /** The products whose stock the booking moves, for the lock and the projector's next round. */
  productIds: string[];
}

/** One goods line of the invoice as the shop's order knows it: by SKU. */
export interface WebshopInvoiceGoods {
  sku: string;
  quantity: number;
  moved: boolean;
}

const MOVING = ["INVOICE", "FINAL_INVOICE"] as const;

@Injectable()
export class WebshopInvoiceStockRepository {
  private readonly database = prisma;

  async facts(invoiceId: string): Promise<WebshopInvoiceFacts | null> {
    const invoice = await this.database.invoice.findFirst({
      where: { id: invoiceId, status: "ISSUED" },
      select: {
        id: true,
        documentType: true,
        sourceType: true,
        sourceId: true,
        issuedByUserId: true,
        createdByUserId: true,
        correctionInvoices: {
          where: { documentType: "STORNO", status: "ISSUED" },
          select: { id: true, invoiceNumber: true },
        },
        lines: {
          select: {
            id: true,
            kind: true,
            productId: true,
            variantId: true,
            quantity: true,
          },
        },
      },
    });
    if (
      !invoice ||
      invoice.sourceType !== "WEBSHOP_ORDER" ||
      !invoice.sourceId ||
      !STOCK_MOVING_TYPES.has(invoice.documentType)
    )
      return null;
    const lineProducts = invoice.lines.flatMap((line) => line.productId ?? []);
    const context = await stockPlanContext(this.database, lineProducts);
    const planned = planInvoiceStock({
      documentType: invoice.documentType,
      sourceType: invoice.sourceType,
      lines: invoice.lines,
      products: context.products,
      componentsBySku: context.componentsBySku,
    });
    const moved = planned.movement.length
      ? await this.database.productVariant.findMany({
          where: { id: { in: planned.movement.map((line) => line.variantId) } },
          select: { productId: true },
        })
      : [];
    return {
      id: invoice.id,
      orderId: invoice.sourceId,
      userId: invoice.issuedByUserId ?? invoice.createdByUserId,
      storno: invoice.correctionInvoices[0] ?? null,
      productIds: [
        ...new Set([...lineProducts, ...moved.map((row) => row.productId)]),
      ],
    };
  }

  /** Read again after the booking: `moved` comes from the outcome it wrote. */
  async goods(invoiceId: string): Promise<WebshopInvoiceGoods[]> {
    const lines = await this.database.invoiceLine.findMany({
      where: { invoiceId, variantId: { not: null } },
      select: { variantId: true, quantity: true, stockOutcome: true },
      orderBy: { position: "asc" },
    });
    const variants = await this.database.productVariant.findMany({
      where: { id: { in: lines.flatMap((line) => line.variantId ?? []) } },
      select: { id: true, sku: true },
    });
    const sku = new Map(variants.map((row) => [row.id, row.sku]));
    return lines.flatMap((line) => {
      const found = sku.get(line.variantId!);
      return found
        ? [
            {
              sku: found,
              quantity: new Prisma.Decimal(line.quantity).toNumber(),
              moved: line.stockOutcome === "MOVED",
            },
          ]
        : [];
    });
  }

  async marks(invoiceId: string): Promise<Record<WebshopStockMark, boolean>> {
    const rows = await this.database.auditLog.findMany({
      where: {
        entityType: "Invoice",
        entityId: invoiceId,
        action: { in: Object.values(WEBSHOP_STOCK_AUDIT) },
      },
      select: { action: true },
    });
    const actions = new Set(rows.map((row) => row.action));
    return {
      settled: actions.has(WEBSHOP_STOCK_AUDIT.settled),
      restored: actions.has(WEBSHOP_STOCK_AUDIT.restored),
    };
  }

  async mark(
    invoiceId: string,
    userId: string | null,
    mark: WebshopStockMark,
    metadata: Prisma.InputJsonValue,
  ): Promise<void> {
    await this.database.auditLog.create({
      data: {
        userId,
        action: WEBSHOP_STOCK_AUDIT[mark],
        entityType: "Invoice",
        entityId: invoiceId,
        metadata,
      },
    });
  }

  /**
   * The products are due for the projector again: its round compares the stock rows' `updatedAt` with its own start, so
   * a round that read before the settlement, or one that was missed, is corrected by the next.
   */
  async touch(productIds: readonly string[]): Promise<void> {
    if (!productIds.length) return;
    await this.database.stockItem.updateMany({
      where: { variant: { productId: { in: [...productIds] } } },
      data: { updatedAt: new Date() },
    });
  }

  lock<T>(productIds: readonly string[], job: () => Promise<T>): Promise<T> {
    return withWebshopStockLock(
      this.database as unknown as StockLockDatabase,
      productIds,
      job,
    );
  }

  pending(input: PendingWebshopStockInput): Promise<PendingWebshopStock[]> {
    return pendingWebshopStock(this.database, input);
  }
}

export interface PendingWebshopStockInput {
  since: Date;
  after?: Date;
  orderIds?: readonly string[];
  limit: number;
}

export interface PendingWebshopStock {
  id: string;
  orderId: string;
  invoiceNumber: string | null;
  /** When the issue, or the storno, that is missing its stock happened. */
  since: Date;
  missing: "settle" | "restore";
}

/**
 * Issued webshop invoices since the start time whose settlement (or, after a storno, restore) is missing, oldest first.
 * `after` cuts the sweep at thirty days; the attention list and the order page leave it out, so nothing drops off
 * silently.
 */
export async function pendingWebshopStock(
  database: typeof prisma,
  input: PendingWebshopStockInput,
): Promise<PendingWebshopStock[]> {
  const from =
    input.after && input.after > input.since ? input.after : input.since;
  const storno = {
    documentType: "STORNO" as const,
    status: "ISSUED" as const,
  };
  const invoices = await database.invoice.findMany({
    where: {
      sourceType: "WEBSHOP_ORDER",
      sourceId: input.orderIds ? { in: [...input.orderIds] } : { not: null },
      documentType: { in: [...MOVING] },
      status: "ISSUED",
      // by the day it was ISSUED, not by its row: a draft made before the start and issued after it counts
      issueDate: { gte: webshopStockSinceDay(input.since) },
      lines: { some: { productId: { not: null } } },
      // the cut runs from the issue, and for a storno'd invoice from the storno: an old invoice can be storno'd today
      OR: [
        {
          issueDate: { gte: webshopStockSinceDay(from) },
          correctionInvoices: { none: storno },
        },
        {
          correctionInvoices: { some: { ...storno, createdAt: { gte: from } } },
        },
      ],
    },
    select: {
      id: true,
      sourceId: true,
      invoiceNumber: true,
      updatedAt: true,
      correctionInvoices: {
        where: storno,
        select: { createdAt: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  if (!invoices.length) return [];
  const marks = await database.auditLog.findMany({
    where: {
      entityType: "Invoice",
      entityId: { in: invoices.map((row) => row.id) },
      action: { in: Object.values(WEBSHOP_STOCK_AUDIT) },
    },
    select: { entityId: true, action: true },
  });
  const done = new Set(marks.map((row) => `${row.entityId}|${row.action}`));
  return invoices
    .flatMap((row) => {
      const stornoed = row.correctionInvoices[0];
      const missing = stornoed ? ("restore" as const) : ("settle" as const);
      const action = WEBSHOP_STOCK_AUDIT[stornoed ? "restored" : "settled"];
      return done.has(`${row.id}|${action}`)
        ? []
        : [
            {
              id: row.id,
              orderId: row.sourceId!,
              invoiceNumber: row.invoiceNumber,
              since: stornoed?.createdAt ?? row.updatedAt,
              missing,
            },
          ];
    })
    .slice(0, input.limit);
}
