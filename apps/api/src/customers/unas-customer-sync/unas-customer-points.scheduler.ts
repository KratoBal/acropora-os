import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import {
  type UnasCustomerPointsCounts,
  unasCustomerPointsSyncConfig,
} from "./unas-customer-points.js";
import { UnasCustomerSyncService } from "./unas-customer-sync.service.js";

/**
 * A PONT-ONLY SZINKRON ÜTEMEZŐJE (kártya 5cb844bf): `UNAS_CUSTOMER_POINTS_SYNC=on` mellett óránként (beállítható) a teljes
 * UNAS-vevőlistából a pontegyenlegek. Ugyanaz a minta, mint a teljes szinkron ütemezőjéé: indulási késleltetés, `unref`-elt
 * időzítő, átfedő körök elleni őr, és egy kör hibája egy naplósor (a kód neve), nem az ütemező vége.
 */
@Injectable()
export class UnasCustomerPointsScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(UnasCustomerPointsScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private running = false;

  constructor(
    private readonly auth: UnasAuthService,
    private readonly sync: UnasCustomerSyncService,
  ) {}

  onModuleInit() {
    const config = unasCustomerPointsSyncConfig();
    if (!config.enabled) return;
    this.logger.log(
      `UNAS customer points sync enabled (${config.intervalMs / 60_000} min)`,
    );
    this.schedule(config.startupDelayMs, config.intervalMs);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Egy kör; a válasz a kör kimenete (a teszt ezt olvassa). */
  async runOnce(): Promise<"APPLIED" | "SKIPPED" | "FAILED"> {
    try {
      return (await this.exclusive()) ? "APPLIED" : "SKIPPED";
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z0-9_:.-]+$/.test(error.message)
          ? error.message.slice(0, 200)
          : "UNAS_CUSTOMER_POINTS_SYNC_FAILED";
      this.logger.error(`UNAS customer points sync failed: ${code}`);
      return "FAILED";
    }
  }

  /**
   * A kézi kör (POST points-sync) UGYANAZON az őrön, mint az ütemezett (barracuda, #3176): ha egy kör épp fut, 409, nem egy
   * második UNAS-letöltés. A hiba itt a hívóé, nem naplósor.
   */
  async runByHand(): Promise<UnasCustomerPointsCounts> {
    const counts = await this.exclusive();
    if (!counts)
      throw new ConflictException(
        "A pontegyenlegek szinkronja épp fut (UNAS_CUSTOMER_POINTS_SYNC_RUNNING): a kör végén a Vevők lapján látszik az eredmény.",
      );
    return counts;
  }

  /** A kör az átfedés-őr mögött; null, ha egy másik kör (ütemezett vagy kézi) épp fut. */
  private async exclusive(): Promise<UnasCustomerPointsCounts | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const counts = await this.sync.runPointsOnly(await this.auth.getToken());
      this.logger.log(
        `UNAS customer points: ${counts.written} written, ${counts.unknownBalance} without a balance, ${counts.noOsRow} not linked, ${counts.merged} merged (of ${counts.customersSeen})`,
      );
      return counts;
    } finally {
      this.running = false;
    }
  }

  private schedule(delayMs: number, intervalMs: number) {
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => {
        if (!this.stopped) this.schedule(intervalMs, intervalMs);
      });
    }, delayMs);
    this.timer.unref();
  }
}
