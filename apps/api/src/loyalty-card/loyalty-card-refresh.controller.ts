import { Body, Controller, Get, HttpCode, Post, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import {
  LoyaltyCardWalletRefreshSendDto,
  LoyaltyCardWalletRefreshWindowDto,
} from "./loyalty-card-refresh.dto.js";
import { LoyaltyCardRefreshService } from "./loyalty-card-refresh.service.js";

/**
 * THE RE-SEND OF THE CARD MAIL (card ec749b25), for the settings' managers like the card's texts. `GET` only counts and lists; `POST`
 * sends, and only with the typed confirmation and the count that was seen. See `LoyaltyCardRefreshService` for what the count is.
 */
@Controller("loyalty-card/wallet-refresh")
export class LoyaltyCardRefreshController {
  constructor(private readonly service: LoyaltyCardRefreshService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  preview(@Query() query: LoyaltyCardWalletRefreshWindowDto) {
    return this.service.preview(query.from, query.before);
  }

  @Post()
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  send(
    @Body() body: LoyaltyCardWalletRefreshSendDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.send(body, user.id);
  }
}
