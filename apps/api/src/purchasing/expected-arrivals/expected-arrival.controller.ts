import { Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { ExpectedArrivalIntakeService } from "./expected-arrival-intake.service.js";
import { ExpectedArrivalListQueryDto } from "./expected-arrival-list-query.dto.js";
import { ExpectedArrivalService } from "./expected-arrival.service.js";

/**
 * VÁRHATÓ BEÉRKEZÉSEK: the list (mail and NAV), one arrival for the editor,
 * the mail pull's state, and a manual run.
 */
@Controller("purchasing/expected-arrivals")
export class ExpectedArrivalController {
  constructor(
    private readonly intake: ExpectedArrivalIntakeService,
    private readonly arrivals: ExpectedArrivalService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PURCHASING_VIEW)
  list(@Query() query: ExpectedArrivalListQueryDto) {
    return this.arrivals.list(query);
  }

  @Get("sync")
  @RequirePermissions(PERMISSIONS.PURCHASING_VIEW)
  status() {
    return this.intake.status();
  }

  @Post("sync")
  @RequirePermissions(PERMISSIONS.PURCHASING_MANAGE)
  sync() {
    return this.intake.sync("MANUAL");
  }

  /** OLVASATLAN MELLÉKLETEK (card bc73bb39): the unread mailbox PDFs nobody has handled, with their error code. */
  @Get("documents/unread")
  @RequirePermissions(PERMISSIONS.PURCHASING_VIEW)
  unreadDocuments() {
    return this.intake.unreadDocuments();
  }

  /** ÚJRAOLVASÁS: one unread document read again from its kept bytes (after an adapter fix), audited. */
  @Post("documents/:documentId/reread")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.PURCHASING_MANAGE)
  reread(
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.intake.reread(documentId, user.id);
  }

  /** The other answer to a version that waits because its sender is not verified: it replaces nothing. */
  @Post("documents/:documentId/reject")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.PURCHASING_MANAGE)
  reject(
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.intake.reject(documentId, user.id);
  }

  // After "sync": a literal route first, then the parameter.
  @Get(":id")
  @RequirePermissions(PERMISSIONS.PURCHASING_VIEW)
  detail(@Param("id") id: string) {
    return this.arrivals.detail(id);
  }

  /** "Nem kell": the arrival leaves the list, audited; `restore` undoes it. */
  @Post(":id/dismiss")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.PURCHASING_MANAGE)
  dismiss(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.arrivals.dismiss(id, user.id);
  }

  @Post(":id/restore")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.PURCHASING_MANAGE)
  restore(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.arrivals.restore(id, user.id);
  }
}
