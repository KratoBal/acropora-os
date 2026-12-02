import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import { PosLoyaltyService } from "./pos-loyalty.service.js";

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

  constructor(private readonly loyalty: PosLoyaltyService) {}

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

  /** Egy kör; a válasz a most jóváírt sorok száma (a teszt ezt olvassa). */
  async tick(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const accrued = await this.loyalty.retryPending(now);
      if (accrued > 0)
        this.logger.log(`POS hűségpont: ${accrued} jóváírás utólag átment`);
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
