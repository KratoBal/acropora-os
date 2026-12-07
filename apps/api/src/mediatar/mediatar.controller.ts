import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  StreamableFile,
} from "@nestjs/common";
import {
  MEDIA_LIBRARY_THUMBNAIL_SIZES,
  PERMISSIONS,
  type MediaLibraryThumbnailSize,
} from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { MediatarSearchQueryDto } from "./mediatar.dto.js";
import { MediatarService } from "./mediatar.service.js";

/**
 * THE MEDIATAR'S HTTP SURFACE (task os-mediatar-menu, slice 2): is the library there, search it, and a thumbnail of one asset. Every
 * route needs `mediatar.view`: the library is one shared key, so who may look is decided here, not by Immich. The files are never
 * copied: the thumbnail is fetched from Immich per request and passed through.
 */
@Controller("mediatar")
export class MediatarController {
  constructor(private readonly service: MediatarService) {}

  @Get("status")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  status() {
    return this.service.status();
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
}
