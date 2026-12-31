import { Controller, Get, Param, Post, Query } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import { UnasCustomerSyncRunsQueryDto } from "./dto/unas-customer-sync-runs-query.dto.js";
import { UnasCustomerPointsScheduler } from "./unas-customer-points.scheduler.js";
import { UnasCustomerSyncRepository } from "./unas-customer-sync.repository.js";
import { UnasCustomerSyncService } from "./unas-customer-sync.service.js";
import { assertUnasImportOn } from "../../imports/unas/unas-import-switch.js";

@Controller("integrations/unas/customers")
export class UnasCustomerSyncController {
  constructor(
    private readonly auth: UnasAuthService,
    private readonly sync: UnasCustomerSyncService,
    private readonly repository: UnasCustomerSyncRepository,
    private readonly points: UnasCustomerPointsScheduler,
  ) {}

  @Post("sync")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  async run() {
    // the switch first: after the switchover the UNAS login itself may fail, and that error would hide the real reason (barracuda, #3615)
    assertUnasImportOn();
    const token = await this.auth.getToken();
    return this.sync.runIncremental(token);
  }

  /**
   * The points-only sync once, by hand (card 5cb844bf): the balances of every linked customer, nothing else; the answer counts.
   * On the scheduler's own guard: a 409 while a round runs.
   */
  @Post("points-sync")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  runPoints() {
    assertUnasImportOn();
    return this.points.runByHand();
  }

  @Get("sync-runs/:runId")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  getRun(@Param("runId") runId: string) {
    return this.repository.getRun(runId);
  }

  @Get("sync-runs")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  listRuns(@Query() query: UnasCustomerSyncRunsQueryDto) {
    return this.repository.listRuns(query.limit);
  }
}
