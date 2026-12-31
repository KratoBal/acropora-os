import { Injectable } from "@nestjs/common";
import { Repository } from "@acropora/database";

import { isAdminRole } from "../users/user-audit.js";
import {
  type AccountPerson,
  type AuditRow,
  WATCHED,
} from "./account-change-notice.js";
import type { SignInLock } from "./sign-in-lock-notice.js";

/** What the notice reads: the audit log, the names in it, and who is told. Writes nothing. */
@Injectable()
export class AccountChangeRepository extends Repository {
  constructor() {
    super();
  }

  changesSince(since: Date): Promise<AuditRow[]> {
    return this.database.auditLog.findMany({
      where: {
        entityType: { in: [...WATCHED.entityTypes] },
        action: { in: [...WATCHED.actions] },
        createdAt: { gte: since },
      },
      select: {
        id: true,
        action: true,
        entityId: true,
        userId: true,
        metadata: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  async people(ids: readonly string[]): Promise<Map<string, AccountPerson>> {
    const users = await this.database.user.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, displayName: true, email: true, role: true },
    });
    return new Map(
      users.map(({ id, displayName, email, role }) => [
        id,
        { name: displayName, email, isAdmin: isAdminRole(role) },
      ]),
    );
  }

  /** The locks of the sign-in brake (`auth/sign-in-audit.repository.ts`). A lock of an account deleted since is left out. */
  async locksSince(since: Date): Promise<SignInLock[]> {
    const rows = await this.database.auditLog.findMany({
      where: {
        entityType: { in: ["User", "SignIn"] },
        action: { in: ["auth.account-locked", "auth.address-locked"] },
        createdAt: { gte: since },
      },
      select: { id: true, action: true, entityId: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const users = await this.database.user.findMany({
      where: { id: { in: rows.flatMap((row) => row.entityId ?? []) } },
      select: { id: true, displayName: true, role: true },
    });
    const accounts = new Map(
      users.map(({ id, displayName, role }) => [
        id,
        { id, name: displayName, role },
      ]),
    );
    return rows.flatMap(({ id, action, entityId, createdAt }) => {
      const account = accounts.get(entityId ?? "") ?? null;
      return account || action === "auth.address-locked"
        ? [{ id, at: createdAt, account }]
        : [];
    });
  }

  admins(): Promise<{ id: string; email: string }[]> {
    return this.database.user.findMany({
      where: { role: { in: ["OWNER", "ADMIN"] }, isActive: true },
      select: { id: true, email: true },
      orderBy: { id: "asc" },
    });
  }
}
