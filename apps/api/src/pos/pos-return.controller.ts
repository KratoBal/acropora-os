import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { CreatePosReturnDto } from "./dto/create-pos-return.dto.js";
import { PosSaleListQueryDto } from "./dto/pos-sale-list-query.dto.js";
import { ResolvePosRedemptionDto } from "./dto/resolve-pos-redemption.dto.js";
import { PosReturnLoyaltyService } from "./pos-return-loyalty.service.js";
import { PosReturnService } from "./pos-return.service.js";

/**
 * THE TILL RETURN (card 0beddccf). Who may sell may take back, and the name stays on the record. The sale's invoice, the points it
 * earned and the cash register's own document are separate steps.
 */
@Controller("pos")
export class PosReturnController {
  constructor(
    private readonly returns: PosReturnService,
    private readonly credits: PosReturnLoyaltyService,
  ) {}

  /** What came back from one sale, and what still can. */
  @Get("sales/:id/returns")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  forSale(@Param("id") id: string) {
    return this.returns.forSale(id);
  }

  /** The same key again gives the same return back. */
  @Post("sales/:id/returns")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  create(
    @Param("id") id: string,
    @Body() dto: CreatePosReturnDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.returns.create(id, dto, user.id);
  }

  /** Every return by its own day, newest first (`createdFrom`, `createdTo`); the morning cash register check reads it. */
  @Get("returns")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  list(@Query() query: PosSaleListQueryDto) {
    return this.returns.list(query);
  }

  /** Returns whose points have not got back to the customer: stopped, or waiting for over an hour (card 3b24c63d). */
  @Get("returns/loyalty-issues")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  loyaltyIssues() {
    return this.credits.issues();
  }

  /** A stopped credit again; safe to repeat, the webshop keeps one entry per return. */
  @Post("returns/:id/loyalty/retry")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  retryLoyalty(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.returns.retryLoyalty(id, user.id);
  }

  /** A stopped credit settled by hand in the webshop; the note goes to the audit log. */
  @Post("returns/:id/loyalty/resolve")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  resolveLoyalty(
    @Param("id") id: string,
    @Body() dto: ResolvePosRedemptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.returns.resolveLoyalty(id, user.id, dto.note);
  }
}
