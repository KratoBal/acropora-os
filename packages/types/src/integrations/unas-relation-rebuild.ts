/**
 * THE DAILY RUNS OF THE RELATION REBUILD, AS THE ADMIN PAGE READS THEM (task os-kapcsolat-ujraepites-futasok, card 3b61bc07).
 *
 * The `UnasRelationRebuildRun` table is written by the rebuild command and its daily scheduler (`unas-kapcsolat-ujraepites.*`); until this page
 * nobody could read it without a database or a container shell. Read only: nothing here writes, and nothing reaches the UNAS shop.
 */

/** One run, as the API sends it: dates as ISO strings, every counter a whole number. */
export interface UnasRelationRebuildRun {
  id: string;
  startedAt: string;
  completedAt: string | null;
  /** The run WROTE (`--apply`); false is a plan. A stopped run is `applied: false` too: see `unasRelationRebuildRunState`. */
  applied: boolean;
  /** The run stopped at the big-change limit. It only happens with `--apply`: a stopped row is a held-back WRITE, not a careful plan. */
  stopped: boolean;
  errorCode: string | null;
  /** All the UNAS relation rows before the run, and how many the plan leaves. The difference is what the limit stands on. */
  rowsBefore: number;
  rowsPlanned: number;
  similarRelationsPlanned: number;
  similarRelationsWritten: number;
  similarRelationsRemoved: number;
  /** A reference whose target is not in our catalogue: DATA LOSS, unlike a self reference or a duplicate (those are left out on purpose and not counted). */
  similarReferencesUnresolved: number;
  accessoryRelationsPlanned: number;
  accessoryRelationsWritten: number;
  accessoryRelationsRemoved: number;
  accessoryReferencesUnresolved: number;
  unreadableSnapshots: number;
  withoutExternalId: number;
}

/** What the scheduler is set to in the API process that answered: the empty page's two different reasons come from here. */
export interface UnasRelationRebuildSchedulerStatus {
  /** `UNAS_RELATION_REBUILD_SCHEDULE_ENABLED` is `true`. */
  enabled: boolean;
  /** The configuration is invalid (the scheduler would refuse to start): the environment value is wrong, not missing. */
  configInvalid: boolean;
  /** The quiet window, in Budapest hours, when the scheduler is on. */
  windowStartHour: number | null;
  windowEndHour: number | null;
}

export interface UnasRelationRebuildRunsResponse {
  scheduler: UnasRelationRebuildSchedulerStatus;
  /** Newest first. */
  runs: UnasRelationRebuildRun[];
}

export type UnasRelationRebuildRunState =
  "ERROR" | "STOPPED" | "APPLIED" | "PLANNED";

/**
 * THE FOUR STATES, AND WHY THE STOPPED ONE HAS ITS OWN. `stopped` and `applied` read together mislead: a stopped run is `applied: false`, so it
 * looks like a plan, but it only stops when it meant to WRITE. An error beats everything (the other fields of a failed run are what it got to).
 */
export function unasRelationRebuildRunState(
  run: Pick<UnasRelationRebuildRun, "errorCode" | "stopped" | "applied">,
): UnasRelationRebuildRunState {
  if (run.errorCode) return "ERROR";
  if (run.stopped) return "STOPPED";
  return run.applied ? "APPLIED" : "PLANNED";
}

/**
 * THE DAILY DRIFT, FROM THE PLANNED RUNS ONLY. After a WRITING run the next one starts from its own result, so its change does not measure the
 * drift; a failed run has no plan. `average` is rounded to a whole row; `largest` is the biggest change either way. Null when there is no plan.
 */
export function unasRelationRebuildDrift(
  runs: readonly Pick<
    UnasRelationRebuildRun,
    "errorCode" | "stopped" | "applied" | "rowsBefore" | "rowsPlanned"
  >[],
): { plans: number; average: number; largest: number } | null {
  const changes = runs
    .filter((run) => unasRelationRebuildRunState(run) === "PLANNED")
    .map((run) => run.rowsPlanned - run.rowsBefore);
  if (changes.length === 0) return null;
  return {
    plans: changes.length,
    // `+ 0` turns a negative zero (Math.round of -0.5) into 0
    average:
      Math.round(changes.reduce((a, b) => a + b, 0) / changes.length) + 0,
    largest: Math.max(...changes.map(Math.abs)),
  };
}

/**
 * WHY THERE IS NOTHING TO SHOW, WHEN THERE IS NOTHING. An empty list alone does not tell "too early" (the scheduler is on, its quiet window has not
 * come, or the process has not run since) from "not set up" (the switch stands nowhere). The to-do is opposite: wait, or decide.
 */
export type UnasRelationRebuildEmptyReason =
  "TOO_EARLY" | "NOT_SWITCHED_ON" | "CONFIG_INVALID";

export function unasRelationRebuildEmptyReason(
  scheduler: UnasRelationRebuildSchedulerStatus,
): UnasRelationRebuildEmptyReason {
  if (scheduler.configInvalid) return "CONFIG_INVALID";
  return scheduler.enabled ? "TOO_EARLY" : "NOT_SWITCHED_ON";
}
