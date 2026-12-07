import { Controller, Get, Query } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { MediaShareLogQueryDto } from "./media-share-log.dto.js";
import { MediaShareLogService } from "./media-share-log.service.js";

/**
 * THE SHARE LINKS' LOG, READ (mediatar-megosztas-naplo). The same narrow right as the share links themselves: `mediatar.view` AND
 * `mediatar.share` (OWNER and ADMIN by their role, not the MANAGER). Read only: the log is written by the share service, never here.
 */
@Controller("mediatar/share-log")
export class MediaShareLogController {
  constructor(private readonly log: MediaShareLogService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  page(@Query() query: MediaShareLogQueryDto) {
    return this.log.page(query);
  }

  /** The people who made or revoked a link, for the filter. */
  @Get("actors")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  actors() {
    return this.log.actors();
  }
}
