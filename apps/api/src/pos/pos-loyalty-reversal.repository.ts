import { Injectable } from "@nestjs/common";
import { Prisma, prisma, type PosLoyaltyReversal } from "@acropora/database";

import {
  RESERVING_REVERSAL_STATES,
  type EarlierReversal,
  type ReversalLine,
} from "./pos-loyalty-reversal.rules.js";

/** Az eladás, ahogy a visszavonás látja: a tételek (darab, bruttó, változat) és a két jóváírás-sor. */
const SALE_SELECT = {
  id: true,
  orderNumber: true,
  customerId: true,
  createdAt: true,
  totalGross: true,
  loyaltyRedeemedHuf: true,
  lines: {
    where: { unasRemovedAt: null },
    select: { id: true, variantId: true, quantity: true, lineGross: true },
    orderBy: { id: "asc" },
  },
  posLoyaltyAccrual: {
    select: {
      state: true,
      points: true,
      leftOutLineIds: true,
      basisGross: true,
      customerId: true,
      medusaCustomerId: true,
    },
  },
  posLoyaltyUnasAccrual: {
    select: {
      state: true,
      points: true,
      leftOutLineIds: true,
      customerId: true,
      unasCustomerId: true,
    },
  },
} satisfies Prisma.SalesOrderSelect;

export type ReversalSale = Prisma.SalesOrderGetPayload<{
  select: typeof SALE_SELECT;
}>;

/** A tárolt tétel-lista (`[{ lineId, quantity }]`) olvasása; ami nem ilyen alakú, kimarad. */
export function storedLines(value: Prisma.JsonValue): ReversalLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const line = item as { lineId?: unknown; quantity?: unknown } | null;
    return line &&
      typeof line.lineId === "string" &&
      typeof line.quantity === "string"
      ? [{ lineId: line.lineId, quantity: line.quantity }]
      : [];
  });
}

export const asEarlier = (row: PosLoyaltyReversal): EarlierReversal => ({
  lines: storedLines(row.lines),
  points: row.points,
});

@Injectable()
export class PosLoyaltyReversalRepository {
  sale(id: string): Promise<ReversalSale | null> {
    return prisma.salesOrder.findUnique({ where: { id }, select: SALE_SELECT });
  }

  async orderNumber(salesOrderId: string): Promise<string | null> {
    const row = await prisma.salesOrder.findUnique({
      where: { id: salesOrderId },
      select: { orderNumber: true },
    });
    return row?.orderNumber ?? null;
  }

  /** How much of each sale line came back at the till, sellable or not. */
  async returnedBySale(saleId: string): Promise<Map<string, Prisma.Decimal>> {
    const rows = await prisma.posReturnLine.groupBy({
      by: ["salesOrderLineId"],
      where: { return: { salesOrderId: saleId } },
      _sum: { quantity: true },
    });
    return new Map(
      rows.map((row) => [
        row.salesOrderLineId,
        row._sum.quantity ?? new Prisma.Decimal(0),
      ]),
    );
  }

  bySale(salesOrderId: string): Promise<PosLoyaltyReversal[]> {
    return prisma.posLoyaltyReversal.findMany({
      where: { salesOrderId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  byKey(requestKey: string): Promise<PosLoyaltyReversal | null> {
    return prisma.posLoyaltyReversal.findUnique({ where: { requestKey } });
  }

  find(id: string): Promise<PosLoyaltyReversal | null> {
    return prisma.posLoyaltyReversal.findUnique({ where: { id } });
  }

  update(
    id: string,
    data: Prisma.PosLoyaltyReversalUpdateInput,
  ): Promise<PosLoyaltyReversal> {
    return prisma.posLoyaltyReversal.update({ where: { id }, data });
  }

  /**
   * EGY ELADÁSRA EGYSZERRE EGY TERVEZÉS: a korábbi visszavonások olvasása, a terv (`plan`) és az új sor EGY tranzakcióban, az eladás
   * zárja alatt (`pg_advisory_xact_lock`). Két párhuzamos kérés (két kassza, egy dupla kattintás más kulccsal) így nem látja ugyanazt a
   * még visszavonható darabot, tehát együtt sem vonnak vissza többet, mint amennyit eladtak. A `plan` hibája (`string`) a hívóé.
   */
  createPlanned(
    salesOrderId: string,
    plan: (
      earlier: EarlierReversal[],
    ) =>
      | Omit<Prisma.PosLoyaltyReversalUncheckedCreateInput, "salesOrderId">
      | string,
  ): Promise<PosLoyaltyReversal | string> {
    const key = `pos-storno:${salesOrderId}`;
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      const earlier = await tx.posLoyaltyReversal.findMany({
        where: { salesOrderId, state: { in: [...RESERVING_REVERSAL_STATES] } },
      });
      const data = plan(earlier.map(asEarlier));
      if (typeof data === "string") return data;
      return tx.posLoyaltyReversal.create({ data: { ...data, salesOrderId } });
    });
  }

  /**
   * EGY VEVŐRE EGYSZERRE EGY LEVONÁS a webshop-úton: két visszavonás (két kassza, vagy egy újrapróbálás és egy új kérés) különben
   * ugyanazt az egyenleget látná az ellenőrzésnél, és együtt nulla alá vinnék. A zár a Postgresé, mint a UNAS-úton
   * (`PosLoyaltyUnasRepository.withCustomerLock`), a webshop-vevő kulcsán; a webshop-hívások alatta futnak.
   */
  withLocalCustomerLock<T>(
    medusaCustomerId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const key = `pos-loyalty-local:${medusaCustomerId}`;
    return prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        return run();
      },
      { maxWait: 60_000, timeout: 180_000 },
    );
  }

  /** Az újrapróbálandók: PENDING, a legutóbbi próba `before` előtt volt, a legrégebbi elöl. */
  pending(before: Date, limit: number): Promise<PosLoyaltyReversal[]> {
    return prisma.posLoyaltyReversal.findMany({
      where: { state: "PENDING", updatedAt: { lte: before } },
      orderBy: { updatedAt: "asc" },
      take: limit,
    });
  }

  /** Ami emberi döntésre vár (nem vont le, vagy nem tudni, mi történt), a legújabb elöl. */
  issues(limit: number) {
    return prisma.posLoyaltyReversal.findMany({
      include: { salesOrder: { select: { orderNumber: true } } },
      where: { state: { in: ["SKIPPED", "DIVERGED"] } },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }
}
