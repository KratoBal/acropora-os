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
 * TWO NUMBERS FROM THE PLANNED RUNS, AND THEY ARE NOT THE SAME NUMBER (barracuda on #3305).
 *
 * A plan WRITES NOTHING, so with several plans in a row every `rowsBefore` is the same database state, and `rowsPlanned - rowsBefore` of the
 * latest plan is everything that has piled up since the last WRITE: after ten days of plans it is the sum of ten days, not one day's change.
 *  - `gap`: the latest plan's `rowsPlanned - rowsBefore`: how far the UNAS side is from the database as of the latest plan. THE BIG-CHANGE LIMIT
 *    STANDS ON THIS NUMBER (a run stops when its change is above the limit).
 *  - `movement`: the change from one plan to the next, `rowsPlanned` of the newer minus `rowsPlanned` of the older: the UNAS side's movement between
 *    two runs (a day, with one run a day). Only between two plans (runs ARE newest first) whose `rowsBefore` is the same: that is what proves nothing
 *    was written between them. A write between them changes `rowsBefore`, so the pair is dropped; a stopped run (it writes nothing) does not break one.
 * `average` is rounded to a whole row (and never a negative zero); `largest` is the biggest movement either way. Null when there is no plan; `movement`
 * is null when there is no such pair.
 */
export function unasRelationRebuildDrift(
  runs: readonly Pick<
    UnasRelationRebuildRun,
    "errorCode" | "stopped" | "applied" | "rowsBefore" | "rowsPlanned"
  >[],
): {
  gap: { rowsBefore: number; rowsPlanned: number; change: number };
  movement: { pairs: number; average: number; largest: number } | null;
} | null {
  const plans = runs.filter(
    (run) => unasRelationRebuildRunState(run) === "PLANNED",
  );
  const latest = plans[0];
  if (!latest) return null;
  const changes: number[] = [];
  for (let i = 0; i + 1 < plans.length; i++)
    if (plans[i]!.rowsBefore === plans[i + 1]!.rowsBefore)
      changes.push(plans[i]!.rowsPlanned - plans[i + 1]!.rowsPlanned);
  return {
    gap: {
      rowsBefore: latest.rowsBefore,
      rowsPlanned: latest.rowsPlanned,
      change: latest.rowsPlanned - latest.rowsBefore,
    },
    movement: changes.length
      ? {
          pairs: changes.length,
          // `+ 0` turns a negative zero (Math.round of -0.5) into 0
          average:
            Math.round(changes.reduce((a, b) => a + b, 0) / changes.length) + 0,
          largest: Math.max(...changes.map(Math.abs)),
        }
      : null,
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
