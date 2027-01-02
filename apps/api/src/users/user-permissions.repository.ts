import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type {
  PermissionOverride,
  PermissionOverrideEffect,
  UserRole,
} from "@acropora/types";

import { retryOnSerializationConflict } from "../common/transaction-retry.util.js";
import { actorRoleOf } from "./user-actor.js";

const TARGET = {
  id: true,
  role: true,
  customerId: true,
  supplierId: true,
  permissionOverrides: { select: { permission: true, effect: true } },
} satisfies Prisma.UserSelect;

export interface PermissionTargetRow {
  id: string;
  role: UserRole;
  customerId: string | null;
  supplierId: string | null;
  permissionOverrides: {
    permission: string;
    effect: PermissionOverrideEffect;
  }[];
}

export interface PermissionChange {
  userId: string;
  actorId: string;
  before: PermissionOverride[];
  after: PermissionOverride[];
  gained: string[];
  lost: string[];
}

/**
 * A JOG-VÁLTOZÁS NAPLÓJA, a hívó tranzakciójában. A korábbi és az új
 * eltéréseket, és a ténylegesen nyert és elvesztett jogokat is viszi: egy
 * utólagos kérdés („mióta látja X a pénzügyet?”) a naplóból megválaszolható
 * legyen, ne kelljen két listát összevetni.
 */
export async function recordPermissionChange(
  tx: Prisma.TransactionClient,
  change: PermissionChange,
): Promise<void> {
  const { userId, actorId, before, after, gained, lost } = change;
  const metadata = {
    before,
    after,
    gained,
    lost,
  } as unknown as Prisma.JsonObject;
  await tx.domainEvent.create({
    data: {
      id: randomUUID(),
      eventType: "user.permissions-changed",
      aggregateType: "User",
      aggregateId: userId,
      actorUserId: actorId,
      payload: metadata,
      occurredAt: new Date(),
      schemaVersion: 1,
    },
  });
  await tx.auditLog.create({
    data: {
      userId: actorId,
      action: "user.permissions-changed",
      entityType: "User",
      entityId: userId,
      metadata,
    },
  });
}

/** A felhasználónkénti jog-eltérések tárolása (`UserPermissionOverride`). */
@Injectable()
export class UserPermissionsRepository {
  private readonly database = prisma;

  target(id: string): Promise<PermissionTargetRow | null> {
    return this.database.user.findUnique({
      where: { id },
      select: TARGET,
    });
  }

  /**
   * A TELJES LISTA CSERÉJE, NAPLÓVAL, EGY TRANZAKCIÓBAN. A `decide` ugyanebben
   * a tranzakcióban kapja a fiókot és a módosító szerepét, a mentés
   * pillanatában olvasva. `null`: nincs mit írni; amit dob, az a hívóé, és
   * semmi nem íródik.
   */
  async replace(
    userId: string,
    actorId: string,
    decide: (
      row: PermissionTargetRow | null,
      actorRole: UserRole,
    ) => Omit<PermissionChange, "userId" | "actorId"> | null,
  ): Promise<void> {
    const write = async (tx: Prisma.TransactionClient) => {
      const change = decide(
        await tx.user.findUnique({ where: { id: userId }, select: TARGET }),
        await actorRoleOf(tx, actorId),
      );
      if (!change) return;
      const { after } = change;
      await tx.userPermissionOverride.deleteMany({ where: { userId } });
      if (after.length)
        await tx.userPermissionOverride.createMany({
          data: after.map((override) => ({
            userId,
            permission: override.permission,
            effect: override.effect,
            setById: actorId,
          })),
        });
      await recordPermissionChange(tx, { ...change, userId, actorId });
    };
    await retryOnSerializationConflict(() =>
      this.database.$transaction(write, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      }),
    );
  }
}
