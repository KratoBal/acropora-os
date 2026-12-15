import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import type {
  NotificationsService,
  SourcingReminderNotice,
} from "../notifications/notifications.service.js";
import type { SourcingReminderCandidate } from "./sourcing-reminder.rules.js";
import {
  inSourcingReminderWindow,
  SourcingReminderScheduler,
} from "./sourcing-reminder.scheduler.js";
import type { SourcingRequestsRepository } from "./sourcing-requests.repository.js";

/*
  THE SOURCING REMINDERS' RUN (beszerzes-s4), with the database and the phone replaced. WHAT TURNS THIS RED: a push at
  night (the window read in UTC instead of Budapest); a signal the log already holds as told pushed again; a push not
  carrying its signals to the log; a run that reached no device counted as delivered; a database error escaping the run.
*/
const DAY = 24 * 60 * 60 * 1000;

function scheduler(input: {
  candidates: SourcingReminderCandidate[];
  told?: string[];
  sent?: number;
  failRead?: boolean;
  now: Date;
}) {
  const sent: SourcingReminderNotice[] = [];
  const repository = {
    reminderCandidates: async () => {
      if (input.failRead) throw new Error("db down");
      return input.candidates;
    },
  } satisfies Pick<SourcingRequestsRepository, "reminderCandidates">;
  const notifications = {
    deliverSourcingReminder: async (notice: SourcingReminderNotice) => {
      sent.push(notice);
      return { sent: input.sent ?? 1, retired: 0, failed: 0 };
    },
  } satisfies Pick<NotificationsService, "deliverSourcingReminder">;
  const log = {
    sourcingRemindersTold: async () => new Set(input.told ?? []),
  } satisfies Pick<NotificationLogRepository, "sourcingRemindersTold">;
  const s = new SourcingReminderScheduler(
    repository as unknown as SourcingRequestsRepository,
    notifications as unknown as NotificationsService,
    log as unknown as NotificationLogRepository,
  );
  s.now = () => input.now;
  return { s, sent };
}

// 10:00 UTC is 11:00 in Budapest (CET): inside the window
const NOON = new Date("2026-12-15T10:00:00Z");
const overdue = (
  itemId: string,
  requestId: string,
): SourcingReminderCandidate => ({
  itemId,
  requestId,
  ownerId: "luca",
  contactName: "Kitalált Vevő",
  subject: "Tárgy",
  status: "ORDERED",
  expectedArrivalOn: "2026-12-10",
  statusChangedAt: new Date(NOON.getTime() - 10 * DAY),
});

describe("the sending window", () => {
  it("is 09:00 to 20:00 in Budapest, not in UTC", () => {
    // 07:30 UTC = 08:30 Budapest (closed); 08:00 UTC = 09:00 (open); 18:59 UTC = 19:59 (open); 19:00 UTC = 20:00 (closed)
    assert.equal(
      inSourcingReminderWindow(new Date("2026-12-15T07:30:00Z")),
      false,
    );
    assert.equal(
      inSourcingReminderWindow(new Date("2026-12-15T08:00:00Z")),
      true,
    );
    assert.equal(
      inSourcingReminderWindow(new Date("2026-12-15T18:59:00Z")),
      true,
    );
    assert.equal(
      inSourcingReminderWindow(new Date("2026-12-15T19:00:00Z")),
      false,
    );
  });

  it("outside it, nothing is read or sent", async () => {
    const { s, sent } = scheduler({
      candidates: [overdue("i1", "R1")],
      now: new Date("2026-12-15T21:00:00Z"),
    });
    const run = await s.runOnce();
    assert.equal(run.outcome, "OUTSIDE_WINDOW");
    assert.equal(sent.length, 0);
  });
});

describe("one run", () => {
  it("pushes what is due and not told, with its signals for the log", async () => {
    const { s, sent } = scheduler({
      candidates: [overdue("i1", "R1"), overdue("i2", "R2")],
      told: ["i2|OVERDUE|2026-12-10"],
      now: NOON,
    });
    const run = await s.runOnce();
    assert.deepEqual(run, {
      outcome: "RAN",
      due: 1,
      pushes: 1,
      delivered: 1,
      deferred: 0,
    });
    assert.deepEqual(sent, [
      {
        ownerId: "luca",
        requestId: "R1",
        title: "Beszerzés: lejárt a várható érkezés",
        body: "Kitalált Vevő: Tárgy",
        reminders: [{ itemId: "i1", kind: "OVERDUE", cycle: "2026-12-10" }],
      },
    ]);
  });

  it("everything told: idle, no push", async () => {
    const { s, sent } = scheduler({
      candidates: [overdue("i1", "R1")],
      told: ["i1|OVERDUE|2026-12-10"],
      now: NOON,
    });
    assert.equal((await s.runOnce()).outcome, "IDLE");
    assert.equal(sent.length, 0);
  });

  it("a push that reached no device is not counted as delivered", async () => {
    const { s } = scheduler({
      candidates: [overdue("i1", "R1")],
      sent: 0,
      now: NOON,
    });
    const run = await s.runOnce();
    assert.equal(run.pushes, 1);
    assert.equal(run.delivered, 0);
  });

  it("a database error ends the run as FAILED, it does not escape", async () => {
    const { s, sent } = scheduler({
      candidates: [],
      failRead: true,
      now: NOON,
    });
    assert.equal((await s.runOnce()).outcome, "FAILED");
    assert.equal(sent.length, 0);
  });
});
