import { Controller, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import { MediaMissingCleanupService } from "./media-missing-cleanup.service.js";

/**
 * THE MISSING-PICTURE CLEANUP (task os-mediatar-eltunt-kepek, PR 2): for now only its dry run, the list a person reads before anything is
 * cleaned. A POST, because the run writes the album memory and the re-asked pictures' sightings; it deletes nothing. Behind mediatar.view
 * and mediatar.tag (the cleanup it plans removes tags), for the company's own staff.
 */
@Controller("mediatar/missing")
export class MediaMissingController {
  constructor(private readonly cleanup: MediaMissingCleanupService) {}

  @Post("dry-run")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  dryRun(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.cleanup.dryRun();
  }
}
