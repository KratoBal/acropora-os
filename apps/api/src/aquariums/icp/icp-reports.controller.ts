import { Controller, Get, Param, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { IcpReportListQueryDto } from "./icp-reports.dto.js";
import { IcpReportsService } from "./icp-reports.service.js";

/** THE ICP MENU (card 8c0f2138): read only, `icp.view`. The aquarium's own visibility applies to every row (see the service). */
@Controller("icp-reports")
export class IcpReportsController {
  constructor(private readonly reports: IcpReportsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ICP_VIEW)
  list(
    @Query() query: IcpReportListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.reports.list(query, user);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.ICP_VIEW)
  detail(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.reports.detail(id, user);
  }
}
