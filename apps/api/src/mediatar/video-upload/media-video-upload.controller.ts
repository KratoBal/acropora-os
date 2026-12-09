import type { Readable } from "node:stream";

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import {
  MEDIA_UPLOAD_VIDEO_KINDS,
  MEDIA_VIDEO_UPLOAD_LIMITS,
  PERMISSIONS,
  type AuthenticatedUser,
  type MediaVideoUploadStatus,
  type MediaVideoUploadView,
} from "@acropora/types";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import { MediaVideoUploadService } from "./media-video-upload.service.js";

/** The start of a video upload: how big, and which kind. The person's file name is NOT sent and not stored: the library name is generated. */
export class MediaVideoUploadInitDto {
  @IsInt()
  @Min(1)
  @Max(MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes)
  sizeBytes!: number;

  @IsIn([...MEDIA_UPLOAD_VIDEO_KINDS])
  extension!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  lastModified?: string;
}

/**
 * THE CHUNKED VIDEO UPLOAD'S ROUTES (card 3c51d89f; plan exchange-out/mediatar-video-feltoltes-terv.md v2). Who: the company's own staff with the
 * Mediatár rights (`mediatar.view` and `mediatar.upload`, as the picture upload; a partner account is refused as on every library route). The chunk is a
 * RAW body (`application/octet-stream`, at most 8 MiB, far under the web proxy's 64 MiB in-memory copy): no multipart, nothing parsed, the bytes go to the
 * disk as they come. Every route that names an upload reads it by (id, the caller): another person's id is a 404.
 */
@Controller("mediatar/upload/video")
export class MediaVideoUploadController {
  constructor(private readonly uploads: MediaVideoUploadService) {}

  /** Is the video upload on here, and the running upload of this person (the screen resumes it). */
  @Get()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD)
  status(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MediaVideoUploadStatus> {
    requireInternalWriter(user, LIBRARY);
    return this.uploads.status(user.id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD)
  init(
    @Body() dto: MediaVideoUploadInitDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MediaVideoUploadView> {
    requireInternalWriter(user, LIBRARY);
    return this.uploads.init(user.id, dto);
  }

  /** The state and the chunks the server holds: the client resumes from this. */
  @Get(":id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD)
  get(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MediaVideoUploadView> {
    requireInternalWriter(user, LIBRARY);
    return this.uploads.get(user.id, id);
  }

  /** One chunk, idempotent: the same number sent again replaces it. */
  @Put(":id/chunks/:n")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD)
  async chunk(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("n", new ParseIntPipe()) n: number,
    @Req() request: Readable,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    requireInternalWriter(user, LIBRARY);
    await this.uploads.putChunk(user.id, id, n, request);
  }

  /** Finish: the answer is a 202 at once, the work runs in the background; follow it with `GET :id`. A second call on the same upload changes nothing. */
  @Post(":id/complete")
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD)
  complete(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MediaVideoUploadView> {
    requireInternalWriter(user, LIBRARY);
    return this.uploads.complete(user.id, id);
  }

  @Delete(":id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD)
  abort(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MediaVideoUploadView> {
    requireInternalWriter(user, LIBRARY);
    return this.uploads.abort(user.id, id);
  }
}
