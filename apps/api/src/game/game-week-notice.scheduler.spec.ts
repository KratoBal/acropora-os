import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  GameWeekNoticeScheduler,
  gameWeekNoticeAuto,
} from "./game-week-notice.scheduler.js";
import type { GameWeekNoticeQuestion } from "./game-week-notice.js";

/*
  THE WEEKLY NOTICE SCHEDULER (task t-20261205-jatek-heti-jelzes). WHAT TURNS THIS RED: the switch defaulting to on, or anything but "on"
  starting it; a read or a push while it is off; a push to a user who does not hold the role, or when nobody does; a second push for a case
  the log says was told; a push for a case the log does not know; an error escaping the run, or its message (it can quote a value)
  reaching the log; any write to the game tables (the fake admin has no write method: a call would throw and turn the run FAILED).
*/

const NOW = new Date("2026-12-05T14:00:00Z");
const HOUR = 3_600_000;

const missingPrize: GameWeekNoticeQuestion = {
  id: "q49",
  week: "2026-W49",
  opensAt: new Date(NOW.getTime() + 8 * HOUR),
  closesAt: new Date(NOW.getTime() + 8 * HOUR + 7 * 24 * HOUR),
  prizeName: null,
  hasWeeklyDraw: false,
  candidateCount: 0,
  undecidedCount: 0,
};
const drawDue: GameWeekNoticeQuestion = {
  id: "q48",
  week: "2026-W48",
  opensAt: new Date(NOW.getTime() - 8 * 24 * HOUR),
  closesAt: new Date(NOW.getTime() - HOUR),
  prizeName: "Phos-Out 4",
  hasWeeklyDraw: false,
  candidateCount: 2,
  undecidedCount: 0,
};

function build(options: {
  facts?: GameWeekNoticeQuestion[];
  told?: string[];
  roleUserIds?: string[];
  sent?: number;
  factsFail?: boolean;
  env?: NodeJS.ProcessEnv;
}) {
  const reads: string[] = [];
  const pushes: {
    questionId: string;
    kind: string;
    userIds: readonly string[];
    title: string;
    body: string;
  }[] = [];
  const roleQueries: unknown[] = [];
  const told = new Set(options.told ?? []);
  const admin = {
    weekNoticeFacts: async () => {
      reads.push("facts");
      if (options.factsFail)
        throw Object.assign(new Error("secret value 12345"), { code: "P2024" });
      return options.facts ?? [];
    },
  };
  const notifications = {
    deliverGameWeekNotice: async (n: (typeof pushes)[number]) => {
      pushes.push(n);
      const sent = options.sent ?? 1;
      if (sent > 0) told.add(`${n.questionId}:${n.kind}`);
      return { sent, retired: 0, failed: 0 };
    },
  };
  const log = {
    gameWeekNoticeDelivered: async (questionId: string, kind: string) =>
      told.has(`${questionId}:${kind}`),
  };
  const s = new GameWeekNoticeScheduler(
    admin as never,
    notifications as never,
    log as never,
  );
  s.environment = options.env ?? { JATEK_WEEK_NOTICE_AUTO: "on" };
  s.now = () => NOW;
  s.database = {
    userNotificationRole: {
      findMany: async (args: unknown) => {
        roleQueries.push(args);
        return (options.roleUserIds ?? ["u1", "u2"]).map((userId) => ({
          userId,
        }));
      },
    },
  } as never;
  const logged: string[] = [];
  (s as unknown as { logger: unknown }).logger = {
    log: (m: string) => logged.push(m),
    warn: (m: string) => logged.push(m),
    error: (m: string) => logged.push(m),
  };
  return { s, reads, pushes, roleQueries, logged };
}

describe("the weekly notice switch", () => {
  it("is off by default; only 'on' starts it", () => {
    assert.deepEqual(
      [
        gameWeekNoticeAuto({}),
        gameWeekNoticeAuto({ JATEK_WEEK_NOTICE_AUTO: "on" }),
        gameWeekNoticeAuto({ JATEK_WEEK_NOTICE_AUTO: " ON " }),
        gameWeekNoticeAuto({ JATEK_WEEK_NOTICE_AUTO: "true" }),
        gameWeekNoticeAuto({ JATEK_WEEK_NOTICE_AUTO: "off" }),
      ],
      [false, true, true, false, false],
    );
  });

  it("reads and sends nothing while it is off", async () => {
    const { s, reads, pushes } = build({ facts: [missingPrize], env: {} });
    assert.deepEqual(await s.runOnce(), {
      outcome: "OFF",
      due: 0,
      delivered: 0,
    });
    assert.equal(reads.length + pushes.length, 0);
  });
});

describe("the weekly notice run", () => {
  it("is idle when no week needs a person", async () => {
    const { s, pushes } = build({
      facts: [{ ...missingPrize, prizeName: "Díj" }],
    });
    assert.deepEqual(await s.runOnce(), {
      outcome: "IDLE",
      due: 0,
      delivered: 0,
    });
    assert.equal(pushes.length, 0);
  });

  it("sends one push per due case to the role holders, with the case's own title and body", async () => {
    const { s, pushes, roleQueries } = build({
      facts: [drawDue, missingPrize],
    });
    assert.deepEqual(await s.runOnce(), {
      outcome: "RAN",
      due: 2,
      delivered: 2,
    });
    assert.deepEqual(
      pushes.map((p) => [p.questionId, p.kind, [...p.userIds]]),
      [
        ["q48", "DRAW_DUE", ["u1", "u2"]],
        ["q49", "PRIZE_MISSING", ["u1", "u2"]],
      ],
    );
    assert.match(pushes[0]!.body, /^48\. hét: lezárt/);
    assert.match(pushes[1]!.body, /^49\. hét: nincs nyeremény/);
    // the role holders are read once per run, only the active ones holding THIS role
    assert.equal(roleQueries.length, 1);
    assert.deepEqual((roleQueries[0] as { where: unknown }).where, {
      role: "GAME_WEEK_NOTICE",
      user: { isActive: true },
    });
  });

  it("sends a review notice for a closed week with only doubtful answers", async () => {
    const { s, pushes } = build({
      facts: [{ ...drawDue, candidateCount: 0, undecidedCount: 2 }],
    });
    assert.deepEqual(await s.runOnce(), {
      outcome: "RAN",
      due: 1,
      delivered: 1,
    });
    assert.equal(pushes[0]?.kind, "REVIEW_DUE");
    assert.match(
      pushes[0]!.body,
      /^48\. hét: lezárt, 2 kétes válasz átnézésre vár/,
    );
  });

  it("does not send a case the log says was told, and the next run is quiet", async () => {
    const { s, pushes } = build({
      facts: [drawDue, missingPrize],
      told: ["q48:DRAW_DUE"],
    });
    assert.deepEqual(await s.runOnce(), {
      outcome: "RAN",
      due: 1,
      delivered: 1,
    });
    assert.deepEqual(
      pushes.map((p) => p.questionId),
      ["q49"],
    );
    assert.deepEqual(await s.runOnce(), {
      outcome: "RAN",
      due: 0,
      delivered: 0,
    });
    assert.equal(pushes.length, 1);
  });

  it("tries again at the next run when nobody was reached", async () => {
    const { s, pushes } = build({ facts: [missingPrize], sent: 0 });
    assert.deepEqual(await s.runOnce(), {
      outcome: "RAN",
      due: 1,
      delivered: 0,
    });
    assert.deepEqual(await s.runOnce(), {
      outcome: "RAN",
      due: 1,
      delivered: 0,
    });
    assert.equal(pushes.length, 2);
  });

  it("sends nothing when nobody holds the role, and says so once", async () => {
    const { s, pushes, logged } = build({
      facts: [drawDue, missingPrize],
      roleUserIds: [],
    });
    await s.runOnce();
    await s.runOnce();
    assert.equal(pushes.length, 0);
    assert.equal(
      logged.filter((m) => m === "GAME_WEEK_NOTICE_NO_RECIPIENTS").length,
      1,
    );
  });

  it("never lets an error out, and logs only its kind and code", async () => {
    const { s, logged } = build({ factsFail: true });
    assert.deepEqual(await s.runOnce(), {
      outcome: "FAILED",
      due: 0,
      delivered: 0,
    });
    assert.deepEqual(logged, ["Game weekly notice failed: Error P2024"]);
    assert.ok(!logged.join().includes("12345"));
  });
});
