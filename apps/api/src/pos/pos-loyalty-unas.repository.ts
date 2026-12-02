import { Injectable } from "@nestjs/common";
import { Prisma, prisma, type PosLoyaltyUnasAccrual } from "@acropora/database";

@Injectable()
export class PosLoyaltyUnasRepository {
  /** Egy sor eladásonként: ugyanarra az eladásra újra hívva a meglévőt adja (nem ír felül). */
  ensureRow(input: {
    salesOrderId: string;
    customerId: string;
    basisGross: Prisma.Decimal.Value;
    percent: number;
    points: number;
  }): Promise<PosLoyaltyUnasAccrual> {
    return prisma.posLoyaltyUnasAccrual.upsert({
      where: { salesOrderId: input.salesOrderId },
      create: {
        salesOrderId: input.salesOrderId,
        customerId: input.customerId,
        basisGross: new Prisma.Decimal(input.basisGross),
        percent: input.percent,
        points: input.points,
        state: "PENDING",
      },
      update: {},
    });
  }

  find(id: string): Promise<PosLoyaltyUnasAccrual | null> {
    return prisma.posLoyaltyUnasAccrual.findUnique({ where: { id } });
  }

  bySale(salesOrderId: string): Promise<PosLoyaltyUnasAccrual | null> {
    return prisma.posLoyaltyUnasAccrual.findUnique({ where: { salesOrderId } });
  }

  update(
    id: string,
    data: Prisma.PosLoyaltyUnasAccrualUpdateInput,
  ): Promise<PosLoyaltyUnasAccrual> {
    return prisma.posLoyaltyUnasAccrual.update({ where: { id }, data });
  }

  /** Az újrapróbálandók: PENDING, a legutóbbi próbálkozás `before` előtt volt, a legrégebbi elöl. */
  pending(before: Date, limit: number): Promise<PosLoyaltyUnasAccrual[]> {
    return prisma.posLoyaltyUnasAccrual.findMany({
      where: { state: "PENDING", updatedAt: { lte: before } },
      orderBy: { updatedAt: "asc" },
      take: limit,
    });
  }

  /** Az eltérések, a vezérlőpultnak (a legújabb elöl). */
  diverged(limit: number): Promise<PosLoyaltyUnasAccrual[]> {
    return prisma.posLoyaltyUnasAccrual.findMany({
      where: { OR: [{ state: "DIVERGED" }, { reverseReason: { not: null } }] },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  /** Az OS vevő e-mail-címe most (a párosítás kulcsa a UNAS-ban). */
  async customerEmail(customerId: string): Promise<string | null> {
    const row = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { email: true },
    });
    return row?.email?.trim() || null;
  }
}
