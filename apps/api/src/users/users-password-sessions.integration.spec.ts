import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { UnauthorizedException } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { AuthService } from "../auth/auth.service.js";
import { AuthUserResolver } from "../auth/auth-user-resolver.js";
import { SessionRepository } from "../auth/session.repository.js";
import { generateSessionToken } from "../auth/session-token.util.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { hashPassword } from "./password.util.js";
import { UsersRepository } from "./users.repository.js";

// THE END-TO-END PROOF (B31): after `POST /users/:id/password`, the tokens the
// OLD password had issued answer 401, the web cookie session and the mobile
// bearer session alike, and the read-only assistant session ends too. Another
// account's session is untouched, and the new password logs in.
// Writes and deletes rows: only against a database named for testing.
const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

describe(
  "setPassword ends the account's sessions (real Postgres)",
  { skip: !runIntegration },
  () => {
    const suffix = Date.now();
    const oldPassword = "correct horse battery staple";
    const newPassword = "a different long passphrase";
    const emails = {
      target: `pw-sessions-target-${suffix}@example.invalid`,
      other: `pw-sessions-other-${suffix}@example.invalid`,
      admin: `pw-sessions-admin-${suffix}@example.invalid`,
    };
    const ids: Record<keyof typeof emails, string> = {
      target: "",
      other: "",
      admin: "",
    };
    const service = () =>
      new AuthService(new AuthUserResolver(), new SessionRepository());

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const key of Object.keys(emails) as Array<keyof typeof emails>) {
        const user = await prisma.user.create({
          data: {
            email: emails[key],
            displayName: `Password sessions ${key}`,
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
      // sessions go with the users (Cascade); `delete` by id throws if a row is missing
      for (const id of all) await prisma.user.delete({ where: { id } });
    });

    it("the old web and mobile sessions answer 401, the assistant session ends, the other account's session lives, the new password works", async () => {
      const auth = service();
      const web = await auth.loginWithPassword(emails.target, oldPassword);
      const mobile = await auth.loginWithPassword(
        emails.target,
        oldPassword,
        "mobile",
      );
      const otherSession = await auth.loginWithPassword(
        emails.other,
        oldPassword,
      );
      const assistantToken = generateSessionToken();
      await new SessionRepository().createAssistant(ids.target, assistantToken);
      // sanity: all of them work before the change
      await auth.resolveToken(web.token!);
      await auth.resolveToken(mobile.token!);
      await auth.resolveToken(assistantToken);

      await new UsersRepository().setPassword(
        ids.target,
        { password: newPassword },
        ids.admin,
      );

      await assert.rejects(
        () => auth.resolveToken(web.token!),
        UnauthorizedException,
      );
      await assert.rejects(
        () => auth.resolveToken(mobile.token!),
        UnauthorizedException,
      );
      // `findAssistant` keeps answering for an ended row (the row stays for
      // audit); what ends is the session's ability to authenticate
      await assert.rejects(
        () => auth.resolveToken(assistantToken),
        UnauthorizedException,
      );
      const kept = await prisma.session.findFirstOrThrow({
        where: { userId: ids.target, kind: "ASSISTANT_READONLY" },
      });
      assert.ok(
        kept.expiresAt.getTime() <= Date.now(),
        "the row is kept, expired",
      );
      // another account is not touched
      assert.equal(
        (await auth.resolveToken(otherSession.token!)).user.id,
        ids.other,
      );
      // the old password no longer logs in, the new one does
      await assert.rejects(
        () => auth.loginWithPassword(emails.target, oldPassword),
        UnauthorizedException,
      );
      const fresh = await auth.loginWithPassword(emails.target, newPassword);
      assert.equal((await auth.resolveToken(fresh.token!)).user.id, ids.target);

      // the audit row says how many ended: web + mobile, and the assistant one
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: {
          entityId: ids.target,
          action: "user.password-changed",
        },
      });
      const metadata = audit.metadata as Record<string, unknown>;
      assert.equal(metadata.revokedSessions, 2);
      assert.equal(metadata.revokedAssistantSessions, 1);
    });
  },
);
