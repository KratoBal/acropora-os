import { Body, Controller, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import { MediaMissingCleanupService } from "./media-missing-cleanup.service.js";
import { MediaMissingCleanupDto } from "./media-missing.dto.js";

/**
 * THE MISSING-PICTURE CLEANUP (task os-mediatar-eltunt-kepek, PR 2): its dry run, the list a person reads before anything is cleaned, and
 * the cleanup of that list by its hash. The dry run is a POST too, because it writes the album memory and the re-asked pictures'
 * sightings (it deletes nothing). Both at the share level (mediatar.view, mediatar.tag AND mediatar.share: OWNER and ADMIN; acrobot
 * 69025): a cleanup deletes across many pictures at once, it is not tagging. For the company's own staff.
 */
@Controller("mediatar/missing")
export class MediaMissingController {
  constructor(private readonly cleanup: MediaMissingCleanupService) {}

  @Post("dry-run")
  @RequirePermissions(
    PERMISSIONS.MEDIATAR_VIEW,
    PERMISSIONS.MEDIATAR_TAG,
    PERMISSIONS.MEDIATAR_SHARE,
  )
  dryRun(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.cleanup.dryRun();
  }

  /** THE CLEANUP of the dry list named by `planHash` (see `MediaMissingCleanupService.apply`): 409 when the list changed or is blocked. */
  @Post("cleanup")
  @RequirePermissions(
    PERMISSIONS.MEDIATAR_VIEW,
    PERMISSIONS.MEDIATAR_TAG,
    PERMISSIONS.MEDIATAR_SHARE,
  )
  clean(
    @Body() dto: MediaMissingCleanupDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.cleanup.apply(dto.planHash, user.id);
  }
}
