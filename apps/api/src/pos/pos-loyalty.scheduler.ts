import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";

import { PosLoyaltyRedemptionService } from "./pos-loyalty-redemption.service.js";
import { PosLoyaltyService } from "./pos-loyalty.service.js";
import { PosLoyaltyReversalService } from "./pos-loyalty-reversal.service.js";
import { PosLoyaltyUnasService } from "./pos-loyalty-unas.service.js";
import { PosLoyaltyUnasRedemptionService } from "./pos-loyalty-unas-redemption.service.js";
import { PosReturnLoyaltyService } from "./pos-return-loyalty.service.js";

/** Az első kör az indulás után (a modulok és az adatbázis-kapcsolat előbb). */
export const POS_LOYALTY_START_DELAY_MS = 2 * 60_000;
/** Két kör között: egy kiesett webshop perceken belül nem jön vissza, a próbák között így is elég idő telik. */
export const POS_LOYALTY_TICK_MS = 10 * 60_000;

/**
 * A BOLTI HŰSÉGPONT ÚJRAPRÓBÁLÓJA (e295215d), a tár saját mintájára (`webshop-transfer-pairing.scheduler.ts`): indulási késleltetés,
 * `unref`-elt időzítő, átfedő körök elleni őr, és egy kör hibája nem viszi ki az ütemezőt. A tesztkörnyezetben és élesben is megy:
 * csak PENDING sorhoz nyúl, és ha a webshop pontgyűjtése ki van kapcsolva, azokat SKIPPED-re teszi, nem ír pontot.
 */
@Injectable()
export class PosLoyaltyScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PosLoyaltyScheduler.name);
  private starter: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly loyalty: PosLoyaltyService,
    private readonly redemption: PosLoyaltyRedemptionService,
    // the store points on the UNAS balance (c6607f50): its PENDING rows ride the same tick; by token
    @Optional()
    @Inject(PosLoyaltyUnasService)
    private readonly unas: Pick<
      PosLoyaltyUnasService,
      "retryPending"
    > | null = null,
    // the point reversals (d21d0594): their PENDING rows ride the same tick; by token
    @Optional()
    @Inject(PosLoyaltyReversalService)
    private readonly reversals: Pick<
      PosLoyaltyReversalService,
      "retryPending"
    > | null = null,
    // the store redemption from the UNAS balance (e295215d): its lost or half-done undos ride the same tick; by token
    @Optional()
    @Inject(PosLoyaltyUnasRedemptionService)
    private readonly unasRedemption: Pick<
      PosLoyaltyUnasRedemptionService,
      "retryUnfinished"
    > | null = null,
    // the points a till return gives back (3b24c63d): the waiting credits ride the same tick; by token
    @Optional()
    @Inject(PosReturnLoyaltyService)
    private readonly returnCredits: Pick<
      PosReturnLoyaltyService,
      "retryPending"
    > | null = null,
  ) {}

  /** The waiting credits of the till returns. Its own guard, and no switch: what was taken off goes back. */
  private async retryReturnCredits(now: Date): Promise<void> {
    if (!this.returnCredits) return;
    try {
      const done = await this.returnCredits.retryPending(now);
      if (done > 0)
        this.logger.log(`POS visszavétel: ${done} pont-jóváírás utólag átment`);
    } catch (error) {
      this.logger.warn(
        `POS visszavétel: a pontok köre hibázott: ${error instanceof Error ? error.name : "ismeretlen hiba"}`,
      );
    }
  }

  /** A UNAS-beváltás elveszett vagy félbemaradt visszaírásai (e295215d). Külön őr: a hibája a többi kört nem viszi el. */
  private async releaseUnasRedemptions(now: Date): Promise<void> {
    if (!this.unasRedemption) return;
    try {
      const undone = await this.unasRedemption.retryUnfinished(now);
      if (undone > 0)
        this.logger.log(`POS beváltás (UNAS): ${undone} levonás visszaírva`);
    } catch (error) {
      this.logger.warn(
        `POS beváltás (UNAS): a kör hibázott: ${error instanceof Error ? error.name : "ismeretlen hiba"}`,
      );
    }
  }

  /** A pont-visszavonás PENDING sorai (d21d0594). Külön őr: a hibája a többi kört nem viszi el. */
  private async retryReversals(now: Date): Promise<void> {
    if (!this.reversals) return;
    try {
      const done = await this.reversals.retryPending(now);
      if (done > 0)
        this.logger.log(`POS pont-visszavonás: ${done} levonás utólag átment`);
    } catch (error) {
      this.logger.warn(
        `POS pont-visszavonás: a kör hibázott: ${error instanceof Error ? error.name : "ismeretlen hiba"}`,
      );
    }
  }

  /** A UNAS-egyenleg PENDING sorai (kikapcsolva semmit nem csinál). Külön őr: a hibája a többi kört nem viszi el. */
  private async retryUnas(now: Date): Promise<void> {
    if (!this.unas) return;
    try {
      const done = await this.unas.retryPending(now);
      if (done > 0)
        this.logger.log(`POS hűségpont (UNAS): ${done} jóváírás utólag átment`);
    } catch (error) {
      this.logger.warn(
        `POS hűségpont (UNAS): a kör hibázott: ${error instanceof Error ? error.name : "ismeretlen hiba"}`,
      );
    }
  }

  onModuleInit(): void {
    this.starter = setTimeout(() => {
      void this.tick();
      this.timer = setInterval(() => void this.tick(), POS_LOYALTY_TICK_MS);
      this.timer.unref();
    }, POS_LOYALTY_START_DELAY_MS);
    this.starter.unref();
  }

  onModuleDestroy(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  /** A beváltás elveszett vagy félbemaradt visszaírásai: a vevő pontja nem maradhat egy nem létező eladáson. Külön őr: a hibája a jóváírás körét nem viszi el. */
  private async releaseRedemptions(now: Date): Promise<void> {
    try {
      const undone = await this.redemption.retryUnfinished(now);
      if (undone > 0)
        this.logger.log(`POS beváltás: ${undone} levonás visszaírva`);
    } catch (error) {
      this.logger.warn(
        `POS beváltás: a kör hibázott: ${error instanceof Error ? error.name : "ismeretlen hiba"}`,
      );
    }
  }

  /** Egy kör; a válasz a most jóváírt sorok száma (a teszt ezt olvassa). */
  async tick(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      // first: what the customer is owed does not wait behind the accruals, whose failure ends the tick
      await this.retryReturnCredits(now);
      const accrued = await this.loyalty.retryPending(now);
      if (accrued > 0)
        this.logger.log(`POS hűségpont: ${accrued} jóváírás utólag átment`);
      await this.releaseRedemptions(now);
      await this.releaseUnasRedemptions(now);
      await this.retryUnas(now);
      await this.retryReversals(now);
      return accrued;
    } catch (error) {
      this.logger.warn(
        `POS hűségpont: a kör hibázott: ${error instanceof Error ? error.name : "ismeretlen hiba"}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }
}
