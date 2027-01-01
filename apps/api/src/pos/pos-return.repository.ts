import { ConflictException, Injectable } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import type {
  PosPaymentMethod,
  PosReturnBack,
  PosReturnListResponse,
  PosReturnLoyaltyReason,
  PosReturnView,
} from "@acropora/types";

import { generateCode } from "../common/code-generator.util.js";
import { postInventoryMovement } from "../common/inventory-movement-writer.js";
import {
  resolvePackageStock,
  withPackageFacts,
} from "../common/package-stock.js";
import { isPrismaUniqueConstraintViolation } from "../common/prisma-error.util.js";
import { parseUnasPackageComponents } from "../common/unas-package-product.util.js";
import { retryOnTakenCode } from "../common/unique-code.util.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { isUnasMasteredVariant } from "../products/catalog-authority.js";
import type { PosSaleListQueryDto } from "./dto/pos-sale-list-query.dto.js";
import {
  planPosReturn,
  returnedMoney,
  shownRefusal,
  type EarlierReturn,
  type ReturnRedemption,
  type ReturnRequestLine,
  type ReturnSale,
  type VariantQuantity,
} from "./pos-return.rules.js";

/**
 * The `referenceType` of the movement a return posts. NOT `SalesOrder`: the UNAS order audit looks for an order behind every
 * `RETURN_IN` with that reference, and counts it into the order's booked quantity.
 */
export const POS_RETURN_REFERENCE_TYPE = "PosReturn";

const VIEW_INCLUDE = {
  salesOrder: { select: { orderNumber: true } },
  performedBy: { select: { displayName: true } },
  lines: {
    orderBy: { salesOrderLineId: "asc" },
    include: {
      salesOrderLine: { select: { sku: true, description: true, unit: true } },
    },
  },
} satisfies Prisma.PosReturnInclude;

type ReturnRow = Prisma.PosReturnGetPayload<{ include: typeof VIEW_INCLUDE }>;

const toView = (row: ReturnRow): PosReturnView => ({
  id: row.id,
  number: row.number,
  saleId: row.salesOrderId,
  orderNumber: row.salesOrder.orderNumber,
  refundMethod: row.refundMethod,
  totalGross: row.totalGross.toFixed(0),
  refundGross: returnedMoney(row).toFixed(0),
  loyalty: row.loyaltyState
    ? {
        points: row.loyaltyPoints,
        gross: row.loyaltyHuf.toFixed(0),
        state: row.loyaltyState,
        reason: row.loyaltyReason as PosReturnLoyaltyReason | null,
      }
    : null,
  note: row.note,
  performedByName: row.performedBy.displayName,
  occurredAt: row.occurredAt.toISOString(),
  lines: row.lines.map((line) => ({
    lineId: line.salesOrderLineId,
    sku: line.salesOrderLine.sku,
    productName: line.salesOrderLine.description,
    quantity: line.quantity.toString(),
    unit: line.salesOrderLine.unit,
    gross: line.gross.toFixed(0),
    restock: line.restock,
  })),
});

const SALE_SELECT = {
  id: true,
  orderNumber: true,
  channel: true,
  status: true,
  warehouseId: true,
  discountPercent: true,
  totalGross: true,
  loyaltyRedeemedPoints: true,
  loyaltyRedeemedHuf: true,
  posLoyaltyRedemption: {
    select: {
      ledger: true,
      state: true,
      points: true,
      pointValueHuf: true,
      medusaCustomerId: true,
    },
  },
  lines: {
    orderBy: { id: "asc" },
    select: {
      id: true,
      variantId: true,
      description: true,
      quantity: true,
      unit: true,
      lineGross: true,
      posStock: { select: { variantId: true, quantity: true, unit: true } },
      variant: {
        select: {
          product: {
            select: {
              stockTracked: true,
              unasSnapshot: {
                select: { isPackageProduct: true, packageComponents: true },
              },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.SalesOrderSelect;

/** The sale and everything already returned from it, as the rules read them. */
export interface PosReturnFacts {
  id: string;
  channel: string;
  status: string;
  loyaltyRedeemedPoints: number | null;
  loyaltyRedeemedHuf: Prisma.Decimal | null;
  /** The warehouse the sale's movement took the goods from; `null` when it moved nothing. */
  movementWarehouseId: string | null;
  sale: ReturnSale;
  earlier: EarlierReturn[];
}

export interface CreatePosReturnParams {
  saleId: string;
  requestKey: string;
  actorUserId: string;
  refundMethod: PosPaymentMethod;
  note: string | null;
  lines: readonly ReturnRequestLine[];
  /** What the till's screen said goes back (`shownRefusal`). */
  shown?: PosReturnBack;
  /** The service's refusal, asked again under the lock. */
  refusal: (facts: PosReturnFacts) => string | null;
}

@Injectable()
export class PosReturnRepository extends Repository {
  constructor() {
    super(prisma);
  }

  facts(saleId: string): Promise<PosReturnFacts | null> {
    return this.load(prisma, saleId);
  }

  private async load(
    db: Prisma.TransactionClient,
    saleId: string,
  ): Promise<PosReturnFacts | null> {
    const order = await db.salesOrder.findUnique({
      where: { id: saleId },
      select: SALE_SELECT,
    });
    if (!order) return null;
    const movements = await db.stockMovement.findMany({
      where: { referenceType: "SalesOrder", referenceId: saleId, type: "SALE" },
      select: {
        sourceWarehouseId: true,
        lines: { select: { variantId: true, quantity: true, unit: true } },
      },
    });
    const earlier = await db.posReturn.findMany({
      where: { salesOrderId: saleId },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      select: {
        loyaltyPoints: true,
        lines: {
          select: { salesOrderLineId: true, quantity: true, gross: true },
        },
        stock: {
          select: {
            variantId: true,
            quantity: true,
            unit: true,
            returnLine: { select: { salesOrderLineId: true } },
          },
        },
      },
    });

    const bundles = await this.bundlesToday(db, order.lines);
    return {
      id: order.id,
      channel: order.channel,
      status: order.status,
      loyaltyRedeemedPoints: order.loyaltyRedeemedPoints,
      loyaltyRedeemedHuf: order.loyaltyRedeemedHuf,
      movementWarehouseId:
        movements.find((movement) => movement.sourceWarehouseId)
          ?.sourceWarehouseId ?? null,
      sale: {
        orderNumber: order.orderNumber,
        discountPercent: order.discountPercent,
        totalGross: order.totalGross,
        lines: order.lines.map((line) => ({
          id: line.id,
          variantId: line.variantId,
          description: line.description,
          quantity: line.quantity,
          unit: line.unit,
          lineGross: line.lineGross,
          stock: line.posStock,
          product: line.variant
            ? {
                bundle: bundles.get(line.id) ?? null,
                stockTracked: line.variant.product.stockTracked,
              }
            : null,
        })),
        movement: movements.flatMap((movement) => movement.lines),
        redemption: order.loyaltyRedeemedHuf?.gt(0)
          ? (order.posLoyaltyRedemption satisfies ReturnRedemption | null)
          : null,
      },
      earlier: earlier.map((row) => ({
        lines: row.lines.map((line) => ({
          saleLineId: line.salesOrderLineId,
          quantity: line.quantity,
          gross: line.gross,
        })),
        stock: row.stock.map((part) => ({
          variantId: part.variantId,
          quantity: part.quantity,
          unit: part.unit,
          saleLineId: part.returnLine?.salesOrderLineId ?? null,
        })),
        loyaltyPoints: row.loyaltyPoints,
      })),
    };
  }

  /** What each bundle line's product moves TODAY, by the shared resolver; only a sale without its own stock record needs it. */
  private async bundlesToday(
    db: Prisma.TransactionClient,
    lines: Prisma.SalesOrderGetPayload<{
      select: typeof SALE_SELECT;
    }>["lines"],
  ): Promise<Map<string, readonly VariantQuantity[] | "unresolved">> {
    if (lines.some((line) => line.posStock.length > 0)) return new Map();
    const bundleLines = lines.flatMap((line) => {
      const snapshot = line.variant?.product.unasSnapshot;
      return snapshot?.isPackageProduct
        ? [{ id: line.id, components: snapshot.packageComponents }]
        : [];
    });
    if (bundleLines.length === 0) return new Map();
    const skus = [
      ...new Set(
        bundleLines.flatMap((line) =>
          parseUnasPackageComponents(line.components).map((part) => part.sku),
        ),
      ),
    ];
    const variants = await db.productVariant.findMany({
      where: { sku: { in: skus }, isActive: true },
      select: {
        id: true,
        sku: true,
        unit: true,
        product: {
          select: {
            catalogAuthority: true,
            stockTracked: true,
            type: true,
            unasSnapshot: { select: { isPackageProduct: true } },
          },
        },
      },
    });
    const bySku = new Map(
      variants.map((variant) => [variant.sku, withPackageFacts(variant)]),
    );
    return new Map(
      bundleLines.map((line) => {
        const stock = resolvePackageStock(line.components, bySku);
        return [
          line.id,
          stock.kind === "unresolved"
            ? "unresolved"
            : stock.parts.map((part) => ({
                variantId: part.variant.id,
                quantity: part.quantityPerSale,
                unit: part.variant.unit,
              })),
        ];
      }),
    );
  }

  /**
   * ONE RETURN AT A TIME PER SALE: the earlier returns are read, the plan is made and the record is written in one transaction, under
   * the sale's lock, so two tills together cannot take back more than was sold. The same key gives the first record back.
   */
  async create(params: CreatePosReturnParams): Promise<PosReturnView> {
    // idempotent, and outside the transaction as everywhere else
    const mainWarehouse = await ensureMainWarehouse(prisma);
    const lockKey = `pos-return:${params.saleId}`;
    try {
      return await retryOnTakenCode(
        { field: ["number", "movementNumber"] },
        () =>
          prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
            const known = await tx.posReturn.findUnique({
              where: { requestKey: params.requestKey },
              include: VIEW_INCLUDE,
            });
            if (known) return toView(sameRequest(known, params));

            const facts = await this.load(tx, params.saleId);
            if (!facts) throw new ConflictException("Az eladás nem található.");
            const refusal = params.refusal(facts);
            if (refusal) throw new ConflictException(refusal);
            const plan = planPosReturn({
              sale: facts.sale,
              earlier: facts.earlier,
              request: params.lines,
            });
            if (!plan.ok) throw new ConflictException(plan.error);
            // after the stored return: the same request sent again shows what was true before it was recorded
            const other = shownRefusal(facts.sale, plan.back, params.shown);
            if (other) throw new ConflictException(other);

            const now = new Date();
            const record = await tx.posReturn.create({
              data: {
                number: generateCode("VISSZ"),
                requestKey: params.requestKey,
                salesOrderId: facts.id,
                performedById: params.actorUserId,
                occurredAt: now,
                refundMethod: params.refundMethod,
                totalGross: plan.totalGross,
                ...(plan.back.points > 0
                  ? {
                      loyaltyPoints: plan.back.points,
                      loyaltyHuf: plan.totalGross - plan.back.money,
                      loyaltyState: "PENDING" as const,
                    }
                  : {}),
                note: params.note,
                lines: {
                  create: plan.lines.map((line) => ({
                    salesOrderLineId: line.saleLineId,
                    quantity: line.quantity,
                    gross: line.gross,
                    restock: line.restock,
                  })),
                },
              },
              include: VIEW_INCLUDE,
            });
            const returnLineId = new Map(
              record.lines.map((line) => [line.salesOrderLineId, line.id]),
            );
            const accounted = [
              ...plan.lines.flatMap((line) =>
                line.stock.map((part) => ({
                  ...part,
                  returnLineId: returnLineId.get(line.saleLineId) ?? null,
                  restocked: line.restock,
                })),
              ),
              ...plan.unassignedStock.map((part) => ({
                ...part,
                returnLineId: null,
                restocked: true,
              })),
            ];
            if (accounted.length > 0)
              await tx.posReturnStock.createMany({
                data: accounted.map((part) => ({
                  returnId: record.id,
                  returnLineId: part.returnLineId,
                  variantId: part.variantId,
                  quantity: part.quantity,
                  unit: part.unit,
                  restocked: part.restocked,
                })),
              });

            await this.restock(
              tx,
              record,
              facts.movementWarehouseId ?? mainWarehouse.id,
              accounted.filter((part) => part.restocked),
              params.actorUserId,
            );
            return toView(record);
          }),
      );
    } catch (error) {
      // the same key at the same moment on ANOTHER sale: the lock is per sale, the unique column catches it
      if (isPrismaUniqueConstraintViolation(error, "requestKey"))
        throw new ConflictException(OTHER_REQUEST);
      throw error;
    }
  }

  private async restock(
    tx: Prisma.TransactionClient,
    record: { id: string; number: string; occurredAt: Date },
    warehouseId: string,
    parts: readonly VariantQuantity[],
    actorUserId: string,
  ): Promise<void> {
    if (parts.length === 0) return;
    const quantities = new Map<string, VariantQuantity>();
    for (const part of parts) {
      const existing = quantities.get(part.variantId);
      quantities.set(part.variantId, {
        ...part,
        quantity: existing
          ? existing.quantity.plus(part.quantity)
          : part.quantity,
      });
    }
    // the product's master is read NOW, not taken from the sale: after the takeover no number goes to the old shop
    const variants = await tx.productVariant.findMany({
      where: { id: { in: [...quantities.keys()] } },
      select: {
        id: true,
        sku: true,
        product: { select: { catalogAuthority: true } },
      },
    });
    await postInventoryMovement(tx, {
      idempotencyKey: `POS_RETURN:${record.id}`,
      movementNumber: generateCode("VISM"),
      type: "RETURN_IN",
      warehouseId,
      referenceType: POS_RETURN_REFERENCE_TYPE,
      referenceId: record.id,
      performedById: actorUserId,
      occurredAt: record.occurredAt,
      note: record.number,
      sourceProcess: "POS_RETURN",
      lines: variants.map((variant) => ({
        variantId: variant.id,
        sku: variant.sku,
        quantityDelta: quantities.get(variant.id)!.quantity,
        unit: quantities.get(variant.id)!.unit,
        syncToUnas: isUnasMasteredVariant(variant),
      })),
    });
  }

  async one(id: string): Promise<PosReturnView> {
    return toView(
      await prisma.posReturn.findUniqueOrThrow({
        where: { id },
        include: VIEW_INCLUDE,
      }),
    );
  }

  async bySale(saleId: string): Promise<PosReturnView[]> {
    const rows = await prisma.posReturn.findMany({
      where: { salesOrderId: saleId },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      include: VIEW_INCLUDE,
    });
    return rows.map(toView);
  }

  async list(query: PosSaleListQueryDto): Promise<PosReturnListResponse> {
    const where: Prisma.PosReturnWhereInput =
      query.createdFrom || query.createdTo
        ? {
            occurredAt: {
              ...(query.createdFrom
                ? { gte: new Date(query.createdFrom) }
                : {}),
              ...(query.createdTo ? { lt: new Date(query.createdTo) } : {}),
            },
          }
        : {};
    const [rows, totalItems] = await Promise.all([
      prisma.posReturn.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: VIEW_INCLUDE,
      }),
      prisma.posReturn.count({ where }),
    ]);
    return {
      items: rows.map(toView),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }
}

const OTHER_REQUEST =
  "Ezzel a kulccsal már rögzítettek egy másik visszavételt. Töltsd újra az eladás lapját.";

/** The stored record, when it answers THIS request; a key reused for something else must not look like success. */
function sameRequest(
  known: ReturnRow,
  params: CreatePosReturnParams,
): ReturnRow {
  const same =
    known.salesOrderId === params.saleId &&
    known.refundMethod === params.refundMethod &&
    known.lines.length === params.lines.length &&
    params.lines.every((asked) =>
      known.lines.some(
        (line) =>
          line.salesOrderLineId === asked.lineId &&
          line.restock === asked.restock &&
          line.quantity.eq(asked.quantity),
      ),
    );
  if (!same) throw new ConflictException(OTHER_REQUEST);
  return known;
}
