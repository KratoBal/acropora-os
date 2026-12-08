import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  StreamableFile,
} from "@nestjs/common";
import {
  PERMISSIONS,
  type AuthenticatedUser,
  type MediaDownloadVariant,
} from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "./media-link-access.js";
import { MediaDownloadService } from "./media-download.service.js";
import { MediaDownloadLogQueryDto } from "./mediatar.dto.js";

/** The `Content-Disposition` of a download: a plain ASCII name for old clients and the real one (RFC 5987) beside it. */
export function attachmentOf(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]+/g, "_").replace(/["\\%]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/**
 * THE DOWNLOAD AT ORIGINAL SIZE (card 39bb3232). Two routes, two rights, so the narrow one is a decorator and not an `if`:
 *  - `GET /mediatar/assets/:id/download`: the CLEANED copy (GPS, device, author and free text out, the orientation kept), `mediatar.view`;
 *  - `GET /mediatar/assets/:id/download-original`: the original WITH its metadata, `mediatar.view` AND `mediatar.share` (OWNER and ADMIN);
 *  - `GET /mediatar/downloads`: the log of what was handed out, the same narrow right.
 * Every answer is private (`no-store`) and carries the policy headers of a file that must run nothing; a partner account is refused whatever rights it
 * carries (the library is the company's own material).
 */
@Controller("mediatar")
export class MediaDownloadController {
  constructor(private readonly downloads: MediaDownloadService) {}

  @Get("assets/:id/download")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @Header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  )
  cleaned(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.serve(id, "CLEANED", user);
  }

  @Get("assets/:id/download-original")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @Header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  )
  original(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.serve(id, "ORIGINAL", user);
  }

  @Get("downloads")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  log(
    @Query() query: MediaDownloadLogQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.downloads.log(query);
  }

  private async serve(
    id: string,
    variant: MediaDownloadVariant,
    user: AuthenticatedUser,
  ): Promise<StreamableFile> {
    requireInternalWriter(user, LIBRARY);
    const file = await this.downloads.download(id, variant, user.id);
    return new StreamableFile(file.bytes, {
      type: file.contentType,
      length: file.bytes.length,
      disposition: attachmentOf(file.fileName),
    });
  }
}
