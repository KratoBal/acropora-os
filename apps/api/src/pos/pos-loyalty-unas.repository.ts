import { Injectable } from "@nestjs/common";

import { isSaleActive } from "../integrations/medusa/medusa-price-source.js";
import { isOwnSaleActive } from "../products/own-sale.js";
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

  /**
   * A MOST AKCIÓS VÁLTOZATOK az eladás tételei közül (a UNAS szabálya: akciós termék után nem jár pont). Akciós, ha a változat SAJÁT
   * akciója fut (`isOwnSaleActive`) VAGY a termék UNAS-tükrében fut akció (`isSaleActive`): kétség esetén nem jár pont, mert egy
   * elmaradt pont pótolható, egy jogtalanul jóváírt a vevőé.
   */
  async variantsOnSale(variantIds: readonly string[], now: Date): Promise<Set<string>> {
    const ids = [...new Set(variantIds)];
    if (ids.length === 0) return new Set();
    const variants = await prisma.productVariant.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        productId: true,
        sellingSaleGrossPrice: true,
        sellingSaleStartsAt: true,
        sellingSaleEndsAt: true,
      },
    });
    const mirrors = await prisma.unasProductSnapshot.findMany({
      where: { productId: { in: variants.map((variant) => variant.productId) } },
      select: {
        productId: true,
        grossPrice: true,
        currency: true,
        saleGrossPrice: true,
        saleStartsAt: true,
        saleEndsAt: true,
      },
    });
    const mirrorByProduct = new Map(mirrors.map((row) => [row.productId, row]));
    return new Set(
      variants
        .filter((variant) => {
          const mirror = mirrorByProduct.get(variant.productId);
          return isOwnSaleActive(variant, now) || (mirror ? isSaleActive(mirror, now) : false);
        })
        .map((variant) => variant.id),
    );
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
