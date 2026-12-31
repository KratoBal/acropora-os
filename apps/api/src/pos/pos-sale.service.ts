import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import {
  POS_MANUAL_LINE_SKU,
  POS_MANUAL_VAT_RATES,
  type CreatePosSaleInput,
  type PosPaymentSummaryResponse,
  type PosSaleDetail,
  type PosSaleListResponse,
  type PosSaleResult,
} from "@acropora/types";

import { withUniqueCode } from "../common/unique-code.util.js";
import {
  POS_LOYALTY_ACCRUAL_TIMEOUT_MS,
  PosLoyaltyService,
} from "./pos-loyalty.service.js";
import type { PosPaymentSummaryQueryDto } from "./dto/pos-payment-summary-query.dto.js";
import {
  PosLoyaltyUnasService,
  type PosLoyaltyUnasView,
} from "./pos-loyalty-unas.service.js";
import { budapestDay, daysBetween } from "./pos-payment-summary.js";
import { PosLoyaltyUnasRedemptionService } from "./pos-loyalty-unas-redemption.service.js";
import type { PosSaleListQueryDto } from "./dto/pos-sale-list-query.dto.js";
import { isSameSale } from "./pos-request-repeat.js";
import {
  PosLoyaltyRedemptionService,
  type PosRedemptionReservation,
} from "./pos-loyalty-redemption.service.js";
import {
  PosSaleRepository,
  type CreatePosSaleLine,
} from "./pos-sale.repository.js";

@Injectable()
export class PosSaleService {
  // No UnasApiClient/UnasAuthService dependency anymore - the synchronous
  // per-line UNAS push that used to happen here has been removed entirely.
  // Local stock is written (via the shared postInventoryMovement primitive,
  // see pos-sale.repository.ts) in the same DB transaction as the SalesOrder
  // itself, and a UnasStockSyncOutbox row is created alongside it; the
  // actual UNAS publish happens later, out of band, in
  // unas-stock-sync-outbox.service.ts. This means checkout can no longer
  // fail or block because UNAS is slow or unreachable - a UNAS outage never
  // fails an already safely-booked local sale.
  private readonly logger = new Logger(PosSaleService.name);

  /**
   * A JÓVÁÍRÁS HÍVÁSÁNAK IDŐKORLÁTJA (barracuda, #3152): a jóváírás az eladás válasza ELŐTT fut, ezért egy lassú vagy lógó webshop a pénztár
   * válaszát is késleltetné. Ennyi idő után az eladás válasza PENDING-et mond, és megy tovább: a sor megvan, az ütemező pótolja (a főkönyvi
   * hivatkozás egyedi, tehát a még futó első kísérlet és a későbbi újrapróba együtt sem ír kétszer).
   */
  private loyaltyTimeoutMs = POS_LOYALTY_ACCRUAL_TIMEOUT_MS;

  /**
   * A hűségpont (e295215d, 3. szelet) az eladás UTÁN jön, és nem kötelező függőség: a meglévő tesztek, amik csak a tárat adják át,
   * változatlanok. Hiba a pontból soha nem visz el eladást (lásd `accrueLoyalty`).
   */
  constructor(
    private readonly sales: PosSaleRepository,
    @Optional() private readonly loyalty?: PosLoyaltyService,
    @Optional() private readonly redemption?: PosLoyaltyRedemptionService,
    // the store points on the UNAS balance (c6607f50); by token, like the others would need to be if their type were narrowed
    @Optional()
    @Inject(PosLoyaltyUnasService)
    private readonly unas?: Pick<
      PosLoyaltyUnasService,
      "config" | "accrueForSaleLines"
    >,
    // the store redemption from the shared UNAS balance (e295215d); by token, as the UNAS accrual above
    @Optional()
    @Inject(PosLoyaltyUnasRedemptionService)
    private readonly unasRedemption?: Pick<
      PosLoyaltyUnasRedemptionService,
      "reserve" | "release"
    >,
  ) {}

  /** The UNAS row as the till reads it: DONE is ACCRUED; SKIPPED, DIVERGED and DRY_RUN carry their reason. */
  private static unasLoyalty(
    row: PosLoyaltyUnasView,
  ): NonNullable<PosSaleResult["loyalty"]> {
    return {
      state: row.state === "DONE" ? "ACCRUED" : row.state,
      points: row.points,
      reason:
        row.state === "DONE" || row.state === "PENDING"
          ? null
          : (row.reason as NonNullable<PosSaleResult["loyalty"]>["reason"]),
    };
  }

  /** The share of the sale paid in money, not in points: 1 without a redemption, 0 when points paid it all. */
  static paidShare(
    totalGross: Prisma.Decimal.Value,
    redeemedHuf: number,
  ): Prisma.Decimal {
    const total = new Prisma.Decimal(totalGross);
    if (redeemedHuf <= 0 || total.lte(0)) return new Prisma.Decimal(1);
    const paid = total.minus(redeemedHuf);
    return paid.lte(0) ? new Prisma.Decimal(0) : paid.dividedBy(total);
  }

  /** A vevőhöz rögzített eladás pontja; egy váratlan hiba naplóba megy, az eladás attól kész. */
  private async accrueLoyalty(
    detail: PosSaleDetail,
    customerId: string | null | undefined,
    redeemedHuf = 0,
  ): Promise<PosSaleResult["loyalty"]> {
    if (!customerId) return undefined;
    const unas = this.unas?.config.enabled ? this.unas : null;
    if (!unas && !this.loyalty) return undefined;
    try {
      const attempt = unas
        ? unas
            .accrueForSaleLines({
              id: detail.id,
              orderNumber: detail.orderNumber,
              customerId,
              lines: detail.lines.map((line) => ({
                variantId: line.variantId,
                lineGross: line.lineGross,
              })),
              orderDiscountPercent: detail.discountPercent,
              // the part paid with points earns none (as on the Medusa path below): the basis shrinks by the paid share
              paidShare: PosSaleService.paidShare(
                detail.totalGross,
                redeemedHuf,
              ),
            })
            .then((row) => (row ? PosSaleService.unasLoyalty(row) : undefined))
        : this.loyalty!.accrueForSale({
            id: detail.id,
            orderNumber: detail.orderNumber,
            customerId,
            // a pontra fizetett rész nem gyűjt: az alap a ténylegesen fizetett összeg
            totalGross: new Prisma.Decimal(detail.totalGross)
              .minus(redeemedHuf)
              .toString(),
          });
      // a versenyben vesztes kísérlet hibája sem lehet kezeletlen
      attempt.catch(() => undefined);
      let timer: NodeJS.Timeout | undefined;
      const slow = new Promise<"slow">((resolve) => {
        timer = setTimeout(() => resolve("slow"), this.loyaltyTimeoutMs);
        timer.unref();
      });
      try {
        const winner = await Promise.race([attempt, slow]);
        if (winner !== "slow") return winner;
      } finally {
        if (timer) clearTimeout(timer);
      }
      this.logger.warn(
        `POS hűségpont: a webshop lassú (${detail.orderNumber}), a jóváírás később megy át`,
      );
      return { state: "PENDING", points: 0, reason: null };
    } catch (error) {
      this.logger.warn(
        `POS hűségpont: a jóváírás sora nem készült el (${detail.orderNumber}): ${error instanceof Error ? error.name : "hiba"}`,
      );
      return undefined;
    }
  }

  /** A kassza pontbeváltása: nincs kérés, nincs teendő; kérés vevő nélkül vagy kikapcsolt szolgáltatásnál hiba (az eladás nem indul). */
  private async reserveRedemption(
    input: CreatePosSaleInput,
    totalGross: Prisma.Decimal,
  ): Promise<(PosRedemptionReservation & { release(): Promise<void> }) | null> {
    if (!input.loyaltyRedeem) return null;
    if (!input.customerId)
      throw new BadRequestException("Pontbeváltáshoz vevő kell.");
    const request = {
      customerId: input.customerId,
      key: input.loyaltyRedeem.key,
      points: input.loyaltyRedeem.points,
      payableGross: totalGross.toNumber(),
    };
    // THE SHARED BALANCE IS THE UNAS'S (c6607f50): where the store points go there, the redemption takes from there too (e295215d)
    if (this.unas?.config.enabled) {
      const unas = this.unasRedemption;
      if (!unas)
        throw new BadRequestException("A bolti pontbeváltás nem érhető el.");
      const reserved = await unas.reserve(request);
      return { ...reserved, release: () => unas.release(reserved.id) };
    }
    const medusa = this.redemption;
    if (!medusa)
      throw new BadRequestException("A bolti pontbeváltás nem érhető el.");
    const reserved = await medusa.reserve(request);
    return { ...reserved, release: () => medusa.release(reserved.id) };
  }

  list(query: PosSaleListQueryDto): Promise<PosSaleListResponse> {
    return this.sales.list(query);
  }

  /** Longest range one summary call answers (about three months). */
  static readonly SUMMARY_MAX_DAYS = 93;

  /** The Budapest days a summary query asks for (both default to today), checked; the internal-use summary uses it too. */
  static summaryRange(
    query: PosPaymentSummaryQueryDto,
    now: Date = new Date(),
  ): { from: string; to: string } {
    const today = budapestDay(now);
    const to = query.to ?? today;
    const from = query.from ?? to;
    for (const day of [from, to]) {
      // `2026-02-31` matches the DTO pattern but is not a day.
      if (new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
        throw new BadRequestException("Érvénytelen dátum.");
      }
    }
    if (from > to) {
      throw new BadRequestException("A kezdő nap nem lehet a záró nap után.");
    }
    if (daysBetween(from, to).length > PosSaleService.SUMMARY_MAX_DAYS) {
      throw new BadRequestException(
        `Legfeljebb ${PosSaleService.SUMMARY_MAX_DAYS} nap kérdezhető le egyszerre.`,
      );
    }
    return { from, to };
  }

  paymentSummary(
    query: PosPaymentSummaryQueryDto,
    now: Date = new Date(),
  ): Promise<PosPaymentSummaryResponse> {
    const { from, to } = PosSaleService.summaryRange(query, now);
    return this.sales.paymentSummary(from, to);
  }

  async getDetail(id: string): Promise<PosSaleDetail> {
    const detail = await this.sales.findById(id);
    if (!detail) throw new NotFoundException("Az eladás nem található.");
    return detail;
  }

  /**
   * The sale this request has already recorded, or null. The points are asked for again: the accrual has one row per sale, so it is not
   * given twice, and a first attempt that stopped before it is made good. `stockWarnings` is empty: they told of the stock right after
   * the first attempt and are not kept.
   */
  private async recordedSale(
    input: CreatePosSaleInput,
    products: Parameters<typeof isSameSale>[2],
  ): Promise<PosSaleResult | null> {
    if (!input.key) return null;
    const known = await this.sales.findByRequestKey(input.key);
    if (!known) return null;
    const { row, detail } = known;
    if (!isSameSale(row, input, products))
      throw new ConflictException(
        `Ez a kérés már rögzített egy másik eladást (${detail.orderNumber}). Ellenőrizd az eladások között, és rögzítsd újra, ami hiányzik.`,
      );
    const loyalty = await this.accrueLoyalty(
      detail,
      row.customerId,
      row.loyaltyRedeemedHuf?.toNumber() ?? 0,
    );
    return {
      detail,
      stockWarnings: [],
      successCount: detail.lines.length,
      failedCount: 0,
      ...(loyalty ? { loyalty } : {}),
    };
  }

  async createSale(
    input: CreatePosSaleInput,
    actorUserId: string,
  ): Promise<PosSaleResult> {
    if (input.lines.length === 0) {
      throw new BadRequestException(
        "Legalább egy tétel szükséges az eladáshoz.",
      );
    }

    // A KÉZI TÉTEL (hétfői lista M3) nem termék: se összevonás, se készlet.
    // Minden sor pontosan az egyik fajta; a kettő együtt vagy egyik sem hiba.
    for (const line of input.lines) {
      const manual = line.description !== undefined;
      if (manual === (line.variantId !== undefined)) {
        throw new BadRequestException(
          "Egy tétel vagy termék, vagy kézi tétel (megnevezéssel).",
        );
      }
    }

    // Merge duplicate variantId entries defensively; the cart UI shouldn't
    // send the same product as two separate lines, but don't trust the
    // client for something this easy to get right server-side.
    const mergedByVariant = new Map<
      string,
      { quantity: number; unitGross: number; discountPercent: number }
    >();
    for (const line of input.lines) {
      const discountPercent = line.discountPercent ?? 0;
      if (
        !Number.isFinite(discountPercent) ||
        discountPercent < 0 ||
        discountPercent > 100
      ) {
        throw new BadRequestException(
          "A tételkedvezmény 0 és 100% közötti lehet.",
        );
      }
      if (line.variantId === undefined) continue;
      const existing = mergedByVariant.get(line.variantId);
      if (existing) {
        existing.quantity += line.quantity;
        existing.unitGross = line.unitGross;
        existing.discountPercent = discountPercent;
      } else {
        mergedByVariant.set(line.variantId, {
          quantity: line.quantity,
          unitGross: line.unitGross,
          discountPercent,
        });
      }
    }

    const discountPercent = input.discountPercent ?? 0;
    if (
      !Number.isFinite(discountPercent) ||
      discountPercent < 0 ||
      discountPercent > 100
    ) {
      throw new BadRequestException(
        "A végösszegkedvezmény 0 és 100% közötti lehet.",
      );
    }

    /*
      AZ ISMÉTELT KÉRÉS (53db2255): ha az előző válasz elveszett, a pénztár ugyanazzal a kulccsal küldi újra, és a már rögzített eladást
      kapja vissza. A katalógus és a pontbeváltás ELŐTT: egy azóta letiltott termék vagy a már levont pont nem utasíthatja el azt, ami kész.
    */
    const recorded = () => this.recordedSale(input, mergedByVariant);
    const known = await recorded();
    if (known) return known;

    const variantIds = [...mergedByVariant.keys()];
    const { warehouseId, variants } = await this.sales.currentStock(variantIds);

    const preparedLines: CreatePosSaleLine[] = [];
    let totalNet = new Prisma.Decimal(0);
    let totalTax = new Prisma.Decimal(0);
    let totalGross = new Prisma.Decimal(0);

    /** Egy sor összegei, a termékes és a kézi soron ugyanígy. */
    const price = (
      label: string,
      cartLine: {
        quantity: number;
        unitGross: number;
        discountPercent: number;
      },
      taxRate: Prisma.Decimal,
    ) => {
      if (!Number.isFinite(cartLine.quantity) || cartLine.quantity <= 0) {
        throw new BadRequestException(`Érvénytelen mennyiség: ${label}.`);
      }
      if (!Number.isFinite(cartLine.unitGross) || cartLine.unitGross < 0) {
        throw new BadRequestException(`Érvénytelen eladási ár: ${label}.`);
      }
      const quantity = new Prisma.Decimal(cartLine.quantity);
      const unitGross = new Prisma.Decimal(cartLine.unitGross);
      const unitNet = unitGross.dividedBy(taxRate.dividedBy(100).plus(1));
      const lineDiscountPercent = new Prisma.Decimal(cartLine.discountPercent);
      const lineDiscountFactor = new Prisma.Decimal(1).minus(
        lineDiscountPercent.dividedBy(100),
      );
      const lineGross = unitGross.times(quantity).times(lineDiscountFactor);
      const lineNet = unitNet.times(quantity).times(lineDiscountFactor);
      const lineTax = lineGross.minus(lineNet);

      totalNet = totalNet.plus(lineNet);
      totalTax = totalTax.plus(lineTax);
      totalGross = totalGross.plus(lineGross);
      return {
        quantity,
        taxRate,
        unitNet,
        lineGross,
        discountPercent: lineDiscountPercent.isZero()
          ? null
          : lineDiscountPercent,
      };
    };

    // A sorrend a kosáré: a kézi tétel ott áll, ahová felvették, a termék az
    // első előfordulásánál (összevonva).
    const emitted = new Set<string>();
    for (const line of input.lines) {
      if (line.variantId === undefined) {
        const description = (line.description ?? "").trim();
        if (!description) {
          throw new BadRequestException("A kézi tételnek megnevezés kell.");
        }
        const vat = line.vatRatePercent;
        if (
          vat === undefined ||
          !(POS_MANUAL_VAT_RATES as readonly number[]).includes(vat)
        ) {
          throw new BadRequestException(
            `A kézi tétel ÁFA-kulcsa ${POS_MANUAL_VAT_RATES.join(", ")}% lehet: ${description}.`,
          );
        }
        preparedLines.push({
          variantId: null,
          sku: POS_MANUAL_LINE_SKU,
          productName: description,
          unit: "db",
          ...price(
            description,
            {
              quantity: line.quantity,
              unitGross: line.unitGross,
              discountPercent: line.discountPercent ?? 0,
            },
            new Prisma.Decimal(vat),
          ),
          // nincs mögötte termék: se készletmozgás, se UNAS
          syncToUnas: false,
          stockComponents: [],
        });
        continue;
      }
      const variantId = line.variantId;
      if (emitted.has(variantId)) continue;
      emitted.add(variantId);
      const cartLine = mergedByVariant.get(variantId)!;
      const info = variants.get(variantId);
      if (!info) {
        // not found: no such variant, or an inactive Acropora-mastered one (the lookup does not load it, as the search does not)
        throw new BadRequestException(
          `Ismeretlen vagy a pénztárban nem eladható termék: ${variantId}.`,
        );
      }
      // Acropora-gazdájú termék eladható, ha van saját ára és ÁFA-kulcsa (`pos-sellable.ts`); a régi boltba róla nem megy szám (`syncToUnas`)
      if (info.unsellableReason) {
        throw new BadRequestException(
          `A termék a pénztárban nem adható el, ${info.unsellableReason}: ${info.sku}.`,
        );
      }
      if (info.packageUnresolved) {
        throw new BadRequestException(
          `A csomagtermék összetevői nem oldhatók fel biztonságosan: ${info.sku}.`,
        );
      }
      if (info.vatRate === null) {
        throw new BadRequestException(
          `Nincs beállítva ÁFA kulcs ehhez a termékhez: ${info.sku}.`,
        );
      }

      // Nincs itt előre kiszámolt resultingQty/negatív-figyelmeztetés
      // többé: az egyetlen hiteles "mennyi marad" érték a
      // postInventoryMovement zár alatti, a tényleges könyveléskor
      // számított eredménye (l. pos-sale.repository.ts createSale) - egy
      // ilyen, tranzakció ELŐTTI becslés két egyidejű eladás esetén
      // elavulttá válhatna (pl. mindkettő 5-nek látja a készletet, holott
      // az egyik lekönyvelése után már csak 2 van).
      preparedLines.push({
        variantId,
        sku: info.sku,
        productName: info.productName,
        unit: info.unit,
        ...price(info.sku, cartLine, info.vatRate),
        syncToUnas: info.syncToUnas,
        stockComponents: info.stockComponents,
      });
    }

    const orderDiscountPercent = new Prisma.Decimal(discountPercent);
    const orderDiscountFactor = new Prisma.Decimal(1).minus(
      orderDiscountPercent.dividedBy(100),
    );
    totalNet = totalNet.times(orderDiscountFactor);
    totalTax = totalTax.times(orderDiscountFactor);
    totalGross = totalGross.times(orderDiscountFactor);

    // AZ ELADAS SZAMA MOSTANTOL AZ UJRAPROBALT LEZARON BELUL KESZUL. A
    // POS a legnagyobb forgalmu csalad: itt a legvalószinubb, hogy ket eladas
    // ugyanabba a masodpercbe esik es ugyanazt a negyjegyu veget huzza. Eddig a
    // szam a hivas ELOTT keletkezett, tehat egy utkozes csak hibaval vegzodhetett,
    // es az eladonak kellett ujraprobalnia, a vevo elott. Egy mentes-szintu
    // ujraprobalas sem segitett volna rajta: ugyanazt a szamot vitte volna be
    // otször.
    //
    // ES AMIERT NEM A MASIK MEGOLDAST VALASZTOTTUK (a szam kivezeteset a
    // repositoryba, a tranzakcio tulajdonosahoz): az megvaltoztatta volna a
    // `createSale` bemenetet, es elvette volna az EGYETLEN modot, ahogy egy hivo
    // ugyanazt az idempotencia-kulcsot meg egyszer be tudja mutatni -- azzal
    // egyutt a rá allo tesztet is. Ez a burkolat ugyanazt a hibat javitja
    // szerzodes-valtozas nelkul: minden kiserlet friss szammal indul, es a
    // mentes a sajat, teljes tranzakciojat futtatja ujra.
    // A PONTBEVÁLTÁS (4. szelet) az eladás ELŐTT jön, mert a levonás a főkönyvben történik: ha az eladás nem jön létre, a pont visszakerül.
    let reservation: Awaited<ReturnType<typeof this.reserveRedemption>> = null;
    let saved: Awaited<ReturnType<PosSaleRepository["createSale"]>>;
    try {
      reservation = await this.reserveRedemption(input, totalGross);
      saved = await withUniqueCode(
        { prefix: "POS", field: "orderNumber" },
        (orderNumber) =>
          this.sales.createSale({
            orderNumber,
            requestKey: input.key ?? null,
            warehouseId,
            actorUserId,
            paymentMethod: input.paymentMethod,
            customerId: input.customerId ?? null,
            discountPercent: orderDiscountPercent.isZero()
              ? null
              : orderDiscountPercent,
            lines: preparedLines,
            totals: { totalNet, totalTax, totalGross },
            ...(reservation
              ? {
                  loyaltyRedeemed: {
                    redemptionId: reservation.id,
                    points: reservation.points,
                    valueHuf: reservation.valueHuf,
                  },
                }
              : {}),
          }),
      );
    } catch (error) {
      // only a redemption still without a sale is given back, so a twin's recorded one stays
      if (reservation) await reservation.release();
      // the same request may have been recorded meanwhile (the first one was still running when the second came): that is the answer
      const twin = await recorded();
      if (twin) return twin;
      throw error;
    }
    const { detail, stockWarnings } = saved;

    // A SalesOrder és a készletmozgás EGYETLEN tranzakcióban jön létre a
    // repository-ban (postInventoryMovement hívással) - sikeres eladás
    // emiatt sosem létezhet könyvelt készletmozgás nélkül, és fordítva sem.
    // successCount/failedCount innentől mindig a linkelt sorok száma / 0:
    // egy valódi könyvelési hiba a teljes tranzakciót visszagörgeti és
    // kivételt dob, nem egy soronkénti szinkron UNAS-hiba eredménye - lásd
    // docs/INVENTORY-CONSISTENCY.md.
    const loyalty = await this.accrueLoyalty(
      detail,
      input.customerId,
      reservation?.valueHuf ?? 0,
    );
    return {
      detail,
      stockWarnings,
      successCount: preparedLines.length,
      failedCount: 0,
      ...(loyalty ? { loyalty } : {}),
    };
  }
}
