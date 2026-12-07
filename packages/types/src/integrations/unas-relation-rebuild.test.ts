import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  unasRelationRebuildDrift,
  unasRelationRebuildEmptyReason,
  unasRelationRebuildRunState,
} from "./unas-relation-rebuild.js";

/*
  THE STATE, THE DRIFT AND THE EMPTY REASON OF THE RELATION REBUILD RUNS. What turns this red: a stopped run read as a plan (it is a held-back write); an
  error not winning over the other fields; the drift counting a WRITING run or a failed run (the next run starts from its own result); the empty page
  saying "too early" where nothing is set up (the to-do is opposite: wait, or decide).
*/
const run = (
  over: Partial<{
    errorCode: string | null;
    stopped: boolean;
    applied: boolean;
    rowsBefore: number;
    rowsPlanned: number;
  }> = {},
) => ({
  errorCode: null,
  stopped: false,
  applied: false,
  rowsBefore: 100,
  rowsPlanned: 100,
  ...over,
});

describe("unasRelationRebuildRunState", () => {
  it("an error beats everything, a stopped run is its own state (not a plan), then written, then planned", () => {
    assert.equal(
      unasRelationRebuildRunState(
        run({ errorCode: "X", stopped: true, applied: true }),
      ),
      "ERROR",
    );
    assert.equal(
      unasRelationRebuildRunState(run({ stopped: true })),
      "STOPPED",
    ); // applied: false, yet NOT a plan
    assert.equal(
      unasRelationRebuildRunState(run({ stopped: true, applied: true })),
      "STOPPED",
    );
    assert.equal(
      unasRelationRebuildRunState(run({ applied: true })),
      "APPLIED",
    );
    assert.equal(unasRelationRebuildRunState(run()), "PLANNED");
  });
});

describe("unasRelationRebuildDrift", () => {
  // the runs are newest first, as the API sends them
  it("three plans in a row: the movement between plans is +3 a step, the gap from the database is +9 (not a daily +6 average)", () => {
    const drift = unasRelationRebuildDrift([
      run({ rowsBefore: 100, rowsPlanned: 109 }),
      run({ rowsBefore: 100, rowsPlanned: 106 }),
      run({ rowsBefore: 100, rowsPlanned: 103 }),
    ]);
    assert.deepEqual(drift, {
      gap: { rowsBefore: 100, rowsPlanned: 109, change: 9 },
      movement: { pairs: 2, average: 3, largest: 3 },
    });
  });

  it("a write between two plans changes rowsBefore: that pair is not counted (the movement across a write is not a movement)", () => {
    const drift = unasRelationRebuildDrift([
      run({ rowsBefore: 110, rowsPlanned: 113 }), // plan after the write
      run({ applied: true, rowsBefore: 100, rowsPlanned: 110 }), // the write
      run({ rowsBefore: 100, rowsPlanned: 104 }), // plan before it
      run({ rowsBefore: 100, rowsPlanned: 101 }),
    ]);
    assert.deepEqual(drift, {
      gap: { rowsBefore: 110, rowsPlanned: 113, change: 3 },
      movement: { pairs: 1, average: 3, largest: 3 }, // only 104 - 101: the pair across the write is dropped
    });
  });

  it("a stopped run writes nothing: it does not break a pair, and it is no plan; a failed run is no plan either", () => {
    const drift = unasRelationRebuildDrift([
      run({ rowsBefore: 100, rowsPlanned: 106 }),
      run({ stopped: true, rowsBefore: 100, rowsPlanned: 900 }),
      run({ errorCode: "BOOM", rowsBefore: 0, rowsPlanned: 0 }),
      run({ rowsBefore: 100, rowsPlanned: 103 }),
    ]);
    assert.deepEqual(drift, {
      gap: { rowsBefore: 100, rowsPlanned: 106, change: 6 },
      movement: { pairs: 1, average: 3, largest: 3 },
    });
  });

  it("the average is a whole row and never a negative zero, the largest counts either way; one plan has a gap but no movement; no plan is null", () => {
    // newest first: 98 -> 103 is -5, 103 -> 102 is +1: the average is -2, the largest 5
    assert.deepEqual(
      unasRelationRebuildDrift([
        run({ rowsPlanned: 98 }),
        run({ rowsPlanned: 103 }),
        run({ rowsPlanned: 102 }),
      ])?.movement,
      { pairs: 2, average: -2, largest: 5 },
    );
    assert.deepEqual(unasRelationRebuildDrift([run({ rowsPlanned: 104 })]), {
      gap: { rowsBefore: 100, rowsPlanned: 104, change: 4 },
      movement: null,
    });
    assert.equal(unasRelationRebuildDrift([]), null);
    assert.equal(unasRelationRebuildDrift([run({ applied: true })]), null);
    // -3 and +2: the average is -0.5, and Math.round(-0.5) is a NEGATIVE zero: it must come out as a plain 0
    const zero = unasRelationRebuildDrift([
      run({ rowsPlanned: 97 }),
      run({ rowsPlanned: 100 }),
      run({ rowsPlanned: 98 }),
    ]);
    assert.ok(Object.is(zero!.movement!.average, 0));
  });
});

describe("unasRelationRebuildEmptyReason", () => {
  it("the switch on is too early, the switch off is not set up, an invalid configuration is its own reason", () => {
    const status = (
      over: Partial<{ enabled: boolean; configInvalid: boolean }>,
    ) => ({
      enabled: false,
      configInvalid: false,
      windowStartHour: null,
      windowEndHour: null,
      ...over,
    });
    assert.equal(
      unasRelationRebuildEmptyReason(status({ enabled: true })),
      "TOO_EARLY",
    );
    assert.equal(unasRelationRebuildEmptyReason(status({})), "NOT_SWITCHED_ON");
    assert.equal(
      unasRelationRebuildEmptyReason(
        status({ enabled: true, configInvalid: true }),
      ),
      "CONFIG_INVALID",
    );
  });
});
