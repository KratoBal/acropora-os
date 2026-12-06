import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { UnauthorizedException } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { AuthService } from "../auth/auth.service.js";
import { AuthUserResolver } from "../auth/auth-user-resolver.js";
import { LoginThrottle } from "../auth/login-throttle.js";
import { SessionRepository } from "../auth/session.repository.js";
import {
  generateSessionToken,
  hashSessionToken,
} from "../auth/session-token.util.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { AccountSettingsService } from "./account-settings.service.js";
import { hashPassword } from "./password.util.js";
import { UsersRepository } from "./users.repository.js";

// THE END-TO-END PROOF (B31): the account changes its OWN password. The session
// the request came from stays; every other session of the account (web,
// mobile, assistant) ends; another account is untouched; the new password logs
// in; a wrong current password changes nothing and ends nothing. Writes and
// deletes rows: only against a database named for testing.
const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

describe(
  "the own password change ends the account's other sessions (real Postgres)",
  { skip: !runIntegration },
  () => {
    const suffix = Date.now();
    const oldPassword = "correct horse battery staple";
    const newPassword = "a different long passphrase";
    const emails = {
      me: `own-pw-me-${suffix}@example.invalid`,
      other: `own-pw-other-${suffix}@example.invalid`,
    };
    const ids = { me: "", other: "" };
    const auth = () =>
      new AuthService(new AuthUserResolver(), new SessionRepository());
    const settings = () =>
      new AccountSettingsService(new UsersRepository(), new LoginThrottle());
    const ctx = (token: string) => ({
      email: emails.me,
      address: "10.1.1.1",
      tokenHash: hashSessionToken(token),
    });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const key of ["me", "other"] as const) {
        const user = await prisma.user.create({
          data: {
            email: emails[key],
            displayName: `Own password ${key}`,
            role: "ADMIN",
            isActive: true,
            passwordHash: await hashPassword(oldPassword),
            passwordUpdatedAt: new Date(),
          },
        });
        ids[key] = user.id;
      }
    });

    after(async () => {
      const all = Object.values(ids).filter(Boolean);
      await prisma.domainEvent.deleteMany({
        where: { aggregateId: { in: all } },
      });
      await prisma.auditLog.deleteMany({ where: { entityId: { in: all } } });
      for (const id of all) await prisma.user.delete({ where: { id } });
    });

    it("a wrong current password changes nothing and ends no session", async () => {
      const service = auth();
      const requester = await service.loginWithPassword(emails.me, oldPassword);
      const second = await service.loginWithPassword(emails.me, oldPassword);
      await assert.rejects(
        () =>
          settings().changePassword(
            { currentPassword: "wrong one", newPassword },
            ids.me,
            ctx(requester.token!),
          ),
        UnauthorizedException,
      );
      await service.resolveToken(requester.token!);
      await service.resolveToken(second.token!);
      // the old password still logs in
      await service.loginWithPassword(emails.me, oldPassword);
    });

    it("the requester's session stays, the other web, mobile and assistant sessions end, another account lives, the new password works", async () => {
      // a clean slate: the sessions the first test left must not be counted
      await prisma.session.deleteMany({ where: { userId: ids.me } });
      const service = auth();
      const requester = await service.loginWithPassword(emails.me, oldPassword);
      const elsewhere = await service.loginWithPassword(emails.me, oldPassword);
      const phone = await service.loginWithPassword(
        emails.me,
        oldPassword,
        "mobile",
      );
      const otherAccount = await service.loginWithPassword(
        emails.other,
        oldPassword,
      );
      const assistantToken = generateSessionToken();
      await new SessionRepository().createAssistant(ids.me, assistantToken);

      await settings().changePassword(
        { currentPassword: oldPassword, newPassword },
        ids.me,
        ctx(requester.token!),
      );

      // the session the request came from is still alive
      assert.equal(
        (await service.resolveToken(requester.token!)).user.id,
        ids.me,
      );
      // every other one ended
      for (const ended of [elsewhere, phone]) {
        await assert.rejects(
          () => service.resolveToken(ended.token!),
          UnauthorizedException,
        );
      }
      // `findAssistant` keeps answering for an ended row (it stays for audit);
      // what ended is the session's ability to authenticate
      await assert.rejects(
        () => service.resolveToken(assistantToken),
        UnauthorizedException,
      );
      // another account is untouched
      assert.equal(
        (await service.resolveToken(otherAccount.token!)).user.id,
        ids.other,
      );
      // old password refused, new one logs in
      await assert.rejects(
        () => service.loginWithPassword(emails.me, oldPassword),
        UnauthorizedException,
      );
      await service.loginWithPassword(emails.me, newPassword);

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { entityId: ids.me, action: "user.password-changed" },
        orderBy: { createdAt: "desc" },
      });
      const metadata = audit.metadata as Record<string, unknown>;
      assert.equal(metadata.selfService, true);
      assert.equal(metadata.revokedSessions, 2);
      assert.equal(metadata.revokedAssistantSessions, 1);
      assert.equal(metadata.keptCurrentSession, true);
    });
  },
);
