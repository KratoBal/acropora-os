import { Controller, ForbiddenException, Get, Query } from "@nestjs/common";
import { prisma } from "@acropora/database";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import {
  COUNT_ROWS_LIMIT,
  COUNT_WINDOW_DAYS_DEFAULT,
  COUNT_WINDOW_DAYS_MAX,
  LEGACY_POWER_CONSUMPTION_DROPPED,
  summarizeLegacyPowerConsumption,
  type LegacyPowerConsumptionCount,
} from "./legacy-power-consumption-count.js";

/**
 * THE RETIRED `powerConsumption` KEY'S DROP COUNT, READ BACK (kanban b9191d3a; acrobot 69641). READ ONLY: one `SELECT`-shaped read of `AuditLog` for ONE fixed action,
 * and the control beside it (see `legacy-power-consumption-count.ts` for why). There is no write here, no other action can be asked for (the action is fixed in the code,
 * not a parameter), and the answer carries counts, weeks, the branch and the client's `User-Agent` (cut to 160 characters when it was written), never a value the client sent.
 * `SETTINGS_MANAGE` (OWNER and ADMIN), and only an internal account. REMOVE this controller with the key's removal (the count has nothing left to count).
 */
@Controller("service/assets/legacy-power-consumption-count")
export class LegacyPowerConsumptionCountController {
  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async count(
    @CurrentUser() user: AuthenticatedUser,
    @Query("days") days?: string,
  ): Promise<LegacyPowerConsumptionCount> {
    if (user.customerId || user.supplierId)
      throw new ForbiddenException(
        "A szamlalas csak belso adminisztratornak erheto el.",
      );
    const asked = Number(days);
    const windowDays =
      Number.isInteger(asked) && asked >= 1 && asked <= COUNT_WINDOW_DAYS_MAX
        ? asked
        : COUNT_WINDOW_DAYS_DEFAULT;
    const now = new Date();
    const since = new Date(now.getTime() - windowDays * 86_400_000);
    const [rows, allActionRowsInWindow, assetFamilyRowsInWindow, newest] =
      await Promise.all([
        prisma.auditLog.findMany({
          where: {
            action: LEGACY_POWER_CONSUMPTION_DROPPED,
            createdAt: { gte: since },
          },
          select: {
            createdAt: true,
            entityId: true,
            userId: true,
            metadata: true,
          },
          orderBy: { createdAt: "asc" },
          take: COUNT_ROWS_LIMIT + 1,
        }),
        prisma.auditLog.count({ where: { createdAt: { gte: since } } }),
        prisma.auditLog.count({
          where: {
            createdAt: { gte: since },
            action: { startsWith: "asset." },
          },
        }),
        prisma.auditLog.findFirst({
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        }),
      ]);
    return summarizeLegacyPowerConsumption({
      rows: rows.slice(0, COUNT_ROWS_LIMIT),
      windowDays,
      now,
      truncated: rows.length > COUNT_ROWS_LIMIT,
      allActionRowsInWindow,
      assetFamilyRowsInWindow,
      newestAuditRowAt: newest?.createdAt ?? null,
    });
  }
}
