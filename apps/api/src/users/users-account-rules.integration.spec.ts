import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { ForbiddenException } from "@nestjs/common";
import { prisma } from "@acropora/database";
import {
  LAST_OWNER_PROBLEM,
  OWN_ROLE_PROBLEM,
  PERMISSIONS,
  type AuthenticatedUser,
  type UserRole,
} from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { UserPermissionsRepository } from "./user-permissions.repository.js";
import { UserPermissionsService } from "./user-permissions.service.js";
import { UsersRepository } from "./users.repository.js";

// The rules themselves are in `user-admin-rules.ts` and tested there; here:
// that every write of an account asks them, from the rows as they stand, and
// that a refused write leaves nothing behind. Writes and deletes rows: only
// against a test database.
const gate = integrationDatabaseGate(process.env);

describe(
  "the rules of changing an account (real Postgres)",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = Date.now();
    const users = new UsersRepository();
    const ids: string[] = [];
    let customerId = "";
    let otherOwners: string[] = [];
    const person = async (role: UserRole, data: object = {}) => {
      const user = await prisma.user.create({
        data: {
          email: `account-rules-${suffix}-${ids.length}@example.invalid`,
          displayName: `Account rules ${role}`,
          role,
          ...data,
        },
      });
      ids.push(user.id);
      return user;
    };
    const row = (id: string) =>
      prisma.user.findUniqueOrThrow({ where: { id } });
    const save = async (actorId: string, id: string, input: object) =>
      users.update(
        id,
        {
          ...input,
          expectedUpdatedAt: (await row(id)).updatedAt.toISOString(),
        },
        actorId,
      );
    const refusedWith = (message: RegExp | string) => (error: unknown) => {
      assert.ok(error instanceof ForbiddenException, String(error));
      if (typeof message === "string") assert.equal(error.message, message);
      else assert.match(error.message, message);
      return true;
    };
    const trail = (entityId: string) =>
      prisma.auditLog.findMany({
        where: { entityId },
        orderBy: { createdAt: "asc" },
      });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      // owners of the test database are not counted while this runs
      otherOwners = (
        await prisma.user.findMany({
          where: { role: "OWNER", isServiceAccount: false },
          select: { id: true },
        })
      ).map(({ id }) => id);
      await prisma.user.updateMany({
        where: { id: { in: otherOwners } },
        data: { isServiceAccount: true },
      });
      const customer = await prisma.customer.create({
        data: {
          displayName: `Account rules ${suffix}`,
          customerNumber: `RULES-${suffix}`,
          type: "COMPANY",
        },
      });
      customerId = customer.id;
    });

    // every test starts without an active owner of an earlier one
    beforeEach(async () => {
      await prisma.user.updateMany({
        where: { id: { in: ids } },
        data: { isActive: false },
      });
    });

    after(async () => {
      await prisma.domainEvent.deleteMany({
        where: { aggregateId: { in: ids } },
      });
      await prisma.auditLog.deleteMany({
        where: { OR: [{ entityId: { in: ids } }, { userId: { in: ids } }] },
      });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      if (customerId)
        await prisma.customer.delete({ where: { id: customerId } });
      await prisma.user.updateMany({
        where: { id: { in: otherOwners } },
        data: { isServiceAccount: false },
      });
    });

    it("an owner's role, address, password, state and machine mark are an owner's to change", async () => {
      const owner = await person("OWNER");
      const second = await person("OWNER");
      const admin = await person("ADMIN");
      const mine = /^Tulajdonos fiókjának/;
      const before = await row(owner.id);

      for (const input of [
        { role: "VIEWER" as const },
        { email: `taken-${suffix}@example.invalid` },
        { isServiceAccount: true },
      ])
        await assert.rejects(
          save(admin.id, owner.id, input),
          refusedWith(mine),
          JSON.stringify(input),
        );
      await assert.rejects(
        users.setPassword(owner.id, { password: "another one" }, admin.id),
        refusedWith(mine),
      );
      await assert.rejects(
        users.setActive(owner.id, false, admin.id),
        refusedWith(mine),
      );
      assert.deepEqual(await row(owner.id), before);
      assert.deepEqual(await trail(owner.id), []);

      // a name is not access; the page sends the unchanged fields along
      const named = await save(admin.id, owner.id, {
        nickname: "Főnök",
        role: "OWNER",
        email: owner.email.toUpperCase(),
        isServiceAccount: false,
      });
      assert.equal(named.nickname, "Főnök");

      await users.setPassword(owner.id, { password: "another one" }, second.id);
      await save(second.id, owner.id, { role: "ADMIN" });
      assert.equal((await row(owner.id)).role, "ADMIN");
      assert.ok((await row(owner.id)).passwordHash);
    });

    it("the owner's role is an owner's to give, to a new account too", async () => {
      const owner = await person("OWNER");
      const admin = await person("ADMIN");
      const viewer = await person("VIEWER");
      const made = (role: UserRole, actorId: string) => {
        const email =
          `account-rules-${suffix}-new-${role}@example.invalid`.toLowerCase();
        return users.create(
          { firstName: "Új", lastName: "Kitalált", email, role },
          actorId,
        );
      };

      await assert.rejects(
        save(admin.id, viewer.id, { role: "OWNER" }),
        refusedWith(/csak tulajdonos adhat/),
      );
      await assert.rejects(
        made("OWNER", admin.id),
        refusedWith(/csak tulajdonos adhat/),
      );
      assert.equal(
        await prisma.user.count({
          where: {
            email: { startsWith: `account-rules-${suffix}-new` },
          },
        }),
        0,
      );

      await save(owner.id, viewer.id, { role: "OWNER" });
      for (const [role, actor] of [
        ["OWNER", owner.id],
        ["ADMIN", admin.id],
      ] as const) {
        const user = await made(role, actor);
        ids.push(user.id);
        assert.equal(user.role, role);
      }
    });

    it("the role is the one the person has now, and it is not theirs to raise", async () => {
      await person("OWNER");
      const admin = await person("ADMIN");
      await assert.rejects(
        save(admin.id, admin.id, { role: "OWNER" }),
        refusedWith(OWN_ROLE_PROBLEM),
      );
      const target = await person("ADMIN");
      await prisma.user.update({
        where: { id: admin.id },
        data: { role: "SALES" },
      });
      await assert.rejects(
        users.setPassword(target.id, { password: "another one" }, admin.id),
        refusedWith(/^Adminisztrátor fiókjának/),
      );
      await assert.rejects(
        users.setActive(target.id, false, "nobody"),
        refusedWith(/^Adminisztrátor fiókjának/),
      );
    });

    it("the last active owner stays one; a machine account does not count", async () => {
      const owner = await person("OWNER");
      const machine = await person("OWNER", { isServiceAccount: true });
      await person("OWNER", { isActive: false });

      await assert.rejects(
        save(owner.id, owner.id, { role: "ADMIN" }),
        refusedWith(LAST_OWNER_PROBLEM),
      );
      await assert.rejects(
        save(owner.id, owner.id, { isServiceAccount: true }),
        refusedWith(LAST_OWNER_PROBLEM),
      );
      await assert.rejects(
        users.setActive(owner.id, false, machine.id),
        refusedWith(LAST_OWNER_PROBLEM),
      );
      const kept = await row(owner.id);
      assert.deepEqual(
        [kept.role, kept.isActive, kept.isServiceAccount],
        ["OWNER", true, false],
      );

      const second = await person("OWNER");
      await users.setActive(owner.id, false, second.id);
      assert.equal((await row(owner.id)).isActive, false);
    });

    it("two owners taking each other's role at the same moment: one of them stays an owner", async () => {
      for (let round = 0; round < 5; round += 1) {
        const first = await person("OWNER");
        const second = await person("OWNER");
        const outcomes = await Promise.allSettled([
          save(first.id, second.id, { role: "ADMIN" }),
          save(second.id, first.id, { role: "ADMIN" }),
        ]);
        assert.deepEqual(
          outcomes.map(({ status }) => status).sort(),
          ["fulfilled", "rejected"],
          JSON.stringify(outcomes),
        );
        const refused = outcomes.find(({ status }) => status === "rejected");
        assert.ok(
          refused?.status === "rejected" &&
            refused.reason instanceof ForbiddenException,
        );
        await prisma.user.updateMany({
          where: { id: { in: [first.id, second.id] } },
          data: { isActive: false },
        });
      }
    });

    it("an account that becomes a partner's leaves the permissions it was given", async () => {
      const owner = await person("OWNER");
      const colleague = await person("SERVICE");
      await prisma.userPermissionOverride.createMany({
        data: [
          {
            userId: colleague.id,
            permission: PERMISSIONS.FINANCE_VIEW,
            effect: "GRANT",
            setById: owner.id,
          },
          {
            userId: colleague.id,
            permission: PERMISSIONS.SERVICE_VIEW,
            effect: "REVOKE",
            setById: owner.id,
          },
        ],
      });
      const kept = async () =>
        (
          await prisma.userPermissionOverride.findMany({
            where: { userId: colleague.id },
          })
        ).map(({ permission, effect }) => `${effect} ${permission}`);

      await save(owner.id, colleague.id, { role: "SALES" });
      assert.equal((await kept()).length, 2);

      await save(owner.id, colleague.id, {
        role: "PARTNER_SERVICE",
        customerId,
      });
      assert.deepEqual(await kept(), [`REVOKE ${PERMISSIONS.SERVICE_VIEW}`]);
      const changes = (await trail(colleague.id)).filter(
        ({ action }) => action === "user.permissions-changed",
      );
      assert.equal(changes.length, 1);
      assert.equal(changes[0]?.userId, owner.id);
      const metadata = changes[0]?.metadata as Record<string, unknown>;
      assert.deepEqual(metadata.lost, [PERMISSIONS.FINANCE_VIEW]);
      assert.deepEqual(metadata.gained, []);

      // a later save of the partner's account has nothing to drop, and says nothing
      await save(owner.id, colleague.id, { nickname: "Partner" });
      // and they do not come back with the colleague's role
      await save(owner.id, colleague.id, { role: "SERVICE", customerId: null });
      assert.deepEqual(await kept(), [`REVOKE ${PERMISSIONS.SERVICE_VIEW}`]);
      assert.equal(
        (await trail(colleague.id)).filter(
          ({ action }) => action === "user.permissions-changed",
        ).length,
        1,
      );
    });

    it("the table of permissions is saved by the roles and the tie as they stand then", async () => {
      const table = new UserPermissionsService(new UserPermissionsRepository());
      const owner = await person("OWNER");
      const signedIn = { id: owner.id, role: "OWNER" } as AuthenticatedUser;
      const give = (id: string) =>
        table.replace(
          id,
          [{ permission: PERMISSIONS.FINANCE_VIEW, effect: "GRANT" }],
          signedIn,
        );
      const given = (userId: string) =>
        prisma.userPermissionOverride.count({
          where: { userId, effect: "GRANT" },
        });

      const colleague = await person("SERVICE");
      await give(colleague.id);
      assert.equal(await given(colleague.id), 1);
      assert.equal(
        (await trail(colleague.id)).filter(
          ({ action }) => action === "user.permissions-changed",
        ).length,
        1,
      );

      // two saves of one account, a little apart each time: the decision follows the stored rows
      for (let round = 0; round < 24; round += 1) {
        const other = await person("SERVICE");
        const outcomes = await Promise.allSettled([
          new Promise((go) => setTimeout(go, round % 12)).then(() =>
            give(other.id),
          ),
          save(owner.id, other.id, { role: "PARTNER_SERVICE", customerId }),
        ]);
        assert.equal(
          outcomes[1]?.status,
          "fulfilled",
          JSON.stringify(outcomes),
        );
        assert.equal(await given(other.id), 0, JSON.stringify(outcomes));
      }

      // the decision follows the stored rows
      await prisma.user.update({
        where: { id: owner.id },
        data: { role: "MANAGER" },
      });
      const admin = await person("ADMIN");
      await assert.rejects(
        table.replace(
          admin.id,
          [
            { permission: PERMISSIONS.SERVICE_VIEW, effect: "REVOKE" },
            { permission: PERMISSIONS.SERVICE_MANAGE, effect: "REVOKE" },
          ],
          signedIn,
        ),
        refusedWith(/^Adminisztrátor jogait/),
      );
      assert.equal(
        await prisma.userPermissionOverride.count({
          where: { userId: admin.id },
        }),
        0,
      );
    });
  },
);
