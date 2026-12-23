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
  /** Settled, but some moved goods were not found on the order's lines: their reservation stands in the shop. */
  unplaced: "billing.webshop_stock.unplaced",
} as const;

export type WebshopStockMark = keyof typeof WEBSHOP_STOCK_AUDIT;

/** An issued webshop invoice whose lines move stock. */
export interface WebshopInvoiceFacts {
  id: string;
  orderId: string;
  userId: string | null;
  storno: { id: string; invoiceNumber: string | null } | null;
  /** The lines of packages with nothing to move (`StockPlan.nothingToMove`): the shop's reservation is settled for them too. */
  nothingToMoveLineIds: string[];
  /** The products whose stock the booking moves, for the lock and the projector's next round. */
  productIds: string[];
}

/** One goods line of the invoice as the shop's order knows it: by SKU. */
export interface WebshopInvoiceGoods {
  sku: string;
  quantity: number;
  /** The shop's reservation of this line is to be settled: its stock moved, or it is a package with nothing to move. */
  moved: boolean;
}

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
      nothingToMoveLineIds: [...planned.nothingToMove],
      productIds: [
        ...new Set([...lineProducts, ...moved.map((row) => row.productId)]),
      ],
    };
  }

  /**
   * Read again after the booking: `moved` comes from the outcome it wrote, plus the packages with nothing to move, which the
   * booking writes as `NOT_STOCKED`.
   */
  async goods(
    invoiceId: string,
    nothingToMoveLineIds: readonly string[] = [],
  ): Promise<WebshopInvoiceGoods[]> {
    const lines = await this.database.invoiceLine.findMany({
      where: { invoiceId, variantId: { not: null } },
      select: {
        id: true,
        variantId: true,
        quantity: true,
        stockOutcome: true,
      },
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
              moved:
                line.stockOutcome === "MOVED" ||
                (line.stockOutcome === "NOT_STOCKED" &&
                  nothingToMoveLineIds.includes(line.id)),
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
      unplaced: actions.has(WEBSHOP_STOCK_AUDIT.unplaced),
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
 * Issued webshop invoices since the start time whose settlement (or, after a storno, restore) is missing, newest first.
 * `after` cuts the sweep at thirty days; the attention list and the order page leave it out, so nothing drops off
 * silently. By the day it was ISSUED, not by its row (a draft made before the start and issued after it counts), and a
 * storno'd one by the storno's time (an old invoice can be storno'd today).
 *
 * THE DATABASE FILTERS WHAT IS DONE, SO THE LIMIT CUTS ONLY WHAT IS MISSING: reading every invoice and asking their marks by
 * a list of ids grows with every sale, and a limit taken from the oldest end lets the invoices that keep failing hide the
 * new ones.
 */
export async function pendingWebshopStock(
  database: Pick<typeof prisma, "$queryRaw">,
  input: PendingWebshopStockInput,
): Promise<PendingWebshopStock[]> {
  if (input.orderIds && !input.orderIds.length) return [];
  const from =
    input.after && input.after > input.since ? input.after : input.since;
  // the columns are timestamps without zone holding UTC: an ISO string cast reads as exactly that
  const at = (date: Date) => Prisma.sql`${date.toISOString()}::timestamp(3)`;
  const orders = input.orderIds
    ? Prisma.sql`AND i."sourceId" IN (${Prisma.join([...input.orderIds])})`
    : Prisma.empty;
  const rows = await database.$queryRaw<
    {
      id: string;
      sourceId: string;
      invoiceNumber: string | null;
      updatedAt: Date;
      stornoAt: Date | null;
    }[]
  >(Prisma.sql`
    SELECT i."id", i."sourceId", i."invoiceNumber", i."updatedAt", s."createdAt" AS "stornoAt"
    FROM "Invoice" i
    LEFT JOIN "Invoice" s
      ON s."referencedInvoiceId" = i."id" AND s."documentType" = 'STORNO' AND s."status" = 'ISSUED'
    WHERE i."sourceType" = 'WEBSHOP_ORDER' AND i."sourceId" IS NOT NULL
      AND i."documentType" IN ('INVOICE', 'FINAL_INVOICE') AND i."status" = 'ISSUED'
      AND i."issueDate" >= ${at(webshopStockSinceDay(input.since))}
      AND EXISTS (SELECT 1 FROM "InvoiceLine" l WHERE l."invoiceId" = i."id" AND l."productId" IS NOT NULL)
      AND (
        (s."id" IS NULL AND i."issueDate" >= ${at(webshopStockSinceDay(from))})
        OR s."createdAt" >= ${at(from)}
      )
      -- cancelled on the Számlázz.hu site only: a void invoice is not settled late
      AND NOT (s."id" IS NULL AND EXISTS (
        SELECT 1 FROM "ExternalBillingDocument" e
        WHERE e."documentNumber" = i."invoiceNumber" AND e."cancelled"
      ))
      AND NOT EXISTS (
        SELECT 1 FROM "AuditLog" a
        WHERE a."entityType" = 'Invoice' AND a."entityId" = i."id"
          AND a."action" = CASE WHEN s."id" IS NULL THEN ${WEBSHOP_STOCK_AUDIT.settled} ELSE ${WEBSHOP_STOCK_AUDIT.restored} END
      )
      ${orders}
    ORDER BY COALESCE(s."createdAt", i."updatedAt") DESC, i."id"
    LIMIT ${input.limit}
  `);
  return rows.map((row) => ({
    id: row.id,
    orderId: row.sourceId,
    invoiceNumber: row.invoiceNumber,
    since: row.stornoAt ?? row.updatedAt,
    missing: row.stornoAt ? ("restore" as const) : ("settle" as const),
  }));
}

export interface UnplacedWebshopStock {
  id: string;
  orderId: string;
  invoiceNumber: string | null;
  skus: string[];
  /** When the settlement found it. */
  at: Date;
}

/** Settlements since `since` that could not place some moved goods on the order; a storno'd invoice no longer counts. */
export async function unplacedWebshopStock(
  database: Pick<typeof prisma, "auditLog" | "invoice">,
  input: { since: Date; orderIds?: readonly string[] },
): Promise<UnplacedWebshopStock[]> {
  // the orders' invoices first, so the newest fifty marks of all orders cannot push the asked order's mark out
  const own = input.orderIds
    ? (
        await database.invoice.findMany({
          where: {
            sourceType: "WEBSHOP_ORDER",
            sourceId: { in: [...input.orderIds] },
          },
          select: { id: true },
        })
      ).map((row) => row.id)
    : undefined;
  if (own && !own.length) return [];
  const marks = await database.auditLog.findMany({
    where: {
      action: WEBSHOP_STOCK_AUDIT.unplaced,
      entityType: "Invoice",
      ...(own ? { entityId: { in: own } } : {}),
      createdAt: { gte: input.since },
    },
    select: { entityId: true, createdAt: true, metadata: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  if (!marks.length) return [];
  const invoices = await database.invoice.findMany({
    where: {
      id: { in: marks.flatMap((mark) => mark.entityId ?? []) },
      sourceType: "WEBSHOP_ORDER",
      sourceId: { not: null },
      correctionInvoices: {
        none: { documentType: "STORNO", status: "ISSUED" },
      },
    },
    select: { id: true, sourceId: true, invoiceNumber: true },
  });
  const byId = new Map(invoices.map((row) => [row.id, row]));
  return marks.flatMap((mark) => {
    const invoice = mark.entityId ? byId.get(mark.entityId) : undefined;
    if (!invoice?.sourceId) return [];
    const skus = (mark.metadata as { skus?: unknown } | null)?.skus;
    return [
      {
        id: invoice.id,
        orderId: invoice.sourceId,
        invoiceNumber: invoice.invoiceNumber,
        skus: Array.isArray(skus) ? skus.map(String) : [],
        at: mark.createdAt,
      },
    ];
  });
}
