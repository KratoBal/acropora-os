import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  budapestDayKey,
  startOfBudapestDay,
  parseBudapestTime,
} from "./budapest-day.js";

describe("Budapest calendar days", () => {
  it("an instant after midnight Budapest time is already the next day", () => {
    // 23:30 UTC on 30 Sep = 01:30 on 1 Oct in Budapest (CEST, +2)
    assert.equal(
      budapestDayKey(new Date("2026-09-30T23:30:00Z")),
      "2026-10-01",
    );
    assert.equal(
      budapestDayKey(new Date("2026-09-30T21:59:59Z")),
      "2026-09-30",
    );
  });

  it("the start of a summer and a winter day", () => {
    const now = new Date("2026-10-01T10:00:00Z");
    assert.equal(
      startOfBudapestDay(now).toISOString(),
      "2026-09-30T22:00:00.000Z",
    );
    assert.equal(
      startOfBudapestDay(now, 1).toISOString(),
      "2026-10-01T22:00:00.000Z",
    );
    const winter = new Date("2026-12-10T10:00:00Z");
    assert.equal(
      startOfBudapestDay(winter).toISOString(),
      "2026-12-09T23:00:00.000Z",
    );
  });

  it("crosses both DST changes correctly", () => {
    // clocks go back on 25 Oct 2026: the 26th starts at 23:00 UTC on the 25th
    const beforeBack = new Date("2026-10-24T12:00:00Z");
    assert.equal(
      startOfBudapestDay(beforeBack, 1).toISOString(),
      "2026-10-24T22:00:00.000Z",
    );
    assert.equal(
      startOfBudapestDay(beforeBack, 2).toISOString(),
      "2026-10-25T23:00:00.000Z",
    );
    // clocks go forward on 29 Mar 2026
    const beforeForward = new Date("2026-03-28T12:00:00Z");
    assert.equal(
      startOfBudapestDay(beforeForward, 1).toISOString(),
      "2026-03-28T23:00:00.000Z",
    );
    assert.equal(
      startOfBudapestDay(beforeForward, 2).toISOString(),
      "2026-03-29T22:00:00.000Z",
    );
  });
});

describe("parseBudapestTime", () => {
  // WHAT TURNS IT RED: a time without a zone is read as UTC, or the offset of the wrong side of a clock change is used.
  it("reads a time without a zone as Budapest's, and one with a zone as it stands", () => {
    for (const [text, instant] of [
      ["2027-01-01T22:32:48", "2027-01-01T21:32:48.000Z"],
      ["2026-12-17T09:39:03.219298038", "2026-12-17T08:39:03.219Z"],
      ["2026-07-01T10:00:00", "2026-07-01T08:00:00.000Z"],
      ["2026-10-25T01:30:00", "2026-10-24T23:30:00.000Z"],
      ["2026-10-25T04:00:00", "2026-10-25T03:00:00.000Z"],
      ["2026-03-29T04:00:00", "2026-03-29T02:00:00.000Z"],
      ["2027-01-01T21:32:48Z", "2027-01-01T21:32:48.000Z"],
      ["2027-01-01T22:32:48+01:00", "2027-01-01T21:32:48.000Z"],
    ] as const)
      assert.equal(parseBudapestTime(text)?.toISOString(), instant, text);
    assert.equal(parseBudapestTime("tegnap"), null);
  });
});
