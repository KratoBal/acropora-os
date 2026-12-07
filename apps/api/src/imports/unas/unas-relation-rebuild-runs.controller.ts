import { Controller, Get, Query } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { UnasSyncRunsQueryDto } from "./dto/unas-sync-runs-query.dto.js";
import { UnasRelationRebuildRunsService } from "./unas-relation-rebuild-runs.service.js";

/**
 * THE DAILY RUNS OF THE RELATION REBUILD, READ ONLY (task os-kapcsolat-ujraepites-futasok, card 3b61bc07). The same audience as the product sync's
 * run list beside it (`products.view`): the page shows counters and error codes only, no product, name or price. One route, no write.
 */
@Controller("integrations/unas/relation-rebuild-runs")
export class UnasRelationRebuildRunsController {
  constructor(private readonly runs: UnasRelationRebuildRunsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW)
  list(@Query() query: UnasSyncRunsQueryDto) {
    return this.runs.list(query.limit);
  }
}
