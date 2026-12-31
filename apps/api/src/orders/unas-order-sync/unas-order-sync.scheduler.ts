import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import { UnasOrderSyncService } from "./unas-order-sync.service.js";
import { unasImportState } from "../../imports/unas/unas-import-switch.js";

// How often a run also looks for orders the changed-since list never showed (`UnasOrderSyncService.missedOrders`).
const CATCH_UP_EVERY_MS = 60 * 60_000;

export interface UnasOrderSyncScheduleConfig {
  enabled: boolean;
  intervalMs: number;
  startupDelayMs: number;
}

function boundedInteger(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  errorCode: string,
) {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum)
    throw new Error(errorCode);
  return parsed;
}

// Low order volume justifies a much tighter default interval than the
// product sync's 15 minutes: 5 minutes, per the explicit trade-off agreed
// with the shop owner (fast enough to feel "real-time" for a handful of
// daily orders, without needing a webhook endpoint at all - see the
// order-sync design discussion this was built from).
export function unasOrderSyncScheduleConfig(
  environment: NodeJS.ProcessEnv = process.env,
): UnasOrderSyncScheduleConfig {
  // UNAS_IMPORT=off stops it whatever its own flag says (T7)
  const enabled =
    environment.UNAS_ORDER_SYNC_ENABLED === "true" &&
    unasImportState(environment) === "on";
  if (!enabled) return { enabled: false, intervalMs: 0, startupDelayMs: 0 };
  const intervalMinutes = boundedInteger(
    environment.UNAS_ORDER_SYNC_INTERVAL_MINUTES,
    5,
    1,
    1440,
    "INVALID_UNAS_ORDER_SYNC_INTERVAL_MINUTES",
  );
  const startupDelaySeconds = boundedInteger(
    environment.UNAS_ORDER_SYNC_STARTUP_DELAY_SECONDS,
    30,
    0,
    3600,
    "INVALID_UNAS_ORDER_SYNC_STARTUP_DELAY_SECONDS",
  );
  return {
    enabled,
    intervalMs: intervalMinutes * 60_000,
    startupDelayMs: startupDelaySeconds * 1000,
  };
}

@Injectable()
export class UnasOrderSyncScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UnasOrderSyncScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private lastCatchUpAt: number | null = null;

  constructor(
    private readonly auth: UnasAuthService,
    private readonly sync: UnasOrderSyncService,
  ) {}

  onModuleInit() {
    const config = unasOrderSyncScheduleConfig();
    if (!config.enabled) return;
    this.logger.log(
      `UNAS order sync scheduler enabled (${config.intervalMs / 60_000} min)`,
    );
    this.schedule(config.startupDelayMs, config.intervalMs);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async runOnce(now = Date.now()): Promise<"APPLIED" | "SKIPPED" | "FAILED"> {
    const previous = this.lastCatchUpAt;
    const catchUp = previous === null || now - previous >= CATCH_UP_EVERY_MS;
    // set before the run: an order that cannot be taken in may fail one run an hour, never every one
    if (catchUp) this.lastCatchUpAt = now;
    try {
      const token = await this.auth.getToken();
      await this.sync.runIncremental(token, undefined, undefined, catchUp);
      return "APPLIED";
    } catch (error) {
      if (
        error instanceof ConflictException &&
        error.message === "UNAS_ORDER_SYNC_ALREADY_RUNNING"
      ) {
        this.lastCatchUpAt = previous; // this run did not take place
        this.logger.log("UNAS order sync skipped: another run is active");
        return "SKIPPED";
      }
      const errorCode =
        error instanceof Error && /^[A-Z0-9_:.-]+$/.test(error.message)
          ? error.message.slice(0, 200)
          : "UNAS_ORDER_SYNC_SCHEDULED_FAILED";
      this.logger.error(`Scheduled UNAS order sync failed: ${errorCode}`);
      return "FAILED";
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
