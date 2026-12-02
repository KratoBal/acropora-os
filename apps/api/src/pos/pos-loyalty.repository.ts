import { Injectable } from "@nestjs/common";
import { Prisma, prisma, type PosLoyaltyAccrual } from "@acropora/database";

/** A vevő keresése vevőszám szerint, és ami a POS-nak kell belőle. */
export interface PosCustomerRow {
  id: string;
  customerNumber: string;
  displayName: string;
  email: string | null;
}

@Injectable()
export class PosLoyaltyRepository {
  /** Egy sor eladásonként: ugyanarra az eladásra újra hívva a meglévőt adja (nem ír felül). */
  async ensureRow(input: {
    salesOrderId: string;
    customerId: string;
    basisGross: Prisma.Decimal.Value;
  }): Promise<PosLoyaltyAccrual> {
    return prisma.posLoyaltyAccrual.upsert({
      where: { salesOrderId: input.salesOrderId },
      create: {
        salesOrderId: input.salesOrderId,
        customerId: input.customerId,
        basisGross: new Prisma.Decimal(input.basisGross),
        percent: 0,
        points: 0,
        state: "PENDING",
      },
      update: {},
    });
  }

  find(id: string): Promise<PosLoyaltyAccrual | null> {
    return prisma.posLoyaltyAccrual.findUnique({ where: { id } });
  }

  update(
    id: string,
    data: Prisma.PosLoyaltyAccrualUpdateInput,
  ): Promise<PosLoyaltyAccrual> {
    return prisma.posLoyaltyAccrual.update({ where: { id }, data });
  }

  /** Az újrapróbálandók: PENDING, a legutóbbi próbálkozás `before` előtt volt, a legrégebbi elöl. */
  pending(before: Date, limit: number): Promise<PosLoyaltyAccrual[]> {
    return prisma.posLoyaltyAccrual.findMany({
      where: { state: "PENDING", updatedAt: { lte: before } },
      orderBy: { updatedAt: "asc" },
      take: limit,
    });
  }

  /** Vevőszám szerint, kis- és nagybetű nélkül; az összevonásnál megszűnt (archivált) vevő nem találat. */
  customerByNumber(number: string): Promise<PosCustomerRow | null> {
    return prisma.customer.findFirst({
      where: {
        customerNumber: { equals: number, mode: "insensitive" },
        archivedAt: null,
      },
      select: {
        id: true,
        customerNumber: true,
        displayName: true,
        email: true,
      },
    });
  }

  /** A vevő már meglévő webshop-kötése (CustomerExternalAccount, system MEDUSA), ha van. */
  async medusaLink(customerId: string): Promise<string | null> {
    const row = await prisma.customerExternalAccount.findFirst({
      where: { customerId, system: "MEDUSA" },
      select: { externalId: true },
    });
    return row?.externalId ?? null;
  }
}
