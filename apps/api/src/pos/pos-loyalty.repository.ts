import { Injectable } from "@nestjs/common";
import {
  Prisma,
  prisma,
  type PosLoyaltyAccrual,
  type PosLoyaltyRedemption,
} from "@acropora/database";

import { variantsOnSale } from "./variants-on-sale.js";

/** A vevő keresése vevőszám szerint, és ami a POS-nak kell belőle. */
export interface PosCustomerRow {
  id: string;
  customerNumber: string;
  displayName: string;
  email: string | null;
}

@Injectable()
export class PosLoyaltyRepository {
  /** `variantsOnSale`: the sale items of a receipt earn no points. */
  async variantsOnSale(
    variantIds: readonly string[],
    now: Date,
  ): Promise<Set<string>> {
    return variantsOnSale(variantIds, now);
  }

  /** Egy sor eladásonként: ugyanarra az eladásra újra hívva a meglévőt adja (nem ír felül). */
  async ensureRow(input: {
    salesOrderId: string;
    customerId: string;
    basisGross: Prisma.Decimal.Value;
    leftOutLineIds: string[];
  }): Promise<PosLoyaltyAccrual> {
    return prisma.posLoyaltyAccrual.upsert({
      where: { salesOrderId: input.salesOrderId },
      create: {
        salesOrderId: input.salesOrderId,
        customerId: input.customerId,
        basisGross: new Prisma.Decimal(input.basisGross),
        leftOutLineIds: input.leftOutLineIds,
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

  /** A beváltás sora a kulcs szerint (egy kulcs, egy sor). */
  redemptionByKey(redeemKey: string): Promise<PosLoyaltyRedemption | null> {
    return prisma.posLoyaltyRedemption.findUnique({ where: { redeemKey } });
  }

  /**
   * A kulcs lefoglalása: a sor DEBITED állapotban jön létre, még levonás NÉLKÜL (`entryId` üres) -- előbb a sor, utána a főkönyv, hogy egy
   * megszakadt hívás után is legyen nyoma annak, amit a főkönyvben keresni kell. Az egyedi kulcs ütközése a meglévőt adja vissza.
   */
  async claimRedemption(input: {
    redeemKey: string;
    customerId: string;
    medusaCustomerId: string;
    points: number;
    valueHuf: number;
    pointValueHuf: number;
  }): Promise<{ row: PosLoyaltyRedemption; created: boolean }> {
    try {
      const row = await prisma.posLoyaltyRedemption.create({
        data: { ...input, state: "DEBITED" },
      });
      return { row, created: true };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const row = await prisma.posLoyaltyRedemption.findUnique({
          where: { redeemKey: input.redeemKey },
        });
        if (row) return { row, created: false };
      }
      throw error;
    }
  }

  /**
   * A UNAS-beváltás kulcsa (e295215d): a sor DEBITED-ként jön létre a levonás TERVÉVEL (az egyenleg előtte és utána), MIELŐTT a UNAS-ba
   * írunk, hogy egy megszakadt hívás után is tudjuk, mit kell visszaolvasni. A levonást a `balanceRead` igazolja.
   */
  async claimUnasRedemption(input: {
    redeemKey: string;
    customerId: string;
    unasCustomerId: string;
    points: number;
    valueHuf: number;
    balanceBefore: number;
    balanceAfter: number;
    approval: string;
  }): Promise<{ row: PosLoyaltyRedemption; created: boolean }> {
    try {
      const row = await prisma.posLoyaltyRedemption.create({
        data: { ...input, ledger: "UNAS", pointValueHuf: 1, state: "DEBITED" },
      });
      return { row, created: true };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const row = await prisma.posLoyaltyRedemption.findUnique({
          where: { redeemKey: input.redeemKey },
        });
        if (row) return { row, created: false };
      }
      throw error;
    }
  }

  /**
   * A DIVERGED UNAS-beváltás kézi lezárása (e295215d; barracuda, #432): csak DIVERGED UNAS-sorból, UNDONE-ra, a lezáró nevével és
   * megjegyzésével egy audit-sorban, egy tranzakcióban. `null`: nincs ilyen sor, vagy már nem DIVERGED (egy párhuzamos lezárás nyert).
   */
  async resolveDivergedRedemption(
    id: string,
    userId: string,
    note: string,
  ): Promise<PosLoyaltyRedemption | null> {
    return prisma.$transaction(async (tx) => {
      const before = await tx.posLoyaltyRedemption.findUnique({
        where: { id },
      });
      const { count } = await tx.posLoyaltyRedemption.updateMany({
        where: { id, ledger: "UNAS", state: "DIVERGED" },
        data: { state: "UNDONE", reason: "RESOLVED_BY_HAND", lastError: null },
      });
      if (count !== 1 || !before) return null;
      await tx.auditLog.create({
        data: {
          action: "pos_loyalty_redemption.resolved",
          entityType: "PosLoyaltyRedemption",
          entityId: id,
          userId,
          metadata: {
            previousReason: before.reason,
            points: before.points,
            note,
          },
        },
      });
      return tx.posLoyaltyRedemption.findUnique({ where: { id } });
    });
  }

  findRedemption(id: string): Promise<PosLoyaltyRedemption | null> {
    return prisma.posLoyaltyRedemption.findUnique({ where: { id } });
  }

  updateRedemption(
    id: string,
    data: Prisma.PosLoyaltyRedemptionUpdateInput,
  ): Promise<PosLoyaltyRedemption> {
    return prisma.posLoyaltyRedemption.update({ where: { id }, data });
  }

  /**
   * A visszaírás kijelölése, ATOMIKUSAN: csak a még le nem zárt (DEBITED) sor megy UNDO_PENDING-be, az, amelyiket az eladás tranzakciója
   * már COMPLETED-re tett, NEM. Így a sikertelen második próba nem írhatja vissza az első, sikeres eladás pontjait.
   */
  async claimUndo(id: string): Promise<boolean> {
    const claimed = await prisma.posLoyaltyRedemption.updateMany({
      where: { id, state: "DEBITED", salesOrderId: null },
      data: { state: "UNDO_PENDING" },
    });
    return claimed.count === 1;
  }

  /** A lezáratlan sorok: a régen mozdulatlan DEBITED (összeomlott hívás) és az UNDO_PENDING, a legrégebbi elöl. */
  unfinishedRedemptions(
    before: Date,
    limit: number,
    ledger: "MEDUSA" | "UNAS" = "MEDUSA",
  ): Promise<PosLoyaltyRedemption[]> {
    return prisma.posLoyaltyRedemption.findMany({
      where: {
        ledger,
        state: { in: ["DEBITED", "UNDO_PENDING"] },
        salesOrderId: null,
        updatedAt: { lte: before },
      },
      orderBy: { updatedAt: "asc" },
      take: limit,
    });
  }
}
