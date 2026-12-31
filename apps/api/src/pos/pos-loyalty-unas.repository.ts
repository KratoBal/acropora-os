import { Injectable } from "@nestjs/common";

import { isSaleActive } from "../integrations/medusa/medusa-price-source.js";
import { isAcroporaMasteredVariant } from "../products/catalog-authority.js";
import { isOwnSaleActive } from "../products/own-sale.js";
import { Prisma, prisma, type PosLoyaltyUnasAccrual } from "@acropora/database";
import { throughLastDay } from "./pos-sellable.js";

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
  diverged(limit: number) {
    return prisma.posLoyaltyUnasAccrual.findMany({
      include: { salesOrder: { select: { orderNumber: true } } },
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
  async variantsOnSale(
    variantIds: readonly string[],
    now: Date,
  ): Promise<Set<string>> {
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
        product: { select: { catalogAuthority: true } },
      },
    });
    const mirrors = await prisma.unasProductSnapshot.findMany({
      where: {
        productId: { in: variants.map((variant) => variant.productId) },
      },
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
          // az átvett termék tükre befagyott: az abban álló (akár vég nélküli) UNAS-akció már nem akció
          const mirror = isAcroporaMasteredVariant(variant)
            ? undefined
            : mirrorByProduct.get(variant.productId);
          return (
            isOwnSaleActive(variant, now) ||
            (mirror ? isSaleActive(throughLastDay(mirror), now) : false)
          );
        })
        .map((variant) => variant.id),
    );
  }

  /**
   * EGY VEVŐRE EGYSZERRE EGY LÁNC (barracuda, #3164): a UNAS abszolút értéket ír, tehát két átfedő jóváírás (egy újrapróbálás és egy
   * új eladás, vagy két kassza) ugyanazt az egyenleget olvasná, és a második írás eltüntetné az első pontját, mindkét sor DONE-nal.
   * A zár a Postgresé (`pg_advisory_xact_lock`, a vevő e-mail-címének kisbetűs kulcsán), tehát több API-példány között is tart; egy
   * tranzakció tartja, a UNAS-hívások alatta futnak (a sor írása a saját kapcsolatán megy, a zárat nem kéri újra). A tranzakció
   * határa 3 perc: a lánc három UNAS-hívás, egyenként 30 mp-es korláttal és a HTTP-réteg újrapróbáival.
   */
  withCustomerLock<T>(email: string, run: () => Promise<T>): Promise<T> {
    const key = `pos-unas:${email.trim().toLowerCase()}`;
    return prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        return run();
      },
      { maxWait: 60_000, timeout: 180_000 },
    );
  }

  /** Az OS vevő e-mail-címe most (a párosítás kulcsa a UNAS-ban). */
  async customerEmail(customerId: string): Promise<string | null> {
    return (await this.customer(customerId))?.email ?? null;
  }

  /** Az OS vevő, ha van: a címe (vágva, üresen `null`). A próbafuttatás ebből tudja, hogy a vevő hiányzik vagy csak a címe. */
  async customer(customerId: string): Promise<{ email: string | null } | null> {
    const row = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { email: true },
    });
    return row ? { email: row.email?.trim() || null } : null;
  }
}
