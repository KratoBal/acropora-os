import { Body, Controller, Param, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { LoyaltyCardRequestDto } from "./loyalty-card.dto.js";
import { LoyaltyCardLinkService } from "./loyalty-card-link.service.js";

@Controller("customers/:id/loyalty-card")
export class LoyaltyCardController {
  constructor(private readonly service: LoyaltyCardLinkService) {}

  /** The customer asked for the digital loyalty card: recorded, and the webshop customer linked or created. */
  @Post()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  request(
    @Param("id") id: string,
    @Body() _input: LoyaltyCardRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.request(id, user.id);
  }
}
