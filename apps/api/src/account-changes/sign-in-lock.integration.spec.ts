import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { SignInAuditRepository } from "../auth/sign-in-audit.repository.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { startOfBudapestDay } from "../dashboard/budapest-day.js";
import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import { AccountChangeRepository } from "./account-change.repository.js";
import type {
  AccessNotice,
  AdminNoticeService,
} from "./admin-notice.service.js";
import { type SignInLock, signInLockNotice } from "./sign-in-lock-notice.js";
import {
  SIGN_IN_LOCK_QUIET_MS,
  SIGN_IN_LOCK_RETRY_MS,
  SignInLockScheduler,
} from "./sign-in-lock.scheduler.js";

/**
 * THE NOTICE OF THE LOCKED SIGN-INS: the words by themselves, then the run over the real lock rows and the real log; who is told how is
 * `account-changes.integration.spec.ts`. Invented accounts, removed afterwards.
 *
 * RED when: an admin's locked account or a locked address says nothing; one colleague who mistyped does; the same lock is told twice, or one that
 * reached nobody is forgotten; the notices follow each other without a pause; a phone rings at night, or the morning does not tell of all of it.
 */
const at = new Date("2026-12-30T23:05:00Z");
let next = 0;
const lock = (
  account: string | null,
  role: "OWNER" | "ADMIN" | "SERVICE" = "SERVICE",
): SignInLock => ({
  id: `l${(next += 1)}`,
  at,
  account: account ? { id: account, name: `Kitalált ${account}`, role } : null,
});

describe("the words about the locked sign-ins", () => {
  it("one or two locks of colleagues are an ordinary day, three are not", () => {
    const two = [lock("Anna"), lock("Béla")];
    assert.equal(signInLockNotice([]), null);
    assert.equal(signInLockNotice(two), null);
    assert.ok(signInLockNotice([...two, lock("Anna")]));
  });

  it("an owner, an admin and an address are told at once", () => {
    for (const one of [lock("A", "OWNER"), lock("A", "ADMIN"), lock(null)])
      assert.deepEqual(signInLockNotice([one])?.subjects, [
        { type: "AuditLog", id: one.id },
      ]);
  });

  it("one line per account, the admins first, with the number and the last time", () => {
    const locks = [
      lock("Anna"),
      lock(null),
      { ...lock("Cili", "ADMIN"), at: new Date("2026-12-30T22:05:00Z") },
      lock("Cili", "ADMIN"),
    ];
    const notice = signInLockNotice(locks)!;
    assert.deepEqual(notice.body.split("\n"), [
      "Zárolt belépés: Kitalált Cili (admin), 2 alkalommal, utoljára 12. 31. 00:05",
      "Címek zárolása túl sok hibás belépés miatt, 1 alkalommal, utoljára 12. 31. 00:05",
      "Zárolt belépés: Kitalált Anna, 1 alkalommal, utoljára 12. 31. 00:05",
      "A zárolás magától feloldódik. Kérdezd meg az érintettet, ő próbálkozott-e.",
    ]);
    assert.equal(notice.subjects.length, 4);
    assert.equal(notice.short, undefined);
  });

  it("what a push cannot hold: its short form names only what it shows", () => {
    const { short, subjects } = signInLockNotice(
      ["A", "B", "C", "D", "E", "A"].map((name) => lock(name)),
    )!;
    assert.equal(subjects.length, 6);
    assert.equal(short!.subjects.length, 5);
    assert.match(short!.body, /és még 1, a teljes lista e-mailben\nA zárolás/);
  });
});

const gate = integrationDatabaseGate(process.env);
const PREFIX = `lock-${Date.now() % 1_000_000}`;
const HOUR = 60 * 60_000;
const NOON = startOfBudapestDay(new Date()).getTime() + 12 * HOUR;

describe(
  "The locked sign-ins on PostgreSQL",
  { skip: gate.mode === "skip" },
  () => {
    const email = (name: string) => `${PREFIX}-${name}@web.example`;
    const signIns = new SignInAuditRepository();
    const log = new NotificationLogRepository();
    const ids: string[] = [];
    const rows = () =>
      prisma.auditLog.findMany({
        where: {
          OR: [
            { entityId: { in: ids } },
            { metadata: { path: ["test"], equals: PREFIX } },
          ],
        },
        select: { id: true },
      });
    const clear = async () => {
      const mine = (await rows()).map(({ id }) => id);
      await prisma.domainEvent.deleteMany({
        where: { aggregateId: { in: mine } },
      });
      await prisma.auditLog.deleteMany({ where: { id: { in: mine } } });
    };

    /** the database may hold other people's locks: only ours are looked at */
    const setup = () => {
      const repository = new AccountChangeRepository();
      const all = repository.locksSince.bind(repository);
      repository.locksSince = async (since) => {
        const mine = new Set((await rows()).map(({ id }) => id));
        return (await all(since)).filter(({ id }) => mine.has(id));
      };
      const told: AccessNotice[] = [];
      const reach = { value: true };
      const scheduler = new SignInLockScheduler(
        repository,
        {
          tell: async (notice: AccessNotice) => {
            told.push(notice);
            await log.recordAccessNotice({
              subjects: notice.subjects,
              channel: "push",
              attempts: [{ userId: "u", delivered: reach.value }],
            });
            return { reached: reach.value ? 1 : 0 };
          },
        } as unknown as AdminNoticeService,
        log,
      );
      // noon by the Budapest clock, whenever the tests run
      let ahead = 0;
      scheduler.now = () => new Date(NOON + ahead);
      const later = (ms: number) => {
        ahead += ms;
      };
      return { scheduler, told, reach, later };
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const [name, role] of [
        ["admin", "ADMIN"],
        ["anna", "SERVICE"],
        ["bela", "SERVICE"],
      ] as const) {
        const { id } = await prisma.user.create({
          data: { email: email(name), displayName: `Kitalált ${name}`, role },
        });
        ids.push(id);
      }
    });
    beforeEach(clear);
    /** a real lock row, moved to noon and `ms` */
    const locked = async (name: "admin" | "anna", ms = 0) => {
      const before = await rows();
      await signIns.accountLocked(email(name), "web");
      const row = (await rows()).find(
        ({ id }) => !before.some((old) => old.id === id),
      );
      await prisma.auditLog.update({
        where: { id: row!.id },
        data: { createdAt: new Date(NOON + ms) },
      });
    };
    after(async () => {
      await clear();
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      await prisma.$disconnect();
    });

    it("tells of an admin's lock once, and gathers the next ones for an hour", async () => {
      const { scheduler, told, later } = setup();
      await locked("anna");
      assert.equal((await scheduler.runOnce()).outcome, "IDLE");
      await locked("admin");
      assert.deepEqual(await scheduler.runOnce(), {
        outcome: "RAN",
        reached: 1,
      });
      assert.match(
        told[0]!.body,
        /^Zárolt belépés: Kitalált admin \(admin\), 1 alkalommal.*\nZárolt belépés: Kitalált anna, /,
      );

      await locked("admin");
      await locked("admin");
      later(SIGN_IN_LOCK_QUIET_MS - 1000);
      assert.equal((await scheduler.runOnce()).outcome, "WAITING");
      later(1000);
      assert.equal((await scheduler.runOnce()).outcome, "RAN");
      assert.match(
        told[1]!.body,
        /^Zárolt belépés: Kitalált admin \(admin\), 2 alkalommal/,
      );
      assert.doesNotMatch(told[1]!.body, /anna/);
      later(SIGN_IN_LOCK_QUIET_MS);
      assert.equal((await scheduler.runOnce()).outcome, "IDLE");
    });

    it("reads a locked address, which has no account", async () => {
      const { scheduler, told } = setup();
      const from = new Date();
      await signIns.addressLocked("web");
      const row = await prisma.auditLog.findFirstOrThrow({
        where: { action: "auth.address-locked", createdAt: { gte: from } },
        orderBy: { createdAt: "desc" },
      });
      await prisma.auditLog.update({
        where: { id: row.id },
        data: { metadata: { test: PREFIX }, createdAt: new Date(NOON) },
      });
      assert.equal((await scheduler.runOnce()).outcome, "RAN");
      assert.match(
        told[0]!.body,
        /^Címek zárolása túl sok hibás belépés miatt, 1 .*\nA zárolás magától feloldódik\.$/,
      );
    });

    it("not at night: the morning tells of all of it, the afternoon of the last two hours", async () => {
      const { scheduler, told, later } = setup();
      later(10 * HOUR);
      await locked("admin", 10 * HOUR - 60_000);
      assert.equal((await scheduler.runOnce()).outcome, "WAITING");
      later(10 * HOUR - 60_000);
      assert.equal((await scheduler.runOnce()).outcome, "WAITING");
      later(60_000);
      assert.equal((await scheduler.runOnce()).outcome, "RAN");
      assert.match(told[0]!.body, /\(admin\), 1 alkalommal/);
      // 13:00 the next day, a lock of 10:30
      await locked("admin", 22.5 * HOUR);
      later(5 * HOUR);
      assert.equal((await scheduler.runOnce()).outcome, "IDLE");
    });

    it("reached nobody: told again a quarter of an hour later, an old one no more", async () => {
      const { scheduler, told, reach, later } = setup();
      await locked("admin");
      reach.value = false;
      assert.deepEqual(await scheduler.runOnce(), {
        outcome: "RAN",
        reached: 0,
      });
      assert.equal((await scheduler.runOnce()).outcome, "WAITING");
      later(SIGN_IN_LOCK_RETRY_MS);
      assert.equal((await scheduler.runOnce()).outcome, "RAN");
      assert.equal(told.length, 2);
      later(2 * SIGN_IN_LOCK_QUIET_MS);
      assert.equal((await scheduler.runOnce()).outcome, "IDLE");
    });
  },
);
