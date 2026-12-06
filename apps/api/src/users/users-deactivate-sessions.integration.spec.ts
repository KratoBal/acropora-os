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

// THE END-TO-END PROOF (B31): deactivate an account, reactivate it, and the
// tokens it held BEFORE the deactivation answer 401 (the per-request
// `isActive` check only hid them while it was off; reactivation used to bring
// them back). Another account is untouched, and a login after the
// reactivation works. Writes and deletes rows: only against a test database.
const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

describe(
  "deactivating an account ends its sessions (real Postgres)",
  { skip: !runIntegration },
  () => {
    const suffix = Date.now();
    const password = "correct horse battery staple";
    const emails = {
      target: `deact-sessions-target-${suffix}@example.invalid`,
      other: `deact-sessions-other-${suffix}@example.invalid`,
      admin: `deact-sessions-admin-${suffix}@example.invalid`,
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
            displayName: `Deactivate sessions ${key}`,
            role: "ADMIN",
            isActive: true,
            passwordHash: await hashPassword(password),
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

    it("deactivate then reactivate: the old web, mobile and assistant sessions stay ended, others live, a new login works", async () => {
      const auth = service();
      const web = await auth.loginWithPassword(emails.target, password);
      const mobile = await auth.loginWithPassword(
        emails.target,
        password,
        "mobile",
      );
      const otherSession = await auth.loginWithPassword(emails.other, password);
      const assistantToken = generateSessionToken();
      await new SessionRepository().createAssistant(ids.target, assistantToken);
      await auth.resolveToken(web.token!); // sanity: alive before

      const users = new UsersRepository();
      await users.setActive(ids.target, false, ids.admin);
      // while inactive the token is refused (the per-request check)
      await assert.rejects(
        () => auth.resolveToken(web.token!),
        UnauthorizedException,
      );

      await users.setActive(ids.target, true, ids.admin);

      // THE POINT: reactivated, the old tokens do NOT come back
      await assert.rejects(
        () => auth.resolveToken(web.token!),
        UnauthorizedException,
      );
      await assert.rejects(
        () => auth.resolveToken(mobile.token!),
        UnauthorizedException,
      );
      // `findAssistant` keeps answering for an ended row (it stays for audit);
      // what ended is the session's ability to authenticate
      await assert.rejects(
        () => auth.resolveToken(assistantToken),
        UnauthorizedException,
      );
      assert.equal(
        (await auth.resolveToken(otherSession.token!)).user.id,
        ids.other,
      );
      const fresh = await auth.loginWithPassword(emails.target, password);
      assert.equal((await auth.resolveToken(fresh.token!)).user.id, ids.target);

      // the audit row of the DEACTIVATION carries the counts; the activation's does not
      const deactivated = await prisma.auditLog.findFirstOrThrow({
        where: { entityId: ids.target, action: "user.deactivated" },
      });
      const metadata = deactivated.metadata as Record<string, unknown>;
      assert.equal(metadata.revokedSessions, 2);
      assert.equal(metadata.revokedAssistantSessions, 1);
      const activated = await prisma.auditLog.findFirstOrThrow({
        where: { entityId: ids.target, action: "user.activated" },
      });
      assert.equal(
        (activated.metadata as Record<string, unknown>).revokedSessions,
        undefined,
      );
    });
  },
);
