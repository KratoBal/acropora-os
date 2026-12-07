import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import { MediaShareCreateDto, MediaShareListQueryDto } from "./mediatar.dto.js";
import { LIBRARY } from "./media-link-access.js";
import { MediaShareService } from "./media-share.service.js";

/**
 * THE SHARE LINKS' HTTP SURFACE (task os-mediatar-menu). EVERY route needs `mediatar.view` AND `mediatar.share` (OWNER and ADMIN by their
 * role, not the MANAGER): the address in an answer is the secret that opens the pictures, so even reading the list is the narrow right.
 * Revoking is a `POST`, not a `DELETE`: the link row stays (it is the log), only its state changes. A partner account is refused whatever
 * rights it carries (task os-mediatar-belsos-kapu): the library is the company's own material.
 */
@Controller("mediatar/shares")
export class MediaShareController {
  constructor(private readonly shares: MediaShareService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  list(
    @Query() query: MediaShareListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.shares.list({ assetId: query.assetId, kind: query.kind });
  }

  @Post()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  create(
    @Body() input: MediaShareCreateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.shares.create(input, user.id);
  }

  @Post(":id/revoke")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  revoke(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.shares.revoke(id, user.id);
  }
}
