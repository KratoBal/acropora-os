import { Injectable } from "@nestjs/common";
import { Repository } from "@acropora/database";

import { type AuditRow, WATCHED } from "./account-change-notice.js";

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

  async names(ids: readonly string[]): Promise<Map<string, string>> {
    const users = await this.database.user.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, displayName: true },
    });
    return new Map(users.map((user) => [user.id, user.displayName]));
  }

  async admins(): Promise<{ id: string; email: string; hasPhone: boolean }[]> {
    const users = await this.database.user.findMany({
      where: { role: { in: ["OWNER", "ADMIN"] }, isActive: true },
      select: {
        id: true,
        email: true,
        deviceTokens: { select: { id: true }, take: 1 },
      },
      orderBy: { id: "asc" },
    });
    return users.map(({ id, email, deviceTokens }) => ({
      id,
      email,
      hasPhone: deviceTokens.length > 0,
    }));
  }
}
