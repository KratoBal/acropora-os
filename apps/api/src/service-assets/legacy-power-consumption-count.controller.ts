import { Controller, ForbiddenException, Get, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import {
  COUNT_WINDOW_DAYS_DEFAULT,
  COUNT_WINDOW_DAYS_MAX,
  summarizeLegacyPowerConsumption,
  type LegacyPowerConsumptionCount,
} from "./legacy-power-consumption-count.js";
import { LegacyPowerConsumptionCountSource } from "./legacy-power-consumption-count.source.js";

/**
 * THE RETIRED `powerConsumption` KEY'S DROP COUNT, READ BACK (kanban b9191d3a; acrobot 69641). READ ONLY: one read of `AuditLog` for ONE fixed action,
 * and the control beside it (see `legacy-power-consumption-count.ts` for why). There is no write here, no other action can be asked for (the action is fixed in the code,
 * not a parameter), and the answer carries counts, weeks, the branch and the client's `User-Agent` (cut to 160 characters when it was written), never a value the client sent.
 * `SETTINGS_MANAGE` (OWNER and ADMIN), and only an internal account. REMOVE this controller with the key's removal (the count has nothing left to count).
 *
 * THE PATH IS NOT UNDER `service/assets/`: the asset controller has `@Get(":id")` and is registered first, so `GET service/assets/<anything>` reached it, and the
 * first version of this route answered "Az eszköz nem található" (404) on the stage (2026-12-09). A path of its own (`audit-counts/...`) cannot be shadowed; the
 * routing spec boots both controllers in the module's order and asks for it.
 */
@Controller("audit-counts")
export class LegacyPowerConsumptionCountController {
  constructor(private readonly source: LegacyPowerConsumptionCountSource) {}

  @Get("legacy-power-consumption")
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
    const read = await this.source.read(since);
    return summarizeLegacyPowerConsumption({
      ...read,
      rows: read.rows,
      windowDays,
      now,
    });
  }
}
