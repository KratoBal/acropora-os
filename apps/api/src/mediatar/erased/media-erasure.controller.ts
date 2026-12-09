import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import {
  MediaErasurePreviewDto,
  MediaErasureRequestDto,
} from "./media-erasure.dto.js";
import { MediaErasureService } from "./media-erasure.service.js";

/**
 * THE ERASURE REQUEST (os-mediatar-eltunt-kepek PR 3b): pictures erased from the OS at once on a person's request, their share links
 * revoked, and the step in Immich left on the requester's task list. At the share level (mediatar.view, mediatar.tag AND mediatar.share:
 * OWNER and ADMIN), as the cleanup: it deletes for good. For the company's own staff.
 */
@Controller("mediatar/erasure-requests")
export class MediaErasureController {
  constructor(private readonly erasure: MediaErasureService) {}

  /** The pictures of an erasure before it (card e3c2977b): what to show, and the hash the request carries back. Writes nothing. */
  @Post("preview")
  @RequirePermissions(
    PERMISSIONS.MEDIATAR_VIEW,
    PERMISSIONS.MEDIATAR_TAG,
    PERMISSIONS.MEDIATAR_SHARE,
  )
  preview(
    @Body() dto: MediaErasurePreviewDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.erasure.preview(dto);
  }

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

  /** The requests, newest first: which still wait for the person's step in Immich, and which are past their 72 hours. */
  @Get()
  @RequirePermissions(
    PERMISSIONS.MEDIATAR_VIEW,
    PERMISSIONS.MEDIATAR_TAG,
    PERMISSIONS.MEDIATAR_SHARE,
  )
  list(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.erasure.list();
  }

  /** One request, with the answer to the person (its two sentences from the settings, and whether it is complete). */
  @Get(":id")
  @RequirePermissions(
    PERMISSIONS.MEDIATAR_VIEW,
    PERMISSIONS.MEDIATAR_TAG,
    PERMISSIONS.MEDIATAR_SHARE,
  )
  get(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.erasure.get(id);
  }

  /** The person's step in Immich done: marked only when the library shows none of the pictures and no link is left (409 otherwise). */
  @Post(":id/immich-done")
  @RequirePermissions(
    PERMISSIONS.MEDIATAR_VIEW,
    PERMISSIONS.MEDIATAR_TAG,
    PERMISSIONS.MEDIATAR_SHARE,
  )
  immichDone(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.erasure.immichDone(id, user.id);
  }
}
