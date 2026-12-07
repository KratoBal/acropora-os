import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from "@nestjs/common";
import {
  MEDIA_LIBRARY_THUMBNAIL_SIZES,
  PERMISSIONS,
  type AuthenticatedUser,
  type MediaLibraryThumbnailSize,
} from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { MediaLinkService } from "./media-link.service.js";
import {
  MediaLinkCreateDto,
  MediaLinkListQueryDto,
  MediatarSearchQueryDto,
} from "./mediatar.dto.js";
import { MediatarService } from "./mediatar.service.js";

/**
 * THE MEDIATAR'S HTTP SURFACE (task os-mediatar-menu, slices 2 and 3): is the library there, search it, a thumbnail of one asset, and the
 * links of pictures to OS records. Every route needs `mediatar.view`; making or removing a link also needs the right to manage the record
 * (`products.manage` for a product): the library is one shared key, so who may look is decided here, not by Immich. The files are never
 * copied: the thumbnail is fetched from Immich per request and passed through.
 */
@Controller("mediatar")
export class MediatarController {
  constructor(
    private readonly service: MediatarService,
    private readonly links: MediaLinkService,
  ) {}

  @Get("status")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  status() {
    return this.service.status();
  }

  /** The library's albums, for the album picker: who may look at the library may see its albums. */
  @Get("albums")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  albums() {
    return this.service.albums();
  }

  @Get("search")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  search(@Query() query: MediatarSearchQueryDto) {
    return this.service.search(query);
  }

  /**
   * `?size=thumbnail` (the default) or `preview`. The answer is the picture itself, private to the signed-in browser for an hour; the
   * policy header keeps a picture opened on its own address from running anything.
   */
  @Get("assets/:id/thumbnail")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  @Header("Cache-Control", "private, max-age=3600")
  @Header("X-Content-Type-Options", "nosniff")
  @Header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  )
  async thumbnail(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Query("size") size?: string,
  ) {
    const wanted = (size ?? "thumbnail") as MediaLibraryThumbnailSize;
    if (!MEDIA_LIBRARY_THUMBNAIL_SIZES.includes(wanted))
      throw new BadRequestException({
        message: "size is thumbnail or preview",
        code: "invalid_query",
      });
    const image = await this.service.thumbnail(id, wanted);
    return new StreamableFile(image.bytes, {
      type: image.contentType,
      length: image.bytes.length,
    });
  }

  /** The links of one record (the product's pictures), newest first. */
  @Get("links")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  linksOf(@Query() query: MediaLinkListQueryDto) {
    return this.links.forSubject(query.subjectType, query.subjectId);
  }

  /** The links of one picture: where it is already attached. */
  @Get("assets/:id/links")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  linksOfAsset(@Param("id", new ParseUUIDPipe()) id: string) {
    return this.links.forAsset(id);
  }

  /** Attaches a picture to a record. Doing it twice is one link: `created` says whether this call made it. */
  @Post("links")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.PRODUCTS_MANAGE)
  async createLink(
    @Body() input: MediaLinkCreateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { view, created } = await this.links.create(input, user.id);
    return { link: view, created };
  }

  @Delete("links/:id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.PRODUCTS_MANAGE)
  async removeLink(@Param("id") id: string) {
    await this.links.remove(id);
    return { ok: true };
  }
}
