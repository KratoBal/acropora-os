import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import {
  autoAdvanceMode,
  autoAdvanceStartText,
} from "./proforma-auto-advance.rules.js";
import { ProformaAutoAdvanceService } from "./proforma-auto-advance.service.js";

/** Induláskor ennyi idő után az első kör (a modulok és az adatbázis-kapcsolat előbb). */
export const AUTO_ADVANCE_START_DELAY_MS = 3 * 60_000;
/** A körök közti idő: a fizetés napján, percek alatt menjen ki az előleg, és az adatbázist ne terhelje. */
export const AUTO_ADVANCE_TICK_MS = 5 * 60_000;

/**
 * A KIFIZETETT DÍJBEKÉRŐ AUTOMATIKUS ELŐLEGSZÁMLÁJÁNAK ÜTEMEZŐJE (kártya ac1ac9b8), a lejáró számlák levelének mintájára: egy kör
 * egyszerre (`running`), a kör hibája a naplóba kerül, és sosem dob ki az ütemezőből. `BILLING_AUTO_ADVANCE` off (az alapértelmezés)
 * mellett el sem indul; a kettős futást (több folyamat) a díjbekérőnkénti foglalás zárja ki, nem ez.
 */
@Injectable()
export class ProformaAutoAdvanceScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ProformaAutoAdvanceScheduler.name);
  private starter: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly service: ProformaAutoAdvanceService) {}

  onModuleInit(): void {
    // the start says the switch's value, so a round that never comes is told apart from a proforma that was left out
    const start = autoAdvanceStartText(
      process.env,
      AUTO_ADVANCE_START_DELAY_MS,
      AUTO_ADVANCE_TICK_MS,
    );
    if (start) this.logger.log(start);
    if (autoAdvanceMode() === "off") return;
    this.starter = setTimeout(() => {
      void this.tick();
      this.timer = setInterval(() => void this.tick(), AUTO_ADVANCE_TICK_MS);
      this.timer.unref();
    }, AUTO_ADVANCE_START_DELAY_MS);
    this.starter.unref();
  }

  onModuleDestroy(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.service.runOnce();
    } catch (error) {
      this.logger.error(
        `auto-advance round failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }
}
