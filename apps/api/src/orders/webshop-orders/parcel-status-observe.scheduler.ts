import {
  HttpException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import {
  describeObservation,
  OBSERVE_MAX_LIMIT,
} from "./parcel-status-codes.js";
import { ParcelStatusCodesService } from "./parcel-status-codes.service.js";
import { boundedMinutes } from "./webshop-parcel-status.scheduler.js";
import type { ParcelSyncCarrier } from "./webshop-parcel-status-sync.js";

/**
 * THE CARRIER STATUS OBSERVER ON THE SERVER'S OWN SCHEDULE (task t-20261130-futar-megfigyelo-utemezett, acrobot 63690).
 *
 * The scheduled status sync (`webshop-parcel-status.scheduler.ts`) asks only about the parcels the OS itself made (`WebshopParcel`), and
 * on the live OS the Csomag button is not used, so it sees nothing and logs nothing. The code observer
 * (`POST /parcel-status-codes/observe`) asks about the parcels the carriers' own settlements list, which are real, but it needs a person
 * with `orders.manage` on the live OS. This runs the SAME observer, with no account: a chained timer in the server process, that logs
 * the observe-mode text and nothing else.
 *
 * OFF BY DEFAULT, PER CARRIER: `GLS_STATUS_OBSERVE_ENABLED` / `FOXPOST_STATUS_OBSERVE_ENABLED`, EXACTLY "true". Interval and start-up
 * delay are shared (`PARCEL_STATUS_OBSERVE_INTERVAL_MINUTES`, default 360, 15 to 1440; `PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES`,
 * default 10). Each run asks for at most `OBSERVE_MAX_LIMIT` (50) newest settled parcels, one call after another.
 *
 * WHAT IT CANNOT DO, BY CONSTRUCTION. It calls `ParcelStatusCodesService.observe`, which refuses the stub and reaches the carrier only
 * through `carrierClientFor`, so under `live-read` only the tracking call passes (`ReadOnlyCarrierClient`). It writes no order, mails no
 * customer, and sets no delivered code. Its report is the log text; a restart forgets it.
 */
const PREFIX: Record<ParcelSyncCarrier, string> = {
  gls: "GLS",
  foxpost: "FOXPOST",
};
const LABEL: Record<ParcelSyncCarrier, string> = {
  gls: "GLS",
  foxpost: "Foxpost",
};

export interface ParcelStatusObserveConfig {
  enabled: boolean;
  intervalMs: number;
  startupDelayMs: number;
}

export function parcelStatusObserveConfig(
  env: NodeJS.ProcessEnv = process.env,
  carrier: ParcelSyncCarrier = "gls",
): ParcelStatusObserveConfig {
  // the names written out, so the env template guard (env-template-coverage) finds every one of them
  const enabled =
    carrier === "foxpost"
      ? env.FOXPOST_STATUS_OBSERVE_ENABLED
      : env.GLS_STATUS_OBSERVE_ENABLED;
  if (enabled !== "true")
    return { enabled: false, intervalMs: 0, startupDelayMs: 0 };
  return {
    enabled: true,
    intervalMs:
      boundedMinutes(
        env.PARCEL_STATUS_OBSERVE_INTERVAL_MINUTES,
        360,
        15,
        1440,
        `${PREFIX[carrier]}_STATUS_OBSERVE_INTERVAL_INVALID`,
      ) * 60_000,
    startupDelayMs:
      boundedMinutes(
        env.PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES,
        10,
        0,
        240,
        `${PREFIX[carrier]}_STATUS_OBSERVE_STARTUP_DELAY_INVALID`,
      ) * 60_000,
  };
}

/** A failure as a short code, never a message: a refusal's own code (STUB_MODE, BUSY), the carrier error's code, or a fixed word. */
const failureCode = (error: unknown): string => {
  const own =
    error instanceof HttpException
      ? (error.getResponse() as { code?: unknown })?.code
      : (error as { code?: unknown } | null)?.code;
  return typeof own === "string" && /^[A-Z0-9_]+$/.test(own)
    ? own
    : "OBSERVE_FAILED";
};

@Injectable()
export class ParcelStatusObserveScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ParcelStatusObserveScheduler.name);
  private readonly timers = new Map<ParcelSyncCarrier, NodeJS.Timeout>();
  private stopped = false;

  constructor(private readonly codes: ParcelStatusCodesService) {}

  onModuleInit(): void {
    for (const carrier of ["gls", "foxpost"] as const) {
      let config: ParcelStatusObserveConfig;
      try {
        config = parcelStatusObserveConfig(process.env, carrier);
      } catch (error) {
        // a bad setting stops this carrier's observer and says which, instead of taking the whole API down
        this.logger.error(
          `${PREFIX[carrier]} status observe not started: ${
            error instanceof Error && /^[A-Z0-9_]+$/.test(error.message)
              ? error.message
              : "SETTING_INVALID"
          }`,
        );
        continue;
      }
      if (config.enabled)
        this.schedule(carrier, config.startupDelayMs, config.intervalMs);
    }
  }

  onModuleDestroy(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
  }

  /** One observation of one carrier; returns the log text (a refusal or a failure is one line with its code). */
  async runOnce(carrier: ParcelSyncCarrier): Promise<string> {
    let text: string;
    try {
      text = describeObservation(
        await this.codes.observe(carrier, OBSERVE_MAX_LIMIT, process.env),
      );
      this.logger.log(text);
    } catch (error) {
      text = `${LABEL[carrier]} status observe skipped: ${failureCode(error)}`;
      this.logger.warn(text);
    }
    return text;
  }

  private schedule(
    carrier: ParcelSyncCarrier,
    delayMs: number,
    intervalMs: number,
  ): void {
    const timer = setTimeout(() => {
      void this.runOnce(carrier).finally(() => {
        if (!this.stopped) this.schedule(carrier, intervalMs, intervalMs);
      });
    }, delayMs);
    timer.unref();
    this.timers.set(carrier, timer);
  }
}
