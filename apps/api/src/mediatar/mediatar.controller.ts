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
import {
  RequireAnyPermission,
  RequirePermissions,
} from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "./media-link-access.js";
import { MediaLinkService } from "./media-link.service.js";
import {
  MediaLinkCreateDto,
  MediaLinkListQueryDto,
  MediatarSearchQueryDto,
} from "./mediatar.dto.js";
import { MediaPreviewVolume } from "./media-preview-volume.js";
import { MediatarService } from "./mediatar.service.js";

/**
 * THE MEDIATAR'S HTTP SURFACE (task os-mediatar-menu, slices 2 and 3): is the library there, search it, a thumbnail of one asset, and the
 * links of pictures to OS records. Every route needs `mediatar.view`; making or removing a link also needs the right to manage the record
 * (`products.manage` for a product): the library is one shared key, so who may look is decided here, not by Immich. The files are never
 * copied: the thumbnail is fetched from Immich per request and passed through.
 *
 * THE LIBRARY IS FOR THE COMPANY'S OWN STAFF (task os-mediatar-belsos-kapu, barracuda 68309 point 1): every route that opens the library
 * on `mediatar.view` also refuses a partner account (`requireInternalWriter`), so a partner given `mediatar.view` by hand still sees
 * nothing of it. The link routes that let the service right in decide by the record's kind instead (`media-link-access.ts`), and there
 * every kind is internal-only too.
 */
@Controller("mediatar")
export class MediatarController {
  constructor(
    private readonly service: MediatarService,
    private readonly links: MediaLinkService,
    private readonly previews: MediaPreviewVolume,
  ) {}

  @Get("status")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  status(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.service.status();
  }

  /** The library's albums, for the album picker: who may look at the library may see its albums. */
  @Get("albums")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  albums(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.service.albums();
  }

  @Get("search")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  search(
    @Query() query: MediatarSearchQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    // the company's own staff see where a picture was taken; the place is the server's switch, not the screen's (5fe0bd74)
    return this.service.search(query, { place: true });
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
    @CurrentUser() user: AuthenticatedUser,
    @Query("size") size?: string,
  ) {
    requireInternalWriter(user, LIBRARY);
    const wanted = (size ?? "thumbnail") as MediaLibraryThumbnailSize;
    if (!MEDIA_LIBRARY_THUMBNAIL_SIZES.includes(wanted))
      throw new BadRequestException({
        message: "size is thumbnail or preview",
        code: "invalid_query",
      });
    const image = await this.service.thumbnail(id, wanted);
    // the preview is not a log line of its own (the grid and the open picture are built on it): its volume per person is counted instead
    if (wanted === "preview") this.previews.note(user.id);
    return new StreamableFile(image.bytes, {
      type: image.contentType,
      length: image.bytes.length,
    });
  }

  /** The links of one record (a product, a service ticket, a worksheet), newest first. The service service decides by the KIND of the record. */
  @Get("links")
  @RequireAnyPermission(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.SERVICE_VIEW)
  linksOf(
    @Query() query: MediaLinkListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.links.forSubject(user, query.subjectType, query.subjectId);
  }

  /** The links of one picture: where it is already attached (only the kinds the caller may read). */
  @Get("assets/:id/links")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  linksOfAsset(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.links.forAsset(user, id);
  }

  /**
   * THE PICTURE THROUGH A LINK: the thumbnail of a linked picture for whoever may read the links of that record's kind, with or without
   * `mediatar.view` (a service person sees the pictures of THEIR ticket, the library does not open). The same 404 for a link that is not
   * there and one the caller may not read. Only `?size=thumbnail` without `mediatar.view`.
   */
  @Get("links/:id/thumbnail")
  @RequireAnyPermission(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.SERVICE_VIEW)
  @Header("Cache-Control", "private, max-age=3600")
  @Header("X-Content-Type-Options", "nosniff")
  @Header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  )
  async linkThumbnail(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("size") size?: string,
  ) {
    const wanted = (size ?? "thumbnail") as MediaLibraryThumbnailSize;
    if (!MEDIA_LIBRARY_THUMBNAIL_SIZES.includes(wanted))
      throw new BadRequestException({
        message: "size is thumbnail or preview",
        code: "invalid_query",
      });
    const image = await this.links.thumbnail(user, id, wanted);
    return new StreamableFile(image.bytes, {
      type: image.contentType,
      length: image.bytes.length,
    });
  }

  /** Attaches a picture to a record. Doing it twice is one link: `created` says whether this call made it. The right is the record kind's. */
  @Post("links")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  async createLink(
    @Body() input: MediaLinkCreateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    const { view, created } = await this.links.create(user, input);
    return { link: view, created };
  }

  /** Detaches a link; the right is the one of the link's KIND (a product manager cannot detach a service photo, and the other way round). */
  @Delete("links/:id")
  @RequireAnyPermission(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.SERVICE_MANAGE)
  async removeLink(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.links.remove(user, id);
    return { ok: true };
  }
}
