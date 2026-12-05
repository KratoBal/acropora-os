import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  GAME_WEEK_SCHEDULE,
  gameWindowProblems,
  type GameWindowQuestion,
} from "./game.js";

/**
 * THE WEEKLY WINDOW OF THE RULES (task t-20261205-jatek-idoablak-jelzes). MI PIROSÍT:
 *   - today's W49 (opens at the W48 close, 21:00 local, and closes at 22:00 local) not flagged, or flagged with the wrong reason;
 *   - a week laid out exactly as the rules say flagged at all;
 *   - an overlap reported as a mere "not one hour after";
 *   - the answer depending on the order the weeks come in;
 *   - the rules' own table (`apps/jatek/src/lib/jogi-szovegek.ts`) disagreeing with `GAME_WEEK_SCHEDULE`: the two are kept apart
 *     on purpose (the rules are approved text), and this is what keeps them the same.
 */

const codes = (problems: Map<string, { code: string }[]>, id: string) =>
  (problems.get(id) ?? []).map((p) => p.code).sort();

const w48: GameWindowQuestion = {
  id: "w48",
  week: "2026-W48",
  opensAt: "2026-11-28T21:00:00.000Z",
  closesAt: "2026-12-05T20:00:00.000Z",
};

describe("gameWindowProblems", () => {
  it("flags today's W49: it opens at the W48 close (21:00 local, not 22:00) and closes at 22:00 local (not 21:00)", () => {
    const w49: GameWindowQuestion = {
      id: "w49",
      week: "2026-W49",
      opensAt: "2026-12-05T20:00:00.000Z",
      closesAt: "2026-12-12T21:00:00.000Z",
    };
    const problems = gameWindowProblems([w48, w49]);
    assert.deepEqual(codes(problems, "w48"), []);
    assert.deepEqual(codes(problems, "w49"), [
      "CLOSE_NOT_SATURDAY_21",
      "OPEN_NOT_AFTER_GAP",
    ]);
    const text = problems
      .get("w49")!
      .map((p) => p.text)
      .join(" ");
    assert.match(text, /2026\. 12\. 05\. 21:00/);
    assert.match(text, /2026\. 12\. 05\. 22:00/);
    assert.match(text, /2026\. 12\. 12\. 22:00/);
  });

  it("flags nothing on weeks laid out as the rules say, in any order", () => {
    const weeks: GameWindowQuestion[] = [
      w48,
      {
        id: "w49",
        week: "2026-W49",
        opensAt: "2026-12-05T21:00:00.000Z",
        closesAt: "2026-12-12T20:00:00.000Z",
      },
      {
        id: "w50",
        week: "2026-W50",
        opensAt: "2026-12-12T21:00:00.000Z",
        closesAt: "2026-12-19T20:00:00.000Z",
      },
    ];
    assert.equal(gameWindowProblems(weeks).size, 0);
    assert.equal(gameWindowProblems([...weeks].reverse()).size, 0);
  });

  it("calls an opening before the previous close an overlap, and a backwards window what it is", () => {
    const problems = gameWindowProblems([
      w48,
      {
        id: "early",
        week: "2026-W49",
        opensAt: "2026-12-05T18:00:00.000Z",
        closesAt: "2026-12-12T20:00:00.000Z",
      },
      {
        id: "backwards",
        week: "2026-W50",
        opensAt: "2026-12-19T21:00:00.000Z",
        closesAt: "2026-12-12T20:00:00.000Z",
      },
    ]);
    assert.deepEqual(codes(problems, "early"), ["OVERLAP"]);
    assert.ok(codes(problems, "backwards").includes("CLOSES_BEFORE_OPENS"));
  });

  it("the first week has no previous one: it must open on a Saturday at 22:00 local time", () => {
    const problems = gameWindowProblems([
      {
        id: "first",
        week: "2026-W45",
        opensAt: "2026-11-07T20:00:00.000Z",
        closesAt: "2026-11-14T20:00:00.000Z",
      },
    ]);
    assert.deepEqual(codes(problems, "first"), ["OPEN_NOT_AFTER_GAP"]);
  });
});

/**
 * THE RULES' TABLE AGAINST THE CONSTANT. The table rows are read from the approved text ("1. hét", "2026. november 7. 22:00",
 * "2026. november 14. 21:00"), turned into instants in Hungarian local time, and run through `gameWindowProblems`: the rules
 * themselves must raise nothing. The row count is checked first, so a reading that finds nothing cannot pass.
 */
describe("the rules' table and GAME_WEEK_SCHEDULE agree", () => {
  const MONTHS = [
    "január",
    "február",
    "március",
    "április",
    "május",
    "június",
    "július",
    "augusztus",
    "szeptember",
    "október",
    "november",
    "december",
  ];
  /** A Hungarian local date and time as an instant, through the zone's own offset at that moment. */
  function local(text: string): Date {
    const m = /^(\d{4})\. (\p{L}+) (\d{1,2})\. (\d{2}):(\d{2})$/u.exec(text);
    assert.ok(m, `not a date of the rules: ${text}`);
    const [, y, month, d, h, mi] = m;
    const asUtc = Date.UTC(
      Number(y),
      MONTHS.indexOf(month!),
      Number(d),
      Number(h),
      Number(mi),
    );
    const offsetMinutes = (at: number) => {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: GAME_WEEK_SCHEDULE.timeZone,
        timeZoneName: "longOffset",
      }).formatToParts(new Date(at));
      const name = parts.find((p) => p.type === "timeZoneName")!.value;
      const o = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
      return o
        ? (o[1] === "-" ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3]))
        : 0;
    };
    return new Date(asUtc - offsetMinutes(asUtc) * 60 * 1000);
  }

  it("reads the seven rows of section 2, and they raise nothing", () => {
    const text = readFileSync(
      new URL("../../../apps/jatek/src/lib/jogi-szovegek.ts", import.meta.url),
      "utf8",
    );
    const rows = [
      ...text.matchAll(
        /\["(\d)\. hét", "(\d{4}\. \p{L}+ \d{1,2}\. \d{2}:\d{2})", "(\d{4}\. \p{L}+ \d{1,2}\. \d{2}:\d{2})"\]/gu,
      ),
    ];
    assert.equal(
      rows.length,
      7,
      "the rules' table was read (seven weekly rounds)",
    );
    const weeks = rows.map((row) => ({
      id: `rules-${row[1]}`,
      week: `${row[1]}. hét`,
      opensAt: local(row[2]!),
      closesAt: local(row[3]!),
    }));
    const problems = gameWindowProblems(weeks);
    assert.deepEqual(
      [...problems].map(
        ([id, list]) => `${id}: ${list.map((p) => p.text).join(" ")}`,
      ),
      [],
    );
  });
});
