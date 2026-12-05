import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import { GameAdminService } from "./game-admin.service.js";
import { gameWeekNotices } from "./game-week-notice.js";
import { GameService } from "./game.service.js";

const gate = integrationDatabaseGate(process.env);
const WEEKS = [
  "1999-W20",
  "1999-W21",
  "1999-W22",
  "1999-W23",
  "1999-W24",
  "1999-W25",
];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date("1999-06-01T12:00:00Z");

async function removeLeftovers() {
  const questions = await prisma.gameQuestion.findMany({
    where: { week: { in: WEEKS } },
    select: { id: true },
  });
  const ids = questions.map((q) => q.id);
  await prisma.domainEvent.deleteMany({
    where: { aggregateType: "GameQuestion", aggregateId: { in: ids } },
  });
  await prisma.gameDraw.deleteMany({ where: { questionId: { in: ids } } });
  await prisma.gameEntry.deleteMany({ where: { questionId: { in: ids } } });
  await prisma.gameQuestion.deleteMany({ where: { id: { in: ids } } });
}

/*
  THE WEEKLY NOTICE ON THE REAL SCHEMA (task t-20261205-jatek-heti-jelzes). What turns this red: the facts query missing the draw's own
  candidates (an unconfirmed entry, or a manual "wrong" decision, counted); a week that has a weekly draw reported as due; history older
  than the window read; the log's "told" answer true for a row that holds only failures, or for the other case of the same question.
*/
describe(
  "the giveaway's weekly notice on the database",
  { skip: gate.mode === "skip" },
  () => {
    const ids: Record<string, string> = {};
    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      const make = async (
        week: string,
        opensAt: Date,
        closesAt: Date,
        prizeName: string | null,
        type: "TEXT" | "CHOICE" = "TEXT",
      ) => {
        const row = await prisma.gameQuestion.create({
          data: {
            week,
            type,
            prompt: "Próba",
            acceptedAnswers: ["igen"],
            opensAt,
            closesAt,
            prizeName,
          },
        });
        ids[week] = row.id;
        return row;
      };
      // W20: opens in 5 hours, no prize. W21: closed an hour ago, three entries of which two count. W22: closed, has a weekly draw.
      // W23: closed 20 days ago (history).
      await make(
        WEEKS[0]!,
        new Date(NOW.getTime() + 5 * HOUR),
        new Date(NOW.getTime() + 5 * HOUR + 7 * DAY),
        null,
      );
      const due = await make(
        WEEKS[1]!,
        new Date(NOW.getTime() - 8 * DAY),
        new Date(NOW.getTime() - HOUR),
        "Díj",
      );
      const drawn = await make(
        WEEKS[2]!,
        new Date(NOW.getTime() - 9 * DAY),
        new Date(NOW.getTime() - 2 * HOUR),
        "Díj",
      );
      await make(
        WEEKS[3]!,
        new Date(NOW.getTime() - 28 * DAY),
        new Date(NOW.getTime() - 20 * DAY),
        "Díj",
      );
      // W24 (TEXT): closed, only doubtful answers: two wait for a person, one was decided, one is unconfirmed. W25 (CHOICE): a wrong choice is not doubtful.
      const review = await make(
        WEEKS[4]!,
        new Date(NOW.getTime() - 7 * DAY),
        new Date(NOW.getTime() - 3 * HOUR),
        "Díj",
      );
      const choice = await make(
        WEEKS[5]!,
        new Date(NOW.getTime() - 6 * DAY),
        new Date(NOW.getTime() - 3 * HOUR),
        "Díj",
        "CHOICE",
      );
      let n = 0;
      const entry = (
        questionId: string,
        email: string,
        over: {
          confirmedAt?: Date | null;
          manualCorrect?: boolean | null;
          autoCorrect?: boolean;
        },
      ) =>
        prisma.gameEntry.create({
          data: {
            questionId,
            email,
            name: "Próba",
            answer: "igen",
            autoCorrect: over.autoCorrect ?? true,
            confirmTokenHash: `week-notice-it-${++n}-${Date.now()}`,
            confirmedAt: over.confirmedAt ?? null,
            manualCorrect: over.manualCorrect ?? null,
          },
        });
      const confirmed = new Date(NOW.getTime() - 3 * DAY);
      await entry(due.id, "wn-a@x.hu", { confirmedAt: confirmed });
      await entry(due.id, "wn-b@x.hu", { confirmedAt: confirmed });
      await entry(due.id, "wn-c@x.hu", {}); // not confirmed: not a candidate
      await entry(due.id, "wn-d@x.hu", {
        confirmedAt: confirmed,
        manualCorrect: false,
      }); // a person's "wrong": not a candidate
      await entry(due.id, "wn-f@x.hu", {
        confirmedAt: confirmed,
        autoCorrect: false,
      }); // doubtful, undecided: counted as undecided, not as a candidate
      await entry(review.id, "wn-g@x.hu", {
        confirmedAt: confirmed,
        autoCorrect: false,
      });
      await entry(review.id, "wn-h@x.hu", {
        confirmedAt: confirmed,
        autoCorrect: false,
      });
      await entry(review.id, "wn-i@x.hu", {
        confirmedAt: confirmed,
        autoCorrect: false,
        manualCorrect: false,
      }); // decided wrong: out
      await entry(review.id, "wn-j@x.hu", { autoCorrect: false }); // unconfirmed: out
      await entry(choice.id, "wn-k@x.hu", {
        confirmedAt: confirmed,
        autoCorrect: false,
      }); // a wrong choice is not doubtful
      await entry(drawn.id, "wn-e@x.hu", { confirmedAt: confirmed });
      await prisma.gameDraw.create({
        data: {
          kind: "WEEKLY",
          questionId: drawn.id,
          seed: "week-notice-it",
          candidates: [],
          tickets: 0,
          createdById: "week-notice-it",
        },
      });
    });
    after(async () => {
      if (gate.mode === "run") await removeLeftovers();
    });

    it("reads the draw's own candidates and the window, and the notices follow", async () => {
      const admin = new GameAdminService(new GameService(null, {}));
      const mine = (await admin.weekNoticeFacts(NOW)).filter((q) =>
        WEEKS.includes(q.week),
      );
      // oldest opening first (the query's order); W23 is history and is not read at all
      assert.deepEqual(
        mine.map((q) => [
          q.week,
          q.hasWeeklyDraw,
          q.candidateCount,
          q.undecidedCount,
        ]),
        [
          ["1999-W22", true, 0, 0],
          ["1999-W21", false, 2, 1],
          ["1999-W24", false, 0, 2],
          ["1999-W25", false, 0, 0],
          ["1999-W20", false, 0, 0],
        ],
      );
      assert.deepEqual(
        gameWeekNotices(mine, NOW).map((x) => [x.week, x.kind]),
        [
          ["1999-W21", "DRAW_DUE"],
          ["1999-W24", "REVIEW_DUE"],
          ["1999-W20", "PRIZE_MISSING"],
        ],
      );
    });

    it("tells a told case from an untold one", async () => {
      const log = new NotificationLogRepository();
      const q = ids["1999-W21"]!;
      assert.equal(await log.gameWeekNoticeDelivered(q, "DRAW_DUE"), false);
      // a row that holds only a refusal is not "told": the next run tries again
      await log.recordGameWeekNotice({
        questionId: q,
        kind: "DRAW_DUE",
        attempts: [
          { userId: "u1", delivered: false, reason: "BadDeviceToken" },
        ],
      });
      assert.equal(await log.gameWeekNoticeDelivered(q, "DRAW_DUE"), false);
      await log.recordGameWeekNotice({
        questionId: q,
        kind: "DRAW_DUE",
        attempts: [{ userId: "u1", delivered: true }],
      });
      assert.equal(await log.gameWeekNoticeDelivered(q, "DRAW_DUE"), true);
      // the other case of the same question, and another question, stay untold
      assert.equal(
        await log.gameWeekNoticeDelivered(q, "PRIZE_MISSING"),
        false,
      );
      assert.equal(
        await log.gameWeekNoticeDelivered(ids["1999-W20"]!, "DRAW_DUE"),
        false,
      );
    });
  },
);
