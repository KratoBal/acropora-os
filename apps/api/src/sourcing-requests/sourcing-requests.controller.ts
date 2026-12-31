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

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import {
  CreateSourcingRequestDto,
  SourcingCountQueryDto,
  SourcingHeaderDto,
  SourcingItemDto,
  SourcingListQueryDto,
  SourcingMergeDto,
  SourcingNoteDto,
  SourcingStatusDto,
} from "./dto/sourcing-request.dto.js";
import { SourcingRequestsService } from "./sourcing-requests.service.js";

/**
 * BESZERZÉSTÁMOGATÁS (beszerzes-s1, card 7fdeb4bb): reads behind `sourcing.view`, writes behind `sourcing.manage`.
 * Explicit actions for the status (a step with the status the screen saw) and the log; the header and an item are
 * edited with PATCH, the status never (it has its own route, its own checks and its own log row).
 *
 * The static `turn-counts` and `owner-options` stand BEFORE `:id`, so they are never read as an id.
 */
@Controller("sourcing-requests")
export class SourcingRequestsController {
  constructor(private readonly service: SourcingRequestsService) {}

  /** The list: `open`, `status`, `channel`, `ownerId`, `overdue`, `q`, `cursor`. */
  @Get()
  @RequirePermissions(PERMISSIONS.SOURCING_VIEW)
  list(
    @Query() query: SourcingListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.list(user, query);
  }

  /** The turn buttons' numbers (S2 design): each turn, all, and the overdue or stale ones, within the same filters. */
  @Get("turn-counts")
  @RequirePermissions(PERMISSIONS.SOURCING_VIEW)
  turnCounts(
    @Query() query: SourcingCountQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.turnCounts(user, query);
  }

  /** Who may own a request (active colleagues with `sourcing.manage`). */
  @Get("owner-options")
  @RequirePermissions(PERMISSIONS.SOURCING_VIEW)
  ownerOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.service.ownerOptions(user);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.SOURCING_VIEW)
  detail(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.detail(id, user);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  create(
    @Body() input: CreateSourcingRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(input, user);
  }

  @Patch(":id")
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  update(
    @Param("id") id: string,
    @Body() input: SourcingHeaderDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(id, input, user);
  }

  @Post(":id/items")
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  addItem(
    @Param("id") id: string,
    @Body() input: SourcingItemDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.addItem(id, input, user);
  }

  @Patch(":id/items/:itemId")
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  updateItem(
    @Param("id") id: string,
    @Param("itemId") itemId: string,
    @Body() input: SourcingItemDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateItem(id, itemId, input, user);
  }

  /** A status step; 409 with the current status if the item moved since the screen showed it. */
  @Post(":id/items/:itemId/status")
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  changeStatus(
    @Param("id") id: string,
    @Param("itemId") itemId: string,
    @Body() input: SourcingStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.changeStatus(id, itemId, input, user);
  }

  /** Pieces of the same thing entered one by one, merged into this item: counts added, photos and log moved (Luca, 2026-12-15). */
  @Post(":id/items/:itemId/merge")
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  mergeItems(
    @Param("id") id: string,
    @Param("itemId") itemId: string,
    @Body() input: SourcingMergeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.mergeItems(id, itemId, input.itemIds, user);
  }

  /** A contact with the customer or a remark, on the log. */
  @Post(":id/notes")
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  addNote(
    @Param("id") id: string,
    @Body() input: SourcingNoteDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.addNote(id, input, user);
  }
}
