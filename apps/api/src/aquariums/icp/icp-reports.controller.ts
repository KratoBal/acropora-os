import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { IcpLetterService } from "./icp-letter.service.js";
import {
  ApproveIcpLetterDto,
  IcpReportListQueryDto,
  UpdateIcpLetterDto,
} from "./icp-reports.dto.js";
import { IcpReportsService } from "./icp-reports.service.js";

/**
 * THE ICP MENU (card 8c0f2138): reading, and the one write of the laboratory's letter (card d9f9761f, `aquariums.manage`, staff
 * only). Reading takes `icp.view` AND `aquariums.view` (acrobot, 2026-12-11, barracuda's note on #3429): a report
 * shows the aquarium's and the customer's name, so the right to read aquariums is part of the right to read the ICP list, and a later
 * split of the two rights cannot widen what the menu shows. The aquarium's own visibility applies to every row (see the service).
 */
@Controller("icp-reports")
export class IcpReportsController {
  constructor(
    private readonly reports: IcpReportsService,
    private readonly letters: IcpLetterService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ICP_VIEW, PERMISSIONS.AQUARIUMS_VIEW)
  list(
    @Query() query: IcpReportListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.reports.list(query, user);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.ICP_VIEW, PERMISSIONS.AQUARIUMS_VIEW)
  detail(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.reports.detail(id, user);
  }

  @Post(":id/letter/request")
  @RequirePermissions(PERMISSIONS.ICP_VIEW, PERMISSIONS.AQUARIUMS_MANAGE)
  requestLetter(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.letters.request(id, user);
  }

  @Patch(":id/letter")
  @RequirePermissions(PERMISSIONS.ICP_VIEW, PERMISSIONS.AQUARIUMS_MANAGE)
  saveLetter(
    @Param("id") id: string,
    @Body() input: UpdateIcpLetterDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.letters.saveDraft(id, input, user);
  }

  @Post(":id/letter/approve")
  @RequirePermissions(PERMISSIONS.ICP_VIEW, PERMISSIONS.AQUARIUMS_MANAGE)
  approveLetter(
    @Param("id") id: string,
    @Body() input: ApproveIcpLetterDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.letters.approve(id, input, user);
  }
}
