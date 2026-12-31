import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import {
  ADDRESS_LOCK_ROWS_PER_HOUR,
  SignInAuditRepository,
} from "../auth/sign-in-audit.repository.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import type { MailSender } from "../notifications/mail/mail.port.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import { main } from "../tasks/service-token.cli.js";
import { ServiceTokenRepository } from "../tasks/service-token.repository.js";
import { UsersRepository } from "../users/users.repository.js";
import { startOfBudapestDay } from "../dashboard/budapest-day.js";
import { AccountChangeRepository } from "./account-change.repository.js";
import {
  ACCOUNT_CHANGE_RETRY_MS,
  AccountChangeScheduler,
} from "./account-change.scheduler.js";
import { AdminNoticeService } from "./admin-notice.service.js";

/**
 * THE ACCOUNT CHANGES AND THE SIGN-IN ROWS ON POSTGRESQL: what a fake cannot prove. The change is made by the real `UsersRepository`, so the
 * action's name and the shape of its row are the ones in use; the push is a fake that writes the real log.
 *
 * Invented data only, under a prefix, removed afterwards.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = `acct-chg-${Date.now() % 1_000_000}`;
/** Today by the Budapest clock, whenever the tests run. */
const today = (hour: number) =>
  new Date(startOfBudapestDay(new Date()).getTime() + hour * 60 * 60_000);

describe(
  "Account changes on PostgreSQL",
  { skip: gate.mode === "skip" },
  () => {
    const email = (name: string) =>
      `${PREFIX}-${name}@web.example`.toLowerCase();
    const users = new UsersRepository();
    const log = new NotificationLogRepository();
    const ids: string[] = [];
    let admin = "";
    let left = "";
    let withPhone = "";
    const person = async (
      name: string,
      role: "ADMIN" | "SERVICE",
      isActive = true,
    ) => {
      const { id } = await prisma.user.create({
        data: {
          email: email(name),
          firstName: name,
          lastName: "Kitalált",
          displayName: `Kitalált ${name}`,
          role,
          isActive,
        },
      });
      ids.push(id);
      return id;
    };

    /** the database may hold other people's changes and admins: only ours are looked at */
    const run = async (
      push: "reaches" | "misses" | "breaks",
      {
        mailWorks = true,
        skip = "",
        at = today(12),
        started = new Date(0),
      } = {},
    ) => {
      const pushes: { userIds: readonly string[]; body: string }[] = [];
      const mails: { to: readonly string[]; text: string }[] = [];
      const subjects: string[] = [];
      const repository = new AccountChangeRepository();
      const changes = repository.changesSince.bind(repository);
      repository.changesSince = async (since) =>
        (await changes(since)).filter((row) =>
          ids.includes(row.entityId ?? ""),
        );
      const admins = repository.admins.bind(repository);
      repository.admins = async () =>
        (await admins()).filter((user) => ids.includes(user.id));
      const notices = new AdminNoticeService(
        repository,
        {
          deliverAccessNotice: async (
            notice: Parameters<NotificationsService["deliverAccessNotice"]>[0],
          ) => {
            pushes.push(notice);
            subjects.push(...notice.subjects.map(({ id }) => id));
            if (push === "breaks") throw new Error("no push today");
            const delivered = push === "reaches";
            await log.recordAccessNotice({
              subjects: notice.subjects,
              channel: "push",
              attempts: [{ userId: withPhone, delivered }],
            });
            return {
              sent: delivered ? 1 : 0,
              reachedUserIds: delivered ? [withPhone] : [],
            };
          },
        } as unknown as NotificationsService,
        {
          send: async (mail) => {
            if (!mailWorks) throw new Error("no mail today");
            mails.push(mail);
          },
        } satisfies MailSender,
        log,
        { ACCESS_NOTICE_SKIP_EMAILS: skip },
      );
      const scheduler = new AccountChangeScheduler(
        repository,
        notices,
        Object.assign(new NotificationLogRepository(), {
          accessWatchStartedAt: async () => started,
        }),
      );
      scheduler.now = () => at;
      const result = await scheduler.runOnce();
      return { result, pushes, mails, scheduler, subjects };
    };

    const activated = (id: string) =>
      prisma.auditLog.create({
        data: {
          action: "user.activated",
          entityType: "User",
          entityId: id,
          userId: admin,
        },
      });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      admin = await person("Admin", "ADMIN");
      left = await person("Volt", "ADMIN", false);
      withPhone = await person("Telefonos", "ADMIN");
      await prisma.deviceToken.create({
        data: { userId: withPhone, token: PREFIX, bundleId: "hu.acropora" },
      });
    });

    after(async () => {
      const rows = await prisma.auditLog.findMany({
        where: { OR: [{ entityId: { in: ids } }, { userId: { in: ids } }] },
        select: { id: true },
      });
      const aggregates = [...ids, ...rows.map((row) => row.id)];
      await prisma.domainEvent.deleteMany({
        where: { aggregateId: { in: aggregates } },
      });
      await prisma.auditLog.deleteMany({
        where: { id: { in: rows.map((row) => row.id) } },
      });
      await prisma.serviceToken.deleteMany({ where: { id: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      await prisma.$disconnect();
    });

    it("tells of a new user and a higher role, once, to the active admins", async () => {
      const made = await users.create(
        {
          email: email("Uj"),
          firstName: "Uj",
          lastName: "Kitalált",
          role: "SERVICE",
        } as never,
        admin,
      );
      ids.push(made.id);
      const raised = await users.update(
        made.id,
        { role: "ADMIN", expectedUpdatedAt: made.updatedAt } as never,
        admin,
      );
      await users.update(
        made.id,
        { nickname: "Ú", expectedUpdatedAt: raised.updatedAt } as never,
        admin,
      );

      const failed = await run("misses", { mailWorks: false });
      assert.deepEqual(failed.result, { outcome: "RAN", due: 2, reached: 0 });
      // the same process waits before it tries again
      assert.equal((await failed.scheduler.runOnce()).outcome, "WAITING");
      failed.scheduler.now = () =>
        new Date(today(12).getTime() + ACCOUNT_CHANGE_RETRY_MS);
      assert.equal((await failed.scheduler.runOnce()).outcome, "RAN");
      // nobody was reached: told again. The new one is an admin by now, and has no phone either
      const { result, pushes, mails } = await run("reaches");
      assert.deepEqual(result, { outcome: "RAN", due: 2, reached: 3 });
      const { body, userIds } = pushes[0]!;
      assert.match(
        body,
        /^Új felhasználó: .*Uj.* \(Szerviz\)\. Kitalált Admin, /,
      );
      assert.match(body, /\n.*Uj.*: Szerviz helyett Admin\. /);
      assert.ok(userIds.includes(withPhone) && !userIds.includes(left));
      assert.deepEqual(mails.map((mail) => mail.to[0]).sort(), [
        email("Admin"),
        email("Uj"),
      ]);
      assert.ok(mails[0]!.text.startsWith(`${body}\n\n`));
      const again = await run("reaches");
      assert.deepEqual([again.pushes, again.mails], [[], []]);
    });

    it("a push that reaches nobody becomes a mail to everyone, and that counts as told", async () => {
      await activated(withPhone);
      const { result, mails } = await run("misses");
      assert.deepEqual(result, { outcome: "RAN", due: 1, reached: 3 });
      assert.ok(mails.some((mail) => mail.to[0] === email("Telefonos")));
      assert.equal((await run("misses")).mails.length, 0);
    });

    it("a left-out admin is told nothing, and what happens to it is told to the others", async () => {
      await activated(admin);
      const { pushes, mails } = await run("breaks", {
        skip: ` ${email("Admin").toUpperCase()}, senki@web.example,`,
      });
      assert.ok(!pushes[0]!.userIds.includes(admin));
      assert.match(pushes[0]!.body, /^Újra bekapcsolt fiók: Kitalált Admin\. /);
      assert.deepEqual(mails.map((mail) => mail.to[0]).sort(), [
        email("Telefonos"),
        email("Uj"),
      ]);
    });

    it("with everybody left out nobody is told, and the change waits", async () => {
      await activated(admin);
      const all = ["Admin", "Telefonos", "Uj"].map(email).join(",");
      const { result, mails } = await run("misses", { skip: all });
      assert.deepEqual([result.reached, mails.length], [0, 0]);
      assert.equal((await run("misses")).mails.length, 3);
    });

    it("a changed admin account is told to the others, and to its owner at the address before", async () => {
      const update = async (id: string, data: Record<string, unknown>) => {
        const { updatedAt } = await prisma.user.findUniqueOrThrow({
          where: { id },
        });
        await users.update(
          id,
          { ...data, expectedUpdatedAt: updatedAt } as never,
          admin,
        );
      };
      const other = await person("Masik", "ADMIN");
      const to = (
        mails: { to: readonly string[]; text: string }[],
        name: string,
      ) => mails.filter((mail) => mail.to[0] === email(name));

      await users.setActive(other, false, admin);
      ids.push(
        (
          await users.create(
            {
              email: email("Kovetkezo"),
              firstName: "Kovetkezo",
              lastName: "Kitalált",
              role: "SERVICE",
            } as never,
            admin,
          )
        ).id,
      );
      const off = await run("misses");
      assert.equal(off.result.due, 2);
      const [own, ...more] = to(off.mails, "Masik");
      assert.match(
        own!.text,
        /^Kikapcsolt admin fiók: Kitalált Masik\. Kitalált Admin, /,
      );
      assert.match(own!.text, /a te fiókodat érinti/);
      assert.doesNotMatch(own!.text, /Kovetkezo/);
      assert.equal(more.length, 0);
      assert.match(to(off.mails, "Admin")[0]!.text, /Masik.*\n.*Kovetkezo/);
      assert.deepEqual((await run("misses")).mails, []);

      await users.setActive(other, true, admin);
      await update(other, { email: email("Atirt") });
      const moved = await run("misses");
      assert.match(
        to(moved.mails, "Masik")[0]!.text,
        /Kitalált Masik: új e-mail cím/,
      );
      assert.equal(to(moved.mails, "Atirt").length, 1);

      await update(other, { role: "SERVICE" });
      const lowered = await run("misses");
      assert.match(
        to(lowered.mails, "Atirt")[0]!.text,
        /Admin helyett Szerviz/,
      );
      assert.equal(lowered.mails.length, 4);
    });

    it("the two lists are apart: an unreached person is written to again, the admins are not", async () => {
      const other = await person("Harmadik", "ADMIN");
      await users.setActive(other, false, admin);
      const first = await run("reaches", { mailWorks: false });
      assert.deepEqual(first.result, { outcome: "RAN", due: 1, reached: 1 });
      // the same process waits before it writes again, and then does
      const tries = () =>
        prisma.domainEvent.count({
          where: {
            aggregateType: "AuditLogConcerned",
            payload: { path: ["channel"], equals: "mail" },
            aggregateId: { in: first.subjects },
          },
        });
      assert.equal((await first.scheduler.runOnce()).outcome, "IDLE");
      assert.equal(await tries(), 1);
      first.scheduler.now = () =>
        new Date(today(12).getTime() + ACCOUNT_CHANGE_RETRY_MS);
      await first.scheduler.runOnce();
      assert.equal(await tries(), 2);
      const second = await run("reaches");
      assert.equal(second.result.outcome, "IDLE");
      assert.deepEqual(
        second.mails.map((mail) => mail.to[0]),
        [email("Harmadik")],
      );
      assert.equal((await run("reaches")).mails.length, 0);
      // a left-out one is not written to about its own account either
      await users.setActive(other, true, admin);
      await users.setActive(other, false, admin);
      const { mails } = await run("reaches", { skip: email("Harmadik") });
      assert.ok(mails.every((mail) => mail.to[0] !== email("Harmadik")));
    });

    it("more than a push can hold: everybody gets the whole list by e-mail, or the rest comes in the next one", async () => {
      for (let i = 0; i < 6; i += 1) await activated(left);
      const cut = await run("reaches", { mailWorks: false });
      assert.deepEqual(cut.result, { outcome: "RAN", due: 6, reached: 1 });
      const rest = await run("reaches");
      assert.equal(rest.result.due, 2);
      assert.doesNotMatch(rest.pushes[0]!.body, /és még/);

      for (let i = 0; i < 6; i += 1) await activated(left);
      const { mails } = await run("reaches");
      assert.ok(mails.some((mail) => mail.to[0] === email("Telefonos")));
      for (const mail of mails)
        assert.equal(mail.text.match(/Újra bekapcsolt fiók/g)?.length, 6);
      assert.equal((await run("reaches")).result.outcome, "IDLE");
    });

    it("a token made by the server's command is told as that", async () => {
      const slug = `${PREFIX}-token`.toLowerCase();
      const output: string[] = [];
      const code = await main(
        ["create", "--name", "Kitalált gép", "--slug", slug],
        new ServiceTokenRepository(),
        { stdout: (value) => output.push(value), stderr: () => {} },
      );
      assert.equal(code, 0);
      const { id, token } = JSON.parse(output.join("")) as {
        id: string;
        token: string;
      };
      ids.push(id);
      const { pushes } = await run("reaches");
      assert.match(
        pushes[0]!.body,
        /^Új gépi token: Kitalált gép\. Szerverparancs, /,
      );
      const [row] = await prisma.auditLog.findMany({ where: { entityId: id } });
      assert.equal(row!.userId, null);
      assert.ok(!JSON.stringify(row).includes(token));
      // no account to tie it to: neither a token nor a row
      const before = await prisma.auditLog.count({
        where: { entityType: "ServiceToken" },
      });
      await assert.rejects(
        new ServiceTokenRepository().create({
          name: "x",
          slug: `${slug}-2`,
          rawToken: "x",
          dailyLimit: 1,
          userEmail: email("nincs"),
        }),
      );
      assert.equal(
        await prisma.auditLog.count({ where: { entityType: "ServiceToken" } }),
        before,
      );
    });

    /** two ordinary changes and three about an admin; `made`: what is told of each */
    const mixed = async () => {
      const row = (
        action: string,
        entityId: string,
        metadata: Record<string, string> = {},
      ) =>
        prisma.auditLog.create({
          data: {
            action,
            entityType: action.startsWith("user.") ? "User" : "ServiceToken",
            entityId,
            userId: admin,
            metadata,
          },
        });
      const machine = `${PREFIX}-gep`;
      ids.push(machine);
      const plain = await person(`Szerelo${ids.length}`, "SERVICE");
      await row("user.created", plain, { role: "SERVICE" });
      await row("service_token.created", machine, { name: "magában" });
      await row("service_token.created", machine, {
        name: "adminé",
        // in no other row: it has to be looked up for this one
        boundUserId: await person(`Gazda${ids.length}`, "ADMIN"),
      });
      await row("user.password-changed", withPhone);
      // no admin any more, was one until this
      await row("user.deactivated", plain, { adminEmail: email("Volt") });
    };

    it("at night only what is about an admin goes out, the rest in one notice in the morning", async () => {
      await mixed();
      for (const at of [today(5), today(23)]) {
        const night = await run("reaches", { at });
        const lines = night.pushes[0]?.body.split("\n") ?? [];
        if (at.getTime() === today(5).getTime()) {
          assert.equal(night.result.due, 3);
          assert.equal(lines.length, 3);
          assert.match(lines[0]!, /^Új gépi token: adminé/);
          assert.match(lines[1]!, /^Más állított új jelszót/);
          assert.match(lines[2]!, /^Kikapcsolt admin fiók/);
        } else {
          assert.deepEqual(night.result, {
            outcome: "WAITING",
            due: 2,
            reached: 0,
          });
          assert.deepEqual(night.pushes, []);
        }
      }
      const { pushes, result } = await run("reaches");
      assert.deepEqual([pushes.length, result.due], [1, 2]);
      assert.match(
        pushes[0]!.body,
        /^Új felhasználó: .*\nÚj gépi token: magában/,
      );
    });

    it("what is older than the watch waits for the morning, and only the people's accounts are told of it", async () => {
      await mixed();
      await activated(admin);
      const history = {
        started: new Date(Date.now() + 60_000),
        skip: email("Admin"),
      };
      const night = await run("reaches", { ...history, at: today(5) });
      assert.deepEqual(night.result, {
        outcome: "WAITING",
        due: 3,
        reached: 0,
      });
      assert.deepEqual(night.pushes, []);
      const { pushes } = await run("reaches", history);
      assert.equal(pushes[0]!.body.split("\n").length, 3);
      assert.doesNotMatch(pushes[0]!.body, /token|Kitalált Admin:/);
      assert.equal((await run("reaches", history)).result.outcome, "IDLE");
      // the same rows are no history to a watch that was there already
      assert.equal(
        (await run("reaches", { skip: history.skip })).result.due,
        3,
      );
    });

    it("no empty letter about the history of a left-out account, at an address it had before", async () => {
      await prisma.auditLog.create({
        data: {
          action: "user.updated",
          entityType: "User",
          entityId: admin,
          metadata: {
            adminEmail: email("Regi"),
            email: { from: email("Regi"), to: email("Admin") },
          },
        },
      });
      const { mails, pushes } = await run("reaches", {
        started: new Date(Date.now() + 60_000),
        skip: email("Admin"),
      });
      assert.deepEqual([mails, pushes], [[], []]);
    });

    it("the watch's start is written once, before the first reading", async () => {
      const first = await log.accessWatchStartedAt(today(12));
      try {
        assert.deepEqual(await log.accessWatchStartedAt(today(13)), first);
      } finally {
        await prisma.domainEvent.deleteMany({
          where: { aggregateType: "AccessWatch", occurredAt: today(12) },
        });
      }
      const steps: string[] = [];
      const scheduler = new AccountChangeScheduler(
        {
          changesSince: async () => (steps.push("read"), []),
        } as unknown as AccountChangeRepository,
        {} as AdminNoticeService,
        {
          accessWatchStartedAt: async (now: Date) => (steps.push("start"), now),
        } as unknown as NotificationLogRepository,
      );
      await scheduler.runOnce();
      await scheduler.runOnce();
      assert.deepEqual(steps, ["start", "read", "read"]);
    });

    it("a sign-in and a lock leave a row without an address, an unknown account none", async () => {
      const signIns = new SignInAuditRepository();
      await signIns.signedIn(admin, "mobile");
      await signIns.accountLocked(` ${email("Admin").toUpperCase()} `, "web");
      const countAll = () =>
        prisma.auditLog.count({ where: { action: "auth.account-locked" } });
      const known = await countAll();
      await signIns.accountLocked(email("nincs"), "web");
      assert.equal(await countAll(), known);
      const rows = await prisma.auditLog.findMany({
        where: { entityId: admin, action: { startsWith: "auth." } },
        orderBy: { action: "asc" },
        select: { action: true, userId: true, metadata: true, ipAddress: true },
      });
      assert.deepEqual(rows, [
        {
          action: "auth.account-locked",
          userId: null,
          metadata: { client: "web" },
          ipAddress: null,
        },
        {
          action: "auth.signed-in",
          userId: admin,
          metadata: { client: "mobile" },
          ipAddress: null,
        },
      ]);
    });

    it("the address locks stop at the hourly number, and start again after it", async () => {
      const signIns = new SignInAuditRepository();
      const where = {
        action: "auth.address-locked",
        createdAt: { gte: new Date() },
      };
      let now = Date.now();
      signIns.now = () => now;
      for (let i = 0; i < ADDRESS_LOCK_ROWS_PER_HOUR + 5; i += 1)
        await signIns.addressLocked("web");
      assert.equal(
        await prisma.auditLog.count({ where }),
        ADDRESS_LOCK_ROWS_PER_HOUR,
      );
      now += 60 * 60_000;
      await signIns.addressLocked("web");
      assert.equal(
        await prisma.auditLog.count({ where }),
        ADDRESS_LOCK_ROWS_PER_HOUR + 1,
      );
      await prisma.auditLog.deleteMany({ where });
    });

    it("a row that cannot be written is no error for the sign-in", async () => {
      await new SignInAuditRepository().signedIn("nincs-ilyen", "web");
    });
  },
);
