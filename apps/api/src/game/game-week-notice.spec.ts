import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  GAME_DRAW_WINDOW_MS,
  GAME_PRIZE_LEAD_MS,
  gameWeekNotices,
  upcomingWeekNotices,
  weekLabel,
  type GameWeekNoticeQuestion,
} from "./game-week-notice.js";

/*
  THE WEEKLY NOTICE'S DECISIONS (task t-20261205-jatek-heti-jelzes). WHAT TURNS THIS RED: a notice for a week that has a prize, a draw or
  no candidate; a prize notice for a question that opens in more than a day, or for a closed one; a draw notice for an open week or for
  history; a week label that is not "49. hét"; a body that does not say which week, what is missing and where to set it.
*/

const NOW = new Date("2026-12-05T14:00:00Z");
const HOUR = 3_600_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);

const question = (
  over: Partial<GameWeekNoticeQuestion> = {},
): GameWeekNoticeQuestion => ({
  id: "q1",
  week: "2026-W49",
  opensAt: at(8 * HOUR),
  closesAt: at(8 * HOUR + 7 * 24 * HOUR),
  prizeName: null,
  hasWeeklyDraw: false,
  candidateCount: 0,
  undecidedCount: 0,
  ...over,
});

describe("weekLabel", () => {
  it("reads the week key as a Hungarian does", () => {
    assert.equal(weekLabel("2026-W49"), "49. hét");
    assert.equal(weekLabel("2026-W05"), "5. hét");
    assert.equal(weekLabel("különös"), "különös");
  });
});

describe("the prize notice", () => {
  it("is due for a question that opens within a day and has no prize, and says which week, what and where", () => {
    const [notice, ...rest] = gameWeekNotices([question()], NOW);
    assert.equal(rest.length, 0);
    assert.equal(notice?.kind, "PRIZE_MISSING");
    assert.equal(notice?.questionId, "q1");
    assert.match(notice?.body ?? "", /^49\. hét: nincs nyeremény megadva/);
    assert.match(notice?.body ?? "", /Tartalom \/ Nyereményjáték\.$/);
  });

  it("is due exactly at the lead, and for a question that is open already", () => {
    assert.equal(
      gameWeekNotices([question({ opensAt: at(GAME_PRIZE_LEAD_MS) })], NOW)
        .length,
      1,
    );
    assert.equal(
      gameWeekNotices([question({ opensAt: at(-2 * HOUR) })], NOW).length,
      1,
    );
  });

  it("is not due for a question that opens in more than a day, or that has a prize", () => {
    assert.equal(
      gameWeekNotices([question({ opensAt: at(GAME_PRIZE_LEAD_MS + 1) })], NOW)
        .length,
      0,
    );
    assert.equal(
      gameWeekNotices([question({ prizeName: "Phos-Out 4" })], NOW).length,
      0,
    );
  });

  it("counts a blank prize name as no prize", () => {
    assert.equal(
      gameWeekNotices([question({ prizeName: "   " })], NOW).length,
      1,
    );
  });

  it("is never due for a closed question", () => {
    assert.equal(
      gameWeekNotices(
        [question({ opensAt: at(-9 * 24 * HOUR), closesAt: at(-2 * HOUR) })],
        NOW,
      ).filter((n) => n.kind === "PRIZE_MISSING").length,
      0,
    );
  });
});

describe("the draw notice", () => {
  const closed = (over: Partial<GameWeekNoticeQuestion> = {}) =>
    question({
      week: "2026-W48",
      prizeName: "Phos-Out 4",
      opensAt: at(-8 * 24 * HOUR),
      closesAt: at(-HOUR),
      candidateCount: 3,
      ...over,
    });

  it("is due for a closed week with candidates and no weekly draw", () => {
    const [notice, ...rest] = gameWeekNotices([closed()], NOW);
    assert.equal(rest.length, 0);
    assert.equal(notice?.kind, "DRAW_DUE");
    assert.match(notice?.body ?? "", /^48\. hét: lezárt, még nincs sorsolva\./);
    assert.match(notice?.body ?? "", /kétes válaszok/);
    assert.match(notice?.body ?? "", /Tartalom \/ Nyereményjáték\.$/);
  });

  it("is not due for a drawn week, a week without a right confirmed entry, or an open week", () => {
    assert.equal(
      gameWeekNotices([closed({ hasWeeklyDraw: true })], NOW).length,
      0,
    );
    assert.equal(
      gameWeekNotices([closed({ candidateCount: 0 })], NOW).length,
      0,
    );
    assert.equal(
      gameWeekNotices(
        [closed({ closesAt: at(HOUR), candidateCount: 3 })],
        NOW,
      ).filter((n) => n.kind === "DRAW_DUE").length,
      0,
    );
  });

  it("stops at the window: a week closed longer ago is history", () => {
    assert.equal(
      gameWeekNotices([closed({ closesAt: at(-GAME_DRAW_WINDOW_MS) })], NOW)
        .length,
      1,
    );
    assert.equal(
      gameWeekNotices([closed({ closesAt: at(-GAME_DRAW_WINDOW_MS - 1) })], NOW)
        .length,
      0,
    );
  });

  it("gives one notice per case, in the order the questions came", () => {
    const list = gameWeekNotices(
      [closed({ id: "a", week: "2026-W47" }), question({ id: "b" })],
      NOW,
    );
    assert.deepEqual(
      list.map((n) => `${n.questionId}:${n.kind}`),
      ["a:DRAW_DUE", "b:PRIZE_MISSING"],
    );
  });
});

describe("the review notice (doubtful answers and no candidate yet)", () => {
  const closedQuestion = (over: Partial<GameWeekNoticeQuestion> = {}) =>
    question({
      week: "2026-W48",
      prizeName: "Phos-Out 4",
      opensAt: at(-8 * 24 * HOUR),
      closesAt: at(-HOUR),
      ...over,
    });

  it("is due when only doubtful answers wait, and says how many", () => {
    const [notice, ...rest] = gameWeekNotices(
      [closedQuestion({ undecidedCount: 3 })],
      NOW,
    );
    assert.equal(rest.length, 0);
    assert.equal(notice?.kind, "REVIEW_DUE");
    assert.equal(
      notice?.body,
      "48. hét: lezárt, 3 kétes válasz átnézésre vár. Átnézés, aztán sorsolás: Tartalom / Nyereményjáték.",
    );
  });

  it("is not sent when a candidate exists: one draw notice carries the count instead", () => {
    const list = gameWeekNotices(
      [closedQuestion({ candidateCount: 2, undecidedCount: 1 })],
      NOW,
    );
    assert.deepEqual(
      list.map((n) => n.kind),
      ["DRAW_DUE"],
    );
    assert.match(list[0]!.body, /1 kétes válasz átnézésre vár, aztán sorsolás/);
  });

  it("is not due for a week with nothing doubtful, a drawn week, an open week or history", () => {
    assert.equal(gameWeekNotices([closedQuestion()], NOW).length, 0);
    assert.equal(
      gameWeekNotices(
        [closedQuestion({ undecidedCount: 2, hasWeeklyDraw: true })],
        NOW,
      ).length,
      0,
    );
    assert.equal(
      gameWeekNotices(
        [
          closedQuestion({
            undecidedCount: 2,
            closesAt: at(HOUR),
            prizeName: "Díj",
          }),
        ],
        NOW,
      ).length,
      0,
    );
    assert.equal(
      gameWeekNotices(
        [
          closedQuestion({
            undecidedCount: 2,
            closesAt: at(-GAME_DRAW_WINDOW_MS - 1),
          }),
        ],
        NOW,
      ).length,
      0,
    );
  });
});

describe("the upcoming cases (the status read)", () => {
  it("lists the prize case at the lead and the close case, oldest first", () => {
    const list = upcomingWeekNotices(
      [question({ opensAt: at(3 * 24 * HOUR), closesAt: at(10 * 24 * HOUR) })],
      NOW,
    );
    assert.deepEqual(
      list.map((u) => [u.kind, u.dueAt.toISOString()]),
      [
        ["PRIZE_MISSING", at(3 * 24 * HOUR - GAME_PRIZE_LEAD_MS).toISOString()],
        ["DRAW_OR_REVIEW_DUE", at(10 * 24 * HOUR).toISOString()],
      ],
    );
  });

  it("has no prize case for a question with a prize, or one past its lead (that one is due now, not upcoming)", () => {
    const withPrize = upcomingWeekNotices(
      [question({ opensAt: at(3 * 24 * HOUR), prizeName: "Díj" })],
      NOW,
    );
    assert.deepEqual(
      withPrize.map((u) => u.kind),
      ["DRAW_OR_REVIEW_DUE"],
    );
    const pastLead = upcomingWeekNotices(
      [question({ opensAt: at(8 * HOUR) })],
      NOW,
    );
    assert.deepEqual(
      pastLead.map((u) => u.kind),
      ["DRAW_OR_REVIEW_DUE"],
    );
  });

  it("has nothing for a closed question and sorts several questions by the time they fall due", () => {
    assert.equal(
      upcomingWeekNotices([question({ closesAt: at(-HOUR) })], NOW).length,
      0,
    );
    const list = upcomingWeekNotices(
      [
        question({
          id: "late",
          week: "2026-W51",
          opensAt: at(9 * 24 * HOUR),
          closesAt: at(16 * 24 * HOUR),
        }),
        question({
          id: "soon",
          week: "2026-W49",
          opensAt: at(-HOUR),
          closesAt: at(6 * 24 * HOUR),
          prizeName: "Díj",
        }),
      ],
      NOW,
    );
    assert.deepEqual(
      list.map((u) => `${u.week}:${u.kind}`),
      [
        "2026-W49:DRAW_OR_REVIEW_DUE",
        "2026-W51:PRIZE_MISSING",
        "2026-W51:DRAW_OR_REVIEW_DUE",
      ],
    );
  });
});
