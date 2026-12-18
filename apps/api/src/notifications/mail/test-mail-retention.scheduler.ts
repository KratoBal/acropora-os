import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import { TestMailService } from "./test-mail.service.js";

const FIRST_RUN_MS = 5 * 60 * 1000;
const EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * THE COLLECTOR'S 30-DAY RETENTION (acrobot 76657): once a day, five minutes after the start first. It does nothing where mails are
 * not collected (production: `TestMailService.purge` returns at once), and a failure is logged, never thrown.
 */
@Injectable()
export class TestMailRetentionScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(TestMailRetentionScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly service: TestMailService) {}

  onModuleInit() {
    if (!this.service.collecting()) return;
    this.schedule(FIRST_RUN_MS);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async runOnce(now: Date = new Date()): Promise<number | "FAILED"> {
    try {
      const deleted = await this.service.purge(now);
      if (deleted > 0)
        this.logger.log(
          `Teszt-gyujto: ${deleted} 30 napnal regebbi level torolve.`,
        );
      return deleted;
    } catch (error) {
      this.logger.error(
        `Teszt-gyujto torles hiba: ${error instanceof Error ? error.name : "ismeretlen"}`,
      );
      return "FAILED";
    }
  }

  private schedule(delayMs: number) {
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => {
        if (!this.stopped) this.schedule(EVERY_MS);
      });
    }, delayMs);
    this.timer.unref?.();
  }
}
