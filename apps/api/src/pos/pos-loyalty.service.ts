import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { PosLoyaltyAccrual, Prisma } from "@acropora/database";
import {
  huLayoutScanCandidate,
  type PosCustomerLookup,
  type PosLoyaltySkipReason,
  type PosSaleLoyalty,
} from "@acropora/types";

import {
  POS_LOYALTY_LINKER,
  POS_LOYALTY_SHOP,
  PosLoyaltyShopError,
  type PosLoyaltyLinker,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";
import { redemptionRulesFrom } from "./pos-loyalty-redemption.service.js";
import {
  LOYALTY_CARD_ENV,
  LOYALTY_CARD_OFF_MESSAGE,
  loyaltyCardOn,
} from "../loyalty-card/loyalty-card.switch.js";
import { PosLoyaltyRepository } from "./pos-loyalty.repository.js";
import {
  leftOutLineIds,
  receiptAccrualBasis,
} from "./pos-loyalty-unas.rules.js";
import { PosLoyaltyUnasService } from "./pos-loyalty-unas.service.js";
import {
  posAccrualPoints,
  posAccrualReason,
  posAccrualReference,
} from "./pos-loyalty.rules.js";

/** A pénztár vevő-mezőjének webshop-része (kötés és egyenleg) ennyi ideig várható: utána a vevő egyenleg nélkül jelenik meg, a keresés nem lassul a webshoppal. */
export const POS_LOYALTY_LOOKUP_TIMEOUT_MS = 3_000;

/** Az eladás válaszát ennyi ideig tartja fel a jóváírás hívása; utána az eladás PENDING-et mond, és az ütemező pótol (barracuda, #3152). */
export const POS_LOYALTY_ACCRUAL_TIMEOUT_MS = 4_000;
/** Ennyi próba után a jóváírás feladja (`GAVE_UP`), és látható marad: 144 kör, tízpercenként, egy nap. */
export const POS_LOYALTY_MAX_ATTEMPTS = 144;
/** Két próba között legalább ennyi idő telik el (az ütemező körénél nem sűrűbb). */
export const POS_LOYALTY_RETRY_AFTER_MS = 10 * 60_000;

/**
 * A VÁRAKOZÁS KORLÁTJA: a `null` jelenti, hogy nem lett meg időre (az eredeti hívás tovább fut, de a hibája nem lehet kezeletlen). Az időzítő
 * a `finally`-ban törlődik, tehát nem marad élő időzítő (nem `unref`-elt: a várakozásnak az eseményhurkot élve kell tartania).
 */
async function withinLimit<T>(
  attempt: Promise<T>,
  ms: number,
): Promise<T | null> {
  attempt.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const slow = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([attempt, slow]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A sor a POS szemével. */
export function loyaltyView(row: PosLoyaltyAccrual): PosSaleLoyalty {
  return {
    state: row.state === "DONE" ? "ACCRUED" : row.state,
    points: row.points,
    reason:
      row.state === "SKIPPED" ? (row.reason as PosSaleLoyalty["reason"]) : null,
  };
}

/** Az átmeneti hiba rövid, személyes adat nélküli szövege a sorba (és a naplóba). */
const describeFailure = (error: unknown): string =>
  error instanceof PosLoyaltyShopError
    ? error.message.slice(0, 200)
    : error instanceof HttpException
      ? `HTTP ${error.getStatus()}`
      : error instanceof Error
        ? error.name
        : "ismeretlen hiba";

/**
 * A BOLTI ELADÁS HŰSÉGPONTJA (e295215d, 3. szelet; Balázs 2026-12-02: a bolti és a webshop pont KÖZÖS egyenleg).
 *
 * AZ ELADÁS SOHA NEM ÁLL MEG A PONTON. A jóváírás az eladás UTÁN fut, és minden hibája egy sor állapota, nem egy kivétel:
 *   - a webshop pontgyűjtése ki van kapcsolva, vagy a pont nem éri el az egyet: `SKIPPED` (ACCRUAL_OFF, BELOW_ONE_POINT);
 *   - a vevőnek nincs e-mail-címe (nincs mihez kötni): `SKIPPED` / NO_EMAIL, a POS kiírja az eladónak;
 *   - a kötés ütközik (másik vevőhöz kötött, két regisztrált): `SKIPPED` / LINK_CONFLICT;
 *   - a webshop nem érhető el: `PENDING`, és az ütemező újrapróbálja (a főkönyvi `reference` egyedi: `pos:<eladás>`, az újraküldés
 *     ugyanazt a sort adja, tehát egy pont sem íródik kétszer).
 * A százalék és a kapcsoló a webshopé (egy beállítás a boltra és a webshopra), a kerekítés lefelé, mint ott.
 */
@Injectable()
export class PosLoyaltyService {
  private readonly logger = new Logger(PosLoyaltyService.name);

  constructor(
    private readonly rows: PosLoyaltyRepository,
    @Inject(POS_LOYALTY_SHOP) private readonly shop: PosLoyaltyShop,
    @Inject(POS_LOYALTY_LINKER) private readonly linker: PosLoyaltyLinker,
    @Optional()
    @Inject(LOYALTY_CARD_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    // by token (a `Pick | null` type leaves Nest only `Object`, and `@Optional()` would inject nothing, silently)
    @Optional()
    @Inject(PosLoyaltyUnasService)
    private readonly unas: Pick<
      PosLoyaltyUnasService,
      "config" | "balanceFor"
    > | null = null,
  ) {}

  /**
   * The loyalty card's switch (`LOYALTY_CARD`, acrobot 65143): off, the POS customer field answers 404, a sale earns no points and
   * writes no row, and the retries do nothing. The sale itself is never stopped by it.
   */
  get enabled(): boolean {
    return loyaltyCardOn(this.environment);
  }

  /** Az eladás pontja: a sor létrehozása és az első próba. A hívó (az eladás) ennek hibájára nem áll meg, de ez maga sem dob. */
  async accrueForSale(sale: {
    id: string;
    orderNumber: string;
    customerId: string;
    /** The money paid: the receipt's total less what points paid. */
    totalGross: string;
    lines: ReadonlyArray<{
      id: string;
      variantId: string | null;
      lineGross: string;
    }>;
    orderDiscountPercent: string | null;
    paidShare: Prisma.Decimal;
  }): Promise<PosSaleLoyalty | undefined> {
    if (!this.enabled) return undefined;
    // the row is written before the shop is asked: a slow shop, or a restart meanwhile, leaves it for the scheduler (barracuda, #3862)
    const row = await this.rows.ensureRow({
      salesOrderId: sale.id,
      customerId: sale.customerId,
      ...(await this.basisOf(sale)),
    });
    return this.attempt(row.id, sale.orderNumber, sale.totalGross);
  }

  /** What earns points: the money paid, without the sale items, which is the webshop's own rule and its setting's default. */
  private async basisOf(
    sale: Parameters<PosLoyaltyService["accrueForSale"]>[0],
  ): Promise<{ basisGross: Prisma.Decimal.Value; leftOutLineIds: string[] }> {
    const onSale = await this.rows.variantsOnSale(
      sale.lines.flatMap((line) => (line.variantId ? [line.variantId] : [])),
      new Date(),
    );
    return {
      basisGross:
        onSale.size === 0 ? sale.totalGross : receiptAccrualBasis(sale, onSale),
      leftOutLineIds: leftOutLineIds(sale.lines, onSale),
    };
  }

  /**
   * Egy próba: a sor PENDING állapotából DONE, SKIPPED, vagy marad PENDING (egy hiba a sorban, nem kivétel). `moneyPaid`: az eladás
   * első próbája adja; ez lesz az alap, ha a webshop beállítása az akciós tételt is beengedi. Egy későbbi próba a sor alapjával megy.
   */
  async attempt(
    rowId: string,
    orderNumber?: string,
    moneyPaid?: string,
  ): Promise<PosSaleLoyalty> {
    let row = await this.rows.find(rowId);
    if (!row) throw new Error(`Nincs ilyen jóváírás-sor: ${rowId}`);
    if (row.state !== "PENDING") return loyaltyView(row);
    const attempts = row.attempts + 1;

    let settings: Awaited<ReturnType<PosLoyaltyShop["settings"]>>;
    try {
      settings = await this.shop.settings();
    } catch (error) {
      return this.later(row, attempts, error);
    }
    if (!settings.accrualEnabled)
      return this.skip(row, attempts, "ACCRUAL_OFF", settings.percent, 0);
    if (settings.onSaleItems && moneyPaid && !row.basisGross.eq(moneyPaid))
      row = await this.rows.update(row.id, {
        basisGross: moneyPaid,
        leftOutLineIds: [],
      });
    const points = posAccrualPoints(
      row.basisGross,
      settings.percent,
      settings.pointValueHuf,
    );
    if (points < 1)
      return this.skip(row, attempts, "BELOW_ONE_POINT", settings.percent, 0);

    let medusaCustomerId: string;
    try {
      medusaCustomerId = (await this.linker.medusaCustomerFor(row.customerId))
        .medusaCustomerId;
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 0;
      if (status === 400)
        return this.skip(row, attempts, "NO_EMAIL", settings.percent, points);
      if (status === 409)
        return this.skip(
          row,
          attempts,
          "LINK_CONFLICT",
          settings.percent,
          points,
        );
      return this.later(row, attempts, error);
    }

    const order = orderNumber ?? row.salesOrderId;
    try {
      const done = await this.shop.adjust({
        customerId: medusaCustomerId,
        points,
        reason: posAccrualReason(order),
        reference: posAccrualReference(row.salesOrderId),
      });
      const saved = await this.rows.update(row.id, {
        state: "DONE",
        percent: settings.percent,
        points,
        medusaCustomerId,
        entryId: done.entryId,
        attempts,
        lastError: null,
        reason: null,
        accruedAt: new Date(),
      });
      return loyaltyView(saved);
    } catch (error) {
      if (error instanceof PosLoyaltyShopError && error.kind === "no_customer")
        return this.skip(
          row,
          attempts,
          "NO_MEDUSA_CUSTOMER",
          settings.percent,
          points,
          medusaCustomerId,
        );
      if (error instanceof PosLoyaltyShopError && error.kind === "conflict")
        return this.skip(
          row,
          attempts,
          "LINK_CONFLICT",
          settings.percent,
          points,
          medusaCustomerId,
        );
      return this.later(row, attempts, error);
    }
  }

  private async skip(
    row: PosLoyaltyAccrual,
    attempts: number,
    reason: PosLoyaltySkipReason,
    percent: number,
    points: number,
    medusaCustomerId?: string,
  ): Promise<PosSaleLoyalty> {
    const saved = await this.rows.update(row.id, {
      state: "SKIPPED",
      reason,
      percent,
      points,
      attempts,
      lastError: null,
      ...(medusaCustomerId ? { medusaCustomerId } : {}),
    });
    return loyaltyView(saved);
  }

  /** Átmeneti hiba: a sor PENDING marad (egy nap után feladja), a hiba rövid szövege a sorba kerül. */
  private async later(
    row: PosLoyaltyAccrual,
    attempts: number,
    error: unknown,
  ): Promise<PosSaleLoyalty> {
    const failure = describeFailure(error);
    if (attempts >= POS_LOYALTY_MAX_ATTEMPTS) {
      this.logger.warn(
        `POS hűségpont: feladva (${row.salesOrderId}, ${attempts} próba): ${failure}`,
      );
      return this.skip(row, attempts, "GAVE_UP", row.percent, row.points);
    }
    const saved = await this.rows.update(row.id, {
      attempts,
      lastError: failure,
    });
    return loyaltyView(saved);
  }

  /** Az ütemező köre: a régen próbált PENDING sorok újra; a válasz a megoldott (DONE) sorok száma. */
  async retryPending(now: Date = new Date(), limit = 50): Promise<number> {
    if (!this.enabled) return 0;
    const due = await this.rows.pending(
      new Date(now.getTime() - POS_LOYALTY_RETRY_AFTER_MS),
      limit,
    );
    let accrued = 0;
    for (const row of due) {
      try {
        if ((await this.attempt(row.id)).state === "ACCRUED") accrued += 1;
      } catch (error) {
        this.logger.warn(
          `POS hűségpont: a próba hibázott (${row.salesOrderId}): ${describeFailure(error)}`,
        );
      }
    }
    return accrued;
  }

  /** A vevő egyenlege a webshopból, a kötést követve; `null`, ha nincs kötés vagy a webshop hibát ad (az egyenleg tájékoztatás, nem kell hozzá minden). */
  private async balanceOf(customerId: string): Promise<number | null> {
    try {
      const linked = await this.linker.existingFor(customerId);
      return linked ? await this.shop.balance(linked) : null;
    } catch {
      // egy kiesett webshop nem veszi el a vevőt a kasszától
      return null;
    }
  }

  /** A beváltás szabálya a webshop beállításaiból (`null`, ha a bolti vagy a webshopi beváltás ki van, vagy a webshop hibát ad). */
  private async redemptionRules(): Promise<PosCustomerLookup["redemption"]> {
    try {
      return redemptionRulesFrom(await this.shop.settings());
    } catch {
      return null;
    }
  }

  /** A POS vevő-mezője: vevőszám szerint, az egyenleg a webshop főkönyvéből, ha a vevőnek már van kötése és a webshop elérhető. */
  async lookup(number: string): Promise<PosCustomerLookup | null> {
    if (!this.enabled) throw new NotFoundException(LOYALTY_CARD_OFF_MESSAGE);
    const typed = number.trim();
    // a beírt szám az első; egy amerikai kiosztású olvasó magyar gépen 0 helyett ö-t, kötőjel helyett ü-t ír, ezt csak
    // sikertelen keresés után próbáljuk (`huLayoutScanCandidate`, acrobot 65688)
    const candidate = huLayoutScanCandidate(typed);
    const customer =
      (await this.rows.customerByNumber(typed)) ??
      (candidate ? await this.rows.customerByNumber(candidate) : null);
    if (!customer) return null;
    // EGY KORLÁT AZ EGÉSZRE (3 mp, barracuda #3153): az egyenleg és a beváltás-szabály (`shop.settings()`) ugyanazon a határidőn osztozik, tehát a
    // szabály nem egy negyedik, korlátlan webshop-hívás a pénztáron; ha csak a szabály késik, az egyenleg akkor is látszik
    const deadline = Date.now() + POS_LOYALTY_LOOKUP_TIMEOUT_MS;
    const left = () => Math.max(0, deadline - Date.now());
    // A UNAS-EGYENLEG (c6607f50, `POS_LOYALTY_UNAS`): a közös egyenleg a UNAS-é; a beváltás szabálya a sajátja (`POS_LOYALTY_UNAS_REDEEM`,
    // alapból KI, e295215d), és csak akkor jön, ha van mit beváltani
    if (this.unas?.config.enabled) {
      const config = this.unas.config;
      const loyaltyBalance = await withinLimit(
        this.unas.balanceFor(customer.email),
        left(),
      );
      return {
        id: customer.id,
        customerNumber: customer.customerNumber,
        name: customer.displayName,
        email: customer.email,
        loyaltyBalance,
        redemption:
          config.redeem && loyaltyBalance !== null && loyaltyBalance > 0
            ? config.redemption
            : null,
      };
    }
    const loyaltyBalance = await withinLimit(
      this.balanceOf(customer.id),
      left(),
    );
    // a szabály csak akkor jön, ha van mit beváltani: a mező máskülönben el sem kell
    const redemption =
      loyaltyBalance !== null && loyaltyBalance > 0
        ? await withinLimit(this.redemptionRules(), left())
        : null;
    return {
      id: customer.id,
      customerNumber: customer.customerNumber,
      name: customer.displayName,
      email: customer.email,
      loyaltyBalance,
      redemption,
    };
  }
}
