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
  it("counts the planned runs only: not a writing run, not a stopped one, not a failed one", () => {
    const drift = unasRelationRebuildDrift([
      run({ rowsBefore: 100, rowsPlanned: 104 }), // +4
      run({ rowsBefore: 104, rowsPlanned: 99 }), // -5
      run({ applied: true, rowsBefore: 99, rowsPlanned: 500 }), // a write: not drift
      run({ stopped: true, rowsBefore: 99, rowsPlanned: 900 }), // held back: not a plan
      run({ errorCode: "BOOM", rowsBefore: 0, rowsPlanned: 0 }), // failed: no plan
    ]);
    assert.deepEqual(drift, { plans: 2, average: 0, largest: 5 }); // (4 - 5) / 2 = -0.5 rounds to 0 ... and the biggest either way is 5
  });

  it("rounds the average to a whole row and is null with no plan", () => {
    assert.deepEqual(
      unasRelationRebuildDrift([
        run({ rowsPlanned: 103 }),
        run({ rowsPlanned: 106 }),
      ]),
      { plans: 2, average: 5, largest: 6 },
    );
    assert.equal(unasRelationRebuildDrift([]), null);
    assert.equal(unasRelationRebuildDrift([run({ applied: true })]), null);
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
