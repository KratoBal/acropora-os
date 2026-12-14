import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import { refuseMachineWriter } from "./machine-role-write.js";
import {
  MediaProjectAssetsQueryDto,
  MediaProjectCreateDto,
  MediaProjectListQueryDto,
  MediaProjectUpdateDto,
} from "./media-project.dto.js";
import { MediaProjectService } from "./media-project.service.js";
import { LIBRARY } from "./media-link-access.js";

/**
 * THE VIDEO PROJECTS OVER HTTP (task mediatar-projektek-s1). Every route needs `mediatar.view` and nothing more: whoever has the Mediatár
 * may make a project and set its state (acrobot 69139, on Balázs's 3117). A partner account is refused on every route whatever it carries
 * (os-mediatar-belsos-kapu). Nothing here writes to the NAS or to the library: a project's files are read through the library's
 * external library over the NAS folders (slice 3), every library call behind the erased-picture gate.
 */
@Controller("mediatar")
export class MediaProjectController {
  constructor(private readonly service: MediaProjectService) {}

  @Get("projects")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  list(
    @Query() query: MediaProjectListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.list(query.archived === "true");
  }

  /** 201 and `created: true` when made; a second save with the same code makes nothing: 200, `created: false` and the project that is there. */
  @Post("projects")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  async create(
    @Body() input: MediaProjectCreateDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response?: { status(code: number): unknown },
  ) {
    refuseMachineWriter(user, LIBRARY);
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
    refuseMachineWriter(user, LIBRARY);
    requireInternalWriter(user, LIBRARY);
    return this.service.update(id, input, user.id);
  }

  /** The project's folder on the NAS as it is now (card ac6f3a34): nothing written; `off` while the OS does not write to the NAS. */
  @Get("projects/:id/nas-folder")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  nasFolder(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.service.nasFolder(id);
  }

  /** Makes what is missing of the project's folder on the NAS; a folder there is left as it is (the same right as making a project). */
  @Post("projects/:id/nas-folder")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  makeNasFolder(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    refuseMachineWriter(user, LIBRARY);
    requireInternalWriter(user, LIBRARY);
    return this.service.makeNasFolder(id, user.id);
  }

  /** One page of a project folder's files in the library (03_kepek, 08_render or 09_kozzetetel), newest first. */
  @Get("projects/:id/assets")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  assets(
    @Param("id") id: string,
    @Query() query: MediaProjectAssetsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.assets(id, query.folder, query.page, query.size);
  }

  /** Which project a library picture or video belongs to (the open picture's line); null when none. */
  @Get("assets/:assetId/project")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  ofAsset(
    @Param("assetId", new ParseUUIDPipe()) assetId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.projectOfAsset(assetId);
  }
}
