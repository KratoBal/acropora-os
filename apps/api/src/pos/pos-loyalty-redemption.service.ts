import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { PosLoyaltyRedemption } from "@acropora/database";
import { checkPosRedemption, type PosRedemptionRules } from "@acropora/types";

import {
  LOYALTY_CARD_ENV,
  LOYALTY_CARD_OFF_MESSAGE,
  loyaltyCardOn,
} from "../loyalty-card/loyalty-card.switch.js";
import {
  POS_LOYALTY_LINKER,
  POS_LOYALTY_SHOP,
  PosLoyaltyShopError,
  type PosLoyaltyLinker,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";
import { PosLoyaltyRepository } from "./pos-loyalty.repository.js";
import {
  POS_REDEEM_KEY_PATTERN,
  posRedeemReason,
  posRedeemReference,
  posRedeemUndoReason,
  posRedeemUndoReference,
} from "./pos-loyalty.rules.js";

/** A lezáratlan sor ennyi mozdulatlanság után számít elveszettnek (az eladás hívása ennél sokkal rövidebb): az ütemező ekkor írja vissza. */
export const POS_REDEMPTION_STALE_MS = 15 * 60_000;

/** A bolti beváltás kapcsolója: ALAPBÓL KI. A beváltott pont számlasora könyvelői jóváhagyásra vár élés előtt (Balázs, e295215d), a teszten kész. */
export const posRedemptionSwitchedOn = (): boolean =>
  process.env.POS_LOYALTY_REDEMPTION === "on";

/** A webshop beállításaiból a kassza szabálya: `null`, ha a bolti kapcsoló vagy a webshop beváltása nincs bekapcsolva. */
export function redemptionRulesFrom(
  settings: Awaited<ReturnType<PosLoyaltyShop["settings"]>>,
): PosRedemptionRules | null {
  if (!posRedemptionSwitchedOn() || !settings.redemption.enabled) return null;
  return {
    pointValueHuf: settings.pointValueHuf,
    minPoints: settings.redemption.minPoints,
    minOrderHuf: settings.redemption.minOrderHuf,
    maxPercent: settings.redemption.maxPercent,
  };
}

export interface PosRedemptionReservation {
  id: string;
  points: number;
  valueHuf: number;
}

/** The Medusa ledger's customer of a row this service owns (a UNAS row has none, and this service never takes one). */
const medusaCustomer = (row: PosLoyaltyRedemption): string => {
  if (row.ledger !== "MEDUSA" || !row.medusaCustomerId)
    throw new Error(`POS beváltás: a ${row.id} sor nem a webshop főkönyvéé`);
  return row.medusaCustomerId;
};

const describeFailure = (error: unknown): string =>
  error instanceof PosLoyaltyShopError
    ? error.message.slice(0, 200)
    : error instanceof HttpException
      ? `HTTP ${error.getStatus()}`
      : error instanceof Error
        ? error.name
        : "ismeretlen hiba";

/**
 * A PONT BEVÁLTÁSA A PÉNZTÁRNÁL (e295215d, 4. szelet). A sorrend a pont biztonsága, nem az eladásé:
 *   1. a szabály (a webshopé) és az egyenleg ellenőrzése; 2. a KULCS lefoglalása (sor, még levonás nélkül); 3. a levonás a főkönyvben
 *   (`pos-redeem:<kulcs>`, idempotens); 4. az eladás: a SALESORDER, a két oszlop és a sor COMPLETED állapota EGY tranzakcióban;
 *   5. ha az eladás nem jött létre, a visszaírás (`pos-redeem:<kulcs>:undo`), és ha az sem megy, az ütemező írja vissza.
 * Így a vevő pontja vagy egy létező eladáson van, vagy visszakerül; a köztes állapot látható sor (UNDO_PENDING), nem csendes veszteség.
 */
@Injectable()
export class PosLoyaltyRedemptionService {
  private readonly logger = new Logger(PosLoyaltyRedemptionService.name);

  constructor(
    private readonly rows: PosLoyaltyRepository,
    @Inject(POS_LOYALTY_SHOP) private readonly shop: PosLoyaltyShop,
    @Inject(POS_LOYALTY_LINKER) private readonly linker: PosLoyaltyLinker,
    @Optional()
    @Inject(LOYALTY_CARD_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  /** A szabály az eladás előtt: ellenőrzés + levonás. Hiba: 400 (szabály), 409 (kulcs), 503 (webshop); a hívó az eladást ilyenkor nem indítja. */
  async reserve(input: {
    customerId: string;
    key: string;
    points: number;
    payableGross: number;
  }): Promise<PosRedemptionReservation> {
    // A TÖRZSKÁRTYA KAPCSOLÓJA (`LOYALTY_CARD`, acrobot 65143, barracuda #3153) a szülő: kikapcsolt kártyánál nincs beváltás, akkor sem, ha a
    // `POS_LOYALTY_REDEMPTION` be van kapcsolva (élesben a kártya előbb kell, hogy be legyen). A visszaírás futása (`release`, `retryUnfinished`)
    // NEM függ tőle: egy korábban levont pont visszajár a vevőnek akkor is, ha a kártyát közben kikapcsolták.
    if (!loyaltyCardOn(this.environment))
      throw new BadRequestException(LOYALTY_CARD_OFF_MESSAGE);
    if (!posRedemptionSwitchedOn())
      throw new BadRequestException("A bolti pontbeváltás ki van kapcsolva.");
    if (!POS_REDEEM_KEY_PATTERN.test(input.key))
      throw new BadRequestException("Érvénytelen beváltási kulcs.");

    let settings: Awaited<ReturnType<PosLoyaltyShop["settings"]>>;
    try {
      settings = await this.shop.settings();
    } catch (error) {
      throw this.unavailable(error);
    }
    const rules = redemptionRulesFrom(settings);
    if (!rules)
      throw new BadRequestException(
        "A webshop pontbeváltása ki van kapcsolva.",
      );
    const check = checkPosRedemption(input.points, input.payableGross, rules);
    if (!check.ok) throw new BadRequestException(check.reason);

    const existing = await this.rows.redemptionByKey(input.key);
    if (existing) this.assertReusable(existing, input.customerId, input.points);

    let medusaCustomerId: string;
    try {
      medusaCustomerId = (await this.linker.medusaCustomerFor(input.customerId))
        .medusaCustomerId;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw this.unavailable(error);
    }
    try {
      const balance = await this.shop.balance(medusaCustomerId);
      // the same request sent again while the first one still runs: these very points are gone from the balance already, and a 400 would
      // tell the till that nothing was recorded (5f634220). Read after the balance, or the first one could take them in between.
      if (
        balance < check.points &&
        !(await this.rows.redemptionByKey(input.key))
      )
        throw new BadRequestException(
          `A vevő egyenlege ${balance} pont, ennyi nem váltható be.`,
        );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw this.unavailable(error);
    }

    const { row } = existing
      ? { row: existing }
      : await this.rows.claimRedemption({
          redeemKey: input.key,
          customerId: input.customerId,
          medusaCustomerId,
          points: check.points,
          valueHuf: check.valueHuf,
          pointValueHuf: rules.pointValueHuf,
        });
    // a kulcsot egy párhuzamos kérés is lefoglalhatta az előbb: az övé, ha nem ugyanaz a vevő és pont
    if (!existing) this.assertReusable(row, input.customerId, input.points);

    if (!row.entryId) await this.debit(row);
    return { id: row.id, points: check.points, valueHuf: check.valueHuf };
  }

  /** Az eladás nem jött létre: a levonás visszaírása. Nem dob: a hívó az EREDETI hibát viszi tovább. */
  async release(id: string): Promise<void> {
    try {
      if (!(await this.rows.claimUndo(id))) return;
      const row = await this.rows.findRedemption(id);
      if (row) await this.undo(row);
    } catch (error) {
      this.logger.warn(
        `POS beváltás: a visszaírás nem ment át (${id}): ${describeFailure(error)}`,
      );
    }
  }

  /** Az ütemező köre: az elveszett (régen mozdulatlan) és a félbemaradt visszaírások; a válasz a most visszaírtak száma. */
  async retryUnfinished(now: Date = new Date(), limit = 50): Promise<number> {
    const rows = await this.rows.unfinishedRedemptions(
      new Date(now.getTime() - POS_REDEMPTION_STALE_MS),
      limit,
    );
    let undone = 0;
    for (const row of rows) {
      try {
        if (row.state === "DEBITED" && !(await this.rows.claimUndo(row.id)))
          continue;
        const current = await this.rows.findRedemption(row.id);
        if (current?.state === "UNDO_PENDING" && (await this.undo(current)))
          undone += 1;
      } catch (error) {
        this.logger.warn(
          `POS beváltás: a visszaírás hibázott (${row.id}): ${describeFailure(error)}`,
        );
      }
    }
    return undone;
  }

  private assertReusable(
    row: PosLoyaltyRedemption,
    customerId: string,
    points: number,
  ): void {
    if (row.ledger !== "MEDUSA" || row.state !== "DEBITED")
      throw new ConflictException(
        "Ez a beváltási kísérlet már lezárult, új kísérlet kell.",
      );
    if (row.customerId !== customerId || row.points !== points)
      throw new ConflictException(
        "Ez a beváltási kulcs másik vevőhöz vagy másik pontszámhoz tartozik.",
      );
  }

  /** A levonás a főkönyvben; a hiba a sor állapota, és a hívó 4xx/5xx-et kap. */
  private async debit(row: PosLoyaltyRedemption): Promise<void> {
    try {
      const done = await this.shop.adjust({
        customerId: medusaCustomer(row),
        points: -row.points,
        reason: posRedeemReason(row.redeemKey),
        reference: posRedeemReference(row.redeemKey),
      });
      await this.rows.updateRedemption(row.id, {
        entryId: done.entryId,
        attempts: row.attempts + 1,
        lastError: null,
      });
    } catch (error) {
      if (
        error instanceof PosLoyaltyShopError &&
        (error.kind === "no_customer" || error.kind === "conflict")
      ) {
        // a webshop elutasította: levonás nem történt, nincs mit visszaírni
        await this.rows.updateRedemption(row.id, {
          state: "UNDONE",
          attempts: row.attempts + 1,
          lastError: describeFailure(error),
        });
        throw new BadRequestException(
          "A webshop nem fogadta el a pont levonását.",
        );
      }
      // átmeneti: nem tudni, megtörtént-e; a visszaírás előbb a levonást is idempotensen biztosítja, így a hatás nulla
      await this.rows.claimUndo(row.id);
      await this.rows.updateRedemption(row.id, {
        attempts: row.attempts + 1,
        lastError: describeFailure(error),
      });
      throw this.unavailable(error);
    }
  }

  /** A visszaírás: a levonás biztosítása (ha a sor még nem látta), majd a jóváírás. A válasz: lezárult-e (UNDONE). */
  private async undo(row: PosLoyaltyRedemption): Promise<boolean> {
    try {
      if (!row.entryId) {
        const debit = await this.shop.adjust({
          customerId: medusaCustomer(row),
          points: -row.points,
          reason: posRedeemReason(row.redeemKey),
          reference: posRedeemReference(row.redeemKey),
        });
        row = await this.rows.updateRedemption(row.id, {
          entryId: debit.entryId,
        });
      }
      const back = await this.shop.adjust({
        customerId: medusaCustomer(row),
        points: row.points,
        reason: posRedeemUndoReason(row.redeemKey),
        reference: posRedeemUndoReference(row.redeemKey),
      });
      await this.rows.updateRedemption(row.id, {
        state: "UNDONE",
        undoEntryId: back.entryId,
        attempts: row.attempts + 1,
        lastError: null,
      });
      return true;
    } catch (error) {
      await this.rows.updateRedemption(row.id, {
        attempts: row.attempts + 1,
        lastError: describeFailure(error),
      });
      this.logger.warn(
        `POS beváltás: a visszaírás később megy (${row.id}): ${describeFailure(error)}`,
      );
      return false;
    }
  }

  private unavailable(error: unknown): ServiceUnavailableException {
    this.logger.warn(
      `POS beváltás: a webshop nem érhető el: ${describeFailure(error)}`,
    );
    return new ServiceUnavailableException(
      "A webshop most nem érhető el, a pont beváltása nem indult el.",
    );
  }
}
