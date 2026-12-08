import { Body, Controller, Get, Param, Patch, Post, Res } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import {
  MediaProjectCreateDto,
  MediaProjectUpdateDto,
} from "./media-project.dto.js";
import { MediaProjectService } from "./media-project.service.js";
import { LIBRARY } from "./media-link-access.js";

/**
 * THE VIDEO PROJECTS OVER HTTP (task mediatar-projektek-s1). Every route needs `mediatar.view` and nothing more: whoever has the Mediatár
 * may make a project and set its state (acrobot 69139, on Balázs's 3117). A partner account is refused on every route whatever it carries
 * (os-mediatar-belsos-kapu). Nothing here writes to the NAS.
 */
@Controller("mediatar")
export class MediaProjectController {
  constructor(private readonly service: MediaProjectService) {}

  @Get("projects")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  list(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.service.list();
  }

  /** 201 and `created: true` when made; a second save with the same code makes nothing: 200, `created: false` and the project that is there. */
  @Post("projects")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  async create(
    @Body() input: MediaProjectCreateDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response?: { status(code: number): unknown },
  ) {
    requireInternalWriter(user, LIBRARY);
    const result = await this.service.create(input, user.id);
    if (!result.created) response?.status(200);
    return result;
  }

  @Get("projects/:id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  get(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.service.get(id);
  }

  @Patch("projects/:id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  update(
    @Param("id") id: string,
    @Body() input: MediaProjectUpdateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.update(id, input, user.id);
  }
}
