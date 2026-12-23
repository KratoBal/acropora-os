import { Body, Controller, Get, Post, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { StockCorrectionRequestDto } from "./dto/stock-correction.dto.js";
import { StockCorrectionService } from "./stock-correction.service.js";

/// One variant's stock set by hand in the main warehouse, with its current value as the guard (stock-correction.ts; acrobot
/// 77877). INVENTORY_MANAGE, like the leltár; the actor is always @CurrentUser().
@Controller("inventory/stock-corrections")
export class StockCorrectionController {
  constructor(private readonly service: StockCorrectionService) {}

  /// What the product page shows before a correction (stock-correction-view.ts); read only, so INVENTORY_VIEW.
  @Get()
  @RequirePermissions(PERMISSIONS.INVENTORY_VIEW)
  view(@Query("productId") productId: string | undefined) {
    return this.service.view(typeof productId === "string" ? productId : "");
  }

  @Post()
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  correct(
    @Body() body: StockCorrectionRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.correct(body, user.id);
  }
}
