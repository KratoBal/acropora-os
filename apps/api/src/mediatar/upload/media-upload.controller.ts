import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  Body,
  Controller,
  Get,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  MEDIA_UPLOAD_LIMITS,
  PERMISSIONS,
  type AuthenticatedUser,
  type MediaUploadResult,
  type MediaUploadStatus,
} from "@acropora/types";
import { diskStorage } from "multer";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import { MediaUploadGate } from "./media-upload.gate.js";
import { MediaUploadService } from "./media-upload.service.js";

/** Where multer puts an upload while it is checked: the container's temporary disk, one random name per file, deleted after. */
export const MEDIA_UPLOAD_TEMP_DIR = join(tmpdir(), "acropora-mediatar-upload");

/**
 * UPLOADING FROM THE OS INTO THE LIBRARY'S TARGET ALBUM (card 56d7a410). Who: the company's own staff with the Mediatár rights
 * (`mediatar.view` and `mediatar.upload`, its own right since acrobot 68818; a partner account is refused as on every library route). One picture a request; the multipart limits are this
 * route's own: one file of at most 50 MB, one short field, nothing else.
 */
@Controller("mediatar/upload")
export class MediaUploadController {
  constructor(private readonly uploads: MediaUploadService) {}

  /** Is the upload on here: without it the screen shows no upload button. */
  @Get()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  status(@CurrentUser() user: AuthenticatedUser): MediaUploadStatus {
    requireInternalWriter(user, LIBRARY);
    return this.uploads.status();
  }

  @Post()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD)
  @UseGuards(MediaUploadGate)
  @UseInterceptors(
    FileInterceptor("file", {
      storage: diskStorage({
        destination: MEDIA_UPLOAD_TEMP_DIR,
        filename: (_request, _file, done) =>
          done(null, randomBytes(16).toString("hex")),
      }),
      limits: {
        fileSize: MEDIA_UPLOAD_LIMITS.maxBytes,
        files: MEDIA_UPLOAD_LIMITS.filesPerRequest,
        fields: 1,
        fieldSize: 64,
        parts: 2,
        headerPairs: 20,
      },
    }),
  )
  upload(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body("lastModified") lastModified: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MediaUploadResult> {
    requireInternalWriter(user, LIBRARY);
    return this.uploads.upload(
      user.id,
      file ? { path: file.path, size: file.size, lastModified } : undefined,
    );
  }
}
