import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import { HttpException } from "@nestjs/common";

import { AquariumMeasurementsService } from "../../aquariums/aquarium-measurements.service.js";
import { AquaWizClient, AquaWizClientError } from "./aquawiz.client.js";
import { AquaWizConnectionService } from "./aquawiz-connection.service.js";

export const AQUAWIZ_CLIENT_FACTORY = Symbol("AQUAWIZ_CLIENT_FACTORY");
export type AquaWizClientFactory = () => AquaWizClient;

/**
 * What one run came to. Only the first two wrote or found a row; everything else is a reason there is none, so a monitor can tell "the
 * controller sent nothing complete" from "the account was refused" from "the value looked wrong".
 */
export type AquaWizSyncOutcome =
  | "WRITTEN"
  | "ALREADY_PRESENT"
  | "NO_COMPLETE_READING"
  | "STALE_READING"
  | "VALUE_IMPLAUSIBLE"
  | "NOT_CONFIGURED"
  | "FAILED"
  | "SKIPPED_RUNNING";

/**
 * What a monitor reads (nautilus, the sync's watcher). All of it lives in MEMORY: a restart forgets it, and `startedAt` says since when
 * the counters count.
 */
export interface AquaWizSyncState {
  startedAt: string;
  lastRun: AquaWizSyncRun | null;
  /** The last run that wrote a row or found it already there: the time of the run, not of the reading. */
  lastSuccessAt: string | null;
  /** Readings refused by the plausibility window (VALUE_IMPLAUSIBLE) since `startedAt`. A sudden count here is the unconfirmed field layout or a unit slip. */
  implausibleReadings: number;
}

export interface AquaWizSyncRun {
  at: string;
  outcome: AquaWizSyncOutcome;
  /** A closed code (a client error code, a connection error code or one of ours), never a message. */
  code: string | null;
  /** The controller's own time of the reading that was written or found, when there was one. */
  measuredAt: string | null;
  /** Failed or empty runs in a row, since the last one that wrote or found a row. */
  consecutiveProblems: number;
}

// Plausibility window for a reading before it becomes a row (barracuda, #3432 review). It also catches the still unconfirmed field
// layout (the card's open question: which history field is the pH) and a meq/dKH slip: a value outside is a code in the log, not a row.
export const AQUAWIZ_PH_RANGE = { min: 6.5, max: 9.5 } as const;
export const AQUAWIZ_KH_RANGE = { min: 2, max: 20 } as const;
// The history window asked for (the public client that was checked on a real controller asks for seven days) and how old the newest
// complete reading may be: an offline controller must not write a week-old reading as if it were the news.
const HISTORY_WINDOW_MS = 7 * 86_400_000;
const MAX_READING_AGE_MS = 24 * 3_600_000;
const SOURCE = "AQUAWIZ";

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function inRange(value: number, range: { min: number; max: number }): boolean {
  return value >= range.min && value <= range.max;
}

/** A closed code out of any error: the message is never used, because a database error can quote a value. */
function codeOf(error: unknown): string {
  if (error instanceof AquaWizClientError) return error.code;
  if (error instanceof ConflictException) return "OCCASION_CONFLICT";
  if (error instanceof BadRequestException) return "MEASURED_AT_REJECTED";
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (typeof response === "string" && /^AQUAWIZ_[A-Z_]+$/.test(response))
      return response;
  }
  return "SYNC_FAILED";
}

/**
 * THE HOURLY IMPORT. One sign-in and one history request per run. The history rows carry the KH and the pH of ONE instant, so the row
 * written is the newest one where BOTH are present: two values of different instants are never mixed into one occasion.
 *
 * THE DUPLICATE GUARD IS THE KEY, NOT A LOCK (barracuda, #3432 review): nothing here serialises several API instances or a restart. The
 * occasion's `clientOperationId` is `aquawiz:<serial>:<the controller's time in ms>`, and the unique index on it makes a second write of
 * the same reading come back as "already there". Two instances, a restart and a manual re-run all leave the one row.
 *
 * NO ROW UNLESS EVERYTHING WENT RIGHT: a failed request, an unreadable answer, a missing KH or pH, a stale or implausible value writes
 * nothing; the next run takes the same reading again, because the key is tied to the controller's time.
 *
 * No notification (`recordFromIntegration`), and the log carries closed codes only: never the user name, the password, a token, the
 * serial number or a measured value.
 */
@Injectable()
export class AquaWizSyncService {
  private readonly logger = new Logger(AquaWizSyncService.name);
  private running = false;
  private last: AquaWizSyncRun | null = null;
  private problems = 0;
  private lastSuccessAt: string | null = null;
  private implausible = 0;
  private readonly startedAt = new Date().toISOString();

  constructor(
    private readonly connection: AquaWizConnectionService,
    private readonly measurements: AquariumMeasurementsService,
    @Inject(AQUAWIZ_CLIENT_FACTORY)
    private readonly createClient: AquaWizClientFactory,
  ) {}

  status(): AquaWizSyncState {
    return {
      startedAt: this.startedAt,
      lastRun: this.last,
      lastSuccessAt: this.lastSuccessAt,
      implausibleReadings: this.implausible,
    };
  }

  async runOnce(now: Date = new Date()): Promise<AquaWizSyncRun> {
    if (this.running)
      return this.record(now, "SKIPPED_RUNNING", null, null, false);
    this.running = true;
    try {
      return await this.run(now);
    } finally {
      this.running = false;
    }
  }

  private async run(now: Date): Promise<AquaWizSyncRun> {
    let connection;
    try {
      connection = await this.connection.resolve();
    } catch (error) {
      const code = codeOf(error);
      return this.record(
        now,
        code === "AQUAWIZ_CONNECTION_NOT_CONFIGURED"
          ? "NOT_CONFIGURED"
          : "FAILED",
        code,
        null,
        true,
      );
    }

    let rows;
    try {
      const client = this.createClient();
      await client.connect(connection.username, connection.password);
      rows = await client.readHistory(
        connection.serialNumber,
        new Date(now.getTime() - HISTORY_WINDOW_MS),
      );
    } catch (error) {
      return this.record(now, "FAILED", codeOf(error), null, true);
    }

    // the newest row with BOTH values: rows come oldest first
    const reading = [...rows]
      .reverse()
      .find((row) => row.kh !== null && row.field27 !== null);
    if (!reading || reading.kh === null || reading.field27 === null)
      return this.record(now, "NO_COMPLETE_READING", null, null, true);

    const measuredAt = reading.measuredAt;
    if (now.getTime() - measuredAt.getTime() > MAX_READING_AGE_MS)
      return this.record(now, "STALE_READING", null, measuredAt, true);

    const kh = round3(reading.kh);
    // `field27` is read as the pH after the Home Assistant client; the card keeps the question open until the first real sign-in
    const ph = round3(reading.field27);
    if (!inRange(kh, AQUAWIZ_KH_RANGE) || !inRange(ph, AQUAWIZ_PH_RANGE))
      return this.record(
        now,
        "VALUE_IMPLAUSIBLE",
        !inRange(kh, AQUAWIZ_KH_RANGE) ? "KH_OUT_OF_RANGE" : "PH_OUT_OF_RANGE",
        measuredAt,
        true,
      );

    const input = {
      clientOperationId: `aquawiz:${connection.serialNumber}:${measuredAt.getTime()}`,
      measuredAt: measuredAt.toISOString(),
      source: SOURCE,
      values: [
        { parameterCode: "KH", value: kh },
        { parameterCode: "PH", value: ph },
      ],
    };
    try {
      let written;
      try {
        written = await this.measurements.recordFromIntegration(
          connection.aquariumId,
          input,
        );
      } catch (error) {
        // TWO RUNS AT ONCE (two instances, a restart, a manual re-run) can both pass the repository's look-before-insert, and the loser
        // may then hit the unique index on the occasion's TIME before the one on its key, which answers a conflict instead of "already
        // there". One more try settles it: the key look-up now finds the winner's row. A conflict that stays is a different occasion at
        // the same millisecond, and it is reported as such.
        if (!(error instanceof ConflictException)) throw error;
        written = await this.measurements.recordFromIntegration(
          connection.aquariumId,
          input,
        );
      }
      return this.record(
        now,
        written.created ? "WRITTEN" : "ALREADY_PRESENT",
        null,
        measuredAt,
        false,
      );
    } catch (error) {
      return this.record(now, "FAILED", codeOf(error), measuredAt, true);
    }
  }

  private record(
    now: Date,
    outcome: AquaWizSyncOutcome,
    code: string | null,
    measuredAt: Date | null,
    problem: boolean,
  ): AquaWizSyncRun {
    if (outcome !== "SKIPPED_RUNNING")
      this.problems = problem ? this.problems + 1 : 0;
    const run: AquaWizSyncRun = {
      at: now.toISOString(),
      outcome,
      code,
      measuredAt: measuredAt?.toISOString() ?? null,
      consecutiveProblems: this.problems,
    };
    // a skipped run is not the last real run: it does not overwrite what a monitor reads
    if (outcome !== "SKIPPED_RUNNING") this.last = run;
    if (outcome === "WRITTEN" || outcome === "ALREADY_PRESENT")
      this.lastSuccessAt = run.at;
    if (outcome === "VALUE_IMPLAUSIBLE") this.implausible += 1;
    this.logger.log(
      `AquaWiz sync ${outcome}${code ? ` ${code}` : ""}${measuredAt ? ` (reading ${run.measuredAt})` : ""}`,
    );
    return run;
  }
}
