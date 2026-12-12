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
  type ParcelStatusCodeObservation,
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
/** A BUSY refusal (another observation was running) is asked again after this, not after the whole interval. */
const BUSY_RETRY_MS = 60_000;

const PREFIX: Record<ParcelSyncCarrier, string> = {
  gls: "GLS",
  foxpost: "FOXPOST",
  mpl: "MPL",
};
const LABEL: Record<ParcelSyncCarrier, string> = {
  gls: "GLS",
  foxpost: "Foxpost",
  mpl: "MPL",
};

/**
 * WHAT THE OBSERVER LAST SAW, READABLE FROM OUTSIDE (acrobot 70245, card 17fe0cfd). The report used to be only the log text, and the live log
 * reaches the fleet through the quarantine reader, which summarises and dropped the (code, description) pairs four times out of four. This is
 * the same report as data, for `GET /health/parcel-status-sync` (`carriers.<carrier>.lastObserve`): the LAST SUCCESSFUL observation (what was
 * asked, how many answered, the (code, short description, parcels) list, failures by error CODE) and, apart, the last attempt's outcome, so a
 * later refusal (BUSY, a failure) does not wipe the codes. In memory only: a restart forgets it, and the observer runs again after the
 * interval. Nothing else leaves: no parcel number, name, address, message or secret (the observation carries none, by `observedFromTally`).
 */
export interface ParcelObserveStatus {
  /** the last SUCCESSFUL observation; null until one has completed since the start */
  lastObserve: {
    at: string;
    mode: ParcelStatusCodeObservation["mode"];
    asked: number;
    answered: number;
    empty: number;
    failed: ParcelStatusCodeObservation["failed"];
    observed: ParcelStatusCodeObservation["observed"];
    deliveredCodes: ParcelStatusCodeObservation["deliveredCodes"];
    deliveredParcels: number;
    noTimeParcels: number;
    afterDelivered: ParcelStatusCodeObservation["afterDelivered"];
  } | null;
  /** the last attempt, successful or not; `errorCode` is a short code (STUB_MODE, BUSY, ...), never a message */
  lastAttempt: {
    at: string;
    outcome: "ok" | "error";
    errorCode: string | null;
  } | null;
}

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
      : carrier === "mpl"
        ? env.MPL_STATUS_OBSERVE_ENABLED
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
  private readonly lastOk = new Map<
    ParcelSyncCarrier,
    NonNullable<ParcelObserveStatus["lastObserve"]>
  >();
  private readonly lastTry = new Map<
    ParcelSyncCarrier,
    NonNullable<ParcelObserveStatus["lastAttempt"]>
  >();

  constructor(private readonly codes: ParcelStatusCodesService) {}

  /** What the observer last saw for the carrier, for the health endpoint (memory only). */
  observeStatus(carrier: ParcelSyncCarrier): ParcelObserveStatus {
    return {
      lastObserve: this.lastOk.get(carrier) ?? null,
      lastAttempt: this.lastTry.get(carrier) ?? null,
    };
  }

  onModuleInit(): void {
    for (const carrier of ["gls", "foxpost", "mpl"] as const) {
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

  /**
   * ONE OBSERVATION AT A TIME, in a queue, and a BUSY refusal is retried soon. Both carriers' timers start together (the same start-up delay and
   * interval), and the observer service refuses a second observation while one runs (`BUSY`), so the carrier that came second used to be skipped
   * and waited the whole interval: on the live OS the Foxpost observer's first round was BUSY at 06:01 UTC and its next one was six hours
   * later (acrobot, 2026-12-01). The queue makes the second one wait its turn; a BUSY that still comes (a person's manual observation) is
   * retried after `busyRetryMs`, not after the interval.
   */
  busyRetryMs = BUSY_RETRY_MS;
  private chain: Promise<unknown> = Promise.resolve();

  /** One observation of one carrier; returns the log text (a refusal or a failure is one line with its code). */
  async runOnce(carrier: ParcelSyncCarrier): Promise<string> {
    return (await this.attempt(carrier)).text;
  }

  /** Never throws: the result says whether the observer was BUSY. */
  private async attempt(
    carrier: ParcelSyncCarrier,
  ): Promise<{ text: string; busy: boolean }> {
    try {
      const observation = await this.codes.observe(
        carrier,
        OBSERVE_MAX_LIMIT,
        process.env,
      );
      const text = describeObservation(observation);
      this.logger.log(text);
      const at = new Date().toISOString();
      this.lastOk.set(carrier, {
        at,
        mode: observation.mode,
        asked: observation.asked,
        answered: observation.answered,
        empty: observation.empty,
        failed: observation.failed,
        observed: observation.observed,
        deliveredCodes: observation.deliveredCodes,
        deliveredParcels: observation.deliveredParcels,
        noTimeParcels: observation.noTimeParcels,
        afterDelivered: observation.afterDelivered,
      });
      this.lastTry.set(carrier, { at, outcome: "ok", errorCode: null });
      return { text, busy: false };
    } catch (error) {
      const code = failureCode(error);
      this.lastTry.set(carrier, {
        at: new Date().toISOString(),
        outcome: "error",
        errorCode: code,
      });
      const text = `${LABEL[carrier]} status observe skipped: ${code}`;
      this.logger.warn(text);
      return { text, busy: code === "BUSY" };
    }
  }

  private enqueue(
    carrier: ParcelSyncCarrier,
  ): Promise<{ text: string; busy: boolean }> {
    const result = this.chain.then(() => this.attempt(carrier));
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private schedule(
    carrier: ParcelSyncCarrier,
    delayMs: number,
    intervalMs: number,
  ): void {
    const timer = setTimeout(() => {
      void this.enqueue(carrier).then(({ busy }) => {
        if (!this.stopped)
          this.schedule(
            carrier,
            busy ? this.busyRetryMs : intervalMs,
            intervalMs,
          );
      });
    }, delayMs);
    timer.unref();
    this.timers.set(carrier, timer);
  }
}
