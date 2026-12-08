import { Body, Controller, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import { MediaErasureRequestDto } from "./media-erasure.dto.js";
import { MediaErasureService } from "./media-erasure.service.js";

/**
 * THE ERASURE REQUEST (os-mediatar-eltunt-kepek PR 3b): pictures erased from the OS at once on a person's request, their share links
 * revoked, and the step in Immich left on the requester's task list. At the share level (mediatar.view, mediatar.tag AND mediatar.share:
 * OWNER and ADMIN), as the cleanup: it deletes for good. For the company's own staff.
 */
@Controller("mediatar/erasure-requests")
export class MediaErasureController {
  constructor(private readonly erasure: MediaErasureService) {}

  @Post()
  @RequirePermissions(
    PERMISSIONS.MEDIATAR_VIEW,
    PERMISSIONS.MEDIATAR_TAG,
    PERMISSIONS.MEDIATAR_SHARE,
  )
  request(
    @Body() dto: MediaErasureRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.erasure.request(dto, user.id);
  }
}
