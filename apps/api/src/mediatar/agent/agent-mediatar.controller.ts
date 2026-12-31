import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import {
  hasPermission,
  MEDIA_LIBRARY_THUMBNAIL_SIZES,
  PERMISSIONS,
  type AuthenticatedUser,
  type MediaLibraryThumbnailSize,
} from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { Public } from "../../auth/decorators/public.decorator.js";
import { ContentAgentGuard } from "../../content/content-agent.guard.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { attachmentOf } from "../media-download.controller.js";
import { MediaDownloadService } from "../media-download.service.js";
import { LIBRARY } from "../media-link-access.js";
import { MediaPreviewVolume } from "../media-preview-volume.js";
import { MediatarSearchQueryDto } from "../mediatar.dto.js";
import { MediatarService } from "../mediatar.service.js";

/**
 * THE CONTENT AGENT'S READ-ONLY DOOR TO THE MEDIATAR (card fd0ef709; acrobot 72285, Balázs: Picasso downloads post photos).
 *
 * The content agent works with its service token, and the global `AuthGuard` only knows sessions, so the `/mediatar` routes never
 * see that token. This is the same door as `agent-product-data`: `ContentAgentGuard` checks the token list and an active account
 * with `content.manage`, and `@Public()` only steps the global guard aside. Because the `PermissionGuard` steps aside with it, the
 * `mediatar.view` check is made here, on every route.
 *
 * ONLY `GET`, and only four of them: the albums, the search, a thumbnail or preview, and the CLEANED download. No original
 * (that needs `mediatar.share`), no video, no links, no projects, nothing that writes. The search leaves the picture's place and
 * description out (`place: false`), as for every reader who is not the company's own staff: what the agent reads goes into a
 * public post.
 */
@Public()
@UseGuards(ContentAgentGuard)
@Controller("agent-mediatar")
export class AgentMediatarController {
  constructor(
    private readonly service: MediatarService,
    private readonly previews: MediaPreviewVolume,
    private readonly downloads: MediaDownloadService,
  ) {}

  @Get("albums")
  albums(@CurrentUser() user: AuthenticatedUser) {
    requireLibraryReader(user);
    return this.service.albums();
  }

  @Get("search")
  search(
    @Query() query: MediatarSearchQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireLibraryReader(user);
    return this.service.search(query, { place: false });
  }

  /** `?size=thumbnail` (the default) or `preview`, as on the library's own route. */
  @Get("assets/:id/thumbnail")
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
    requireLibraryReader(user);
    const wanted = (size ?? "thumbnail") as MediaLibraryThumbnailSize;
    if (!MEDIA_LIBRARY_THUMBNAIL_SIZES.includes(wanted))
      throw new BadRequestException({
        message: "size is thumbnail or preview",
        code: "invalid_query",
      });
    const image = await this.service.thumbnail(id, wanted);
    if (wanted === "preview") this.previews.note(user.id);
    return new StreamableFile(image.bytes, {
      type: image.contentType,
      length: image.bytes.length,
    });
  }

  /** The cleaned copy (no metadata), a row of the download log as for a person. */
  @Get("assets/:id/download")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @Header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  )
  async cleaned(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireLibraryReader(user);
    const file = await this.downloads.download(id, "CLEANED", user.id);
    return new StreamableFile(file.bytes, {
      type: file.contentType,
      length: file.bytes.length,
      disposition: attachmentOf(file.fileName),
    });
  }
}

/** The library's own right, checked here because `@Public()` stepped the `PermissionGuard` aside. */
function requireLibraryReader(user: AuthenticatedUser) {
  if (!hasPermission(user, PERMISSIONS.MEDIATAR_VIEW))
    throw new ForbiddenException("Nincs jogosultságod a Mediatárhoz.");
  requireInternalWriter(user, LIBRARY);
}
