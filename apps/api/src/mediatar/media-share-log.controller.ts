import { Controller, Get, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "./media-link-access.js";
import { MediaShareLogQueryDto } from "./media-share-log.dto.js";
import { MediaShareLogService } from "./media-share-log.service.js";

/**
 * THE SHARE LINKS' LOG, READ (mediatar-megosztas-naplo). The same narrow right as the share links themselves: `mediatar.view` AND
 * `mediatar.share` (OWNER and ADMIN by their role, not the MANAGER). Read only: the log is written by the share service, never here.
 * A partner account is refused whatever rights it carries (task os-mediatar-belsos-kapu), like the share links themselves.
 */
@Controller("mediatar/share-log")
export class MediaShareLogController {
  constructor(private readonly log: MediaShareLogService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  page(
    @Query() query: MediaShareLogQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.log.page(query);
  }

  /** The people who made or revoked a link, for the filter. */
  @Get("actors")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  actors(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.log.actors();
  }
}
