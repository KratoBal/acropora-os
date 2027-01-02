import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { prisma, type Prisma } from "@acropora/database";
import type {
  PermissionOverride,
  PermissionOverrideEffect,
  UserRole,
} from "@acropora/types";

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
      select: {
        id: true,
        role: true,
        customerId: true,
        supplierId: true,
        permissionOverrides: { select: { permission: true, effect: true } },
      },
    });
  }

  /** A TELJES LISTA CSERÉJE, NAPLÓVAL, EGY TRANZAKCIÓBAN. */
  async replace(input: PermissionChange): Promise<void> {
    await this.database.$transaction(async (tx) => {
      await tx.userPermissionOverride.deleteMany({
        where: { userId: input.userId },
      });
      if (input.after.length)
        await tx.userPermissionOverride.createMany({
          data: input.after.map((override) => ({
            userId: input.userId,
            permission: override.permission,
            effect: override.effect,
            setById: input.actorId,
          })),
        });
      await recordPermissionChange(tx, input);
    });
  }
}
