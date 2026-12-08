import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import {
  MediaCollectionAssetsQueryDto,
  MediaCollectionCreateDto,
  MediaCollectionMemberDto,
  MediaCollectionUpdateDto,
} from "./media-collection.dto.js";
import { MediaCollectionService } from "./media-collection.service.js";
import { LIBRARY } from "./media-link-access.js";

/**
 * THE COLLECTIONS OVER HTTP (card b4058c7e). Reading (the list, one collection, its pictures, where a picture stands) needs
 * `mediatar.view`; making, changing, deleting a collection and putting a picture in or taking it out by hand need `mediatar.tag` as
 * well, the right that already decides what a picture is called: a collection is how the library is named. A partner account is refused
 * on every route whatever it carries (os-mediatar-belsos-kapu). The collection ids are cuids, the picture's an Immich UUID.
 */
@Controller("mediatar")
export class MediaCollectionController {
  constructor(private readonly service: MediaCollectionService) {}

  @Get("collections")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  list(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.service.list();
  }

  @Post("collections")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  create(
    @Body() input: MediaCollectionCreateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.create(input, user.id);
  }

  @Get("collections/:id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  get(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.service.get(id);
  }

  @Patch("collections/:id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  update(
    @Param("id") id: string,
    @Body() input: MediaCollectionUpdateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.update(id, input);
  }

  @Delete("collections/:id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  async remove(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    await this.service.remove(id);
    return { ok: true };
  }

  /** One page of the collection's pictures, in the shape of the search's answer (the company's own staff see the place, as in the search). */
  @Get("collections/:id/assets")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  assets(
    @Param("id") id: string,
    @Query() query: MediaCollectionAssetsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.assets(id, query, { place: true });
  }

  /** Where ONE picture stands against every collection (the open picture's section). */
  @Get("assets/:assetId/collections")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  ofAsset(
    @Param("assetId", new ParseUUIDPipe()) assetId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.ofAsset(assetId);
  }

  /** Put the picture in or take it out by hand; answers where the picture stands now. */
  @Put("collections/:id/assets/:assetId")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  setMember(
    @Param("id") id: string,
    @Param("assetId", new ParseUUIDPipe()) assetId: string,
    @Body() input: MediaCollectionMemberDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.setMember(id, assetId, input.mode, user.id);
  }

  /** Back to the rule: the hand row goes; answers where the picture stands now. */
  @Delete("collections/:id/assets/:assetId")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  clearMember(
    @Param("id") id: string,
    @Param("assetId", new ParseUUIDPipe()) assetId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.service.clearMember(id, assetId);
  }
}
