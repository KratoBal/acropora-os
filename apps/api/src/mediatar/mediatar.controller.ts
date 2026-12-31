import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
} from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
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
import { refuseMachineWriter } from "./machine-role-write.js";
import { LIBRARY } from "./media-link-access.js";
import { MediaLinkService } from "./media-link.service.js";
import {
  MediaLinkCreateDto,
  MediaLinkListQueryDto,
  MediatarSearchQueryDto,
} from "./mediatar.dto.js";
import { MediaPreviewVolume } from "./media-preview-volume.js";
import type { MediaLibraryVideoStream } from "./immich.client.js";
import { MediaDownloadService } from "./media-download.service.js";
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
    private readonly downloads: MediaDownloadService,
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

  /**
   * A VIDEO TO PLAY (task os-mediatar-video-lejatszas): the library's transcoded copy, streamed, with the browser's `Range` passed on, so
   * the player (Safari on an iPhone too) seeks with 206 answers. The right is the picture preview's (`mediatar.view`, internal only). Only
   * a type a browser plays goes out (`MediatarService.video`): a ProRes or BRAW original never, a video with no such copy yet is a 409
   * `video_not_transcoded`; but an original a browser plays (an h264 `.mp4`) goes out unchanged, with its metadata, so every playback START
   * is a row of the download log (`PLAYBACK`, once per person and video in an hour; barracuda on #3358, acrobot's decision). When the
   * viewer leaves, the library's answer is stopped.
   */
  @Get("assets/:id/video")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  async video(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Headers("range") range: string | undefined,
    // NOT passthrough: Nest's reply sets the method's status (200) over a 206 (platform-express `reply`), so this route writes itself
    @Res() response: ServerResponse,
  ): Promise<void> {
    requireInternalWriter(user, LIBRARY);
    // the library's errors (404, 409, 502) are thrown here, before a byte is written, and the exception filter answers them as JSON
    const asked = singleByteRange(range);
    const stream = await this.service.video(id, asked);
    // the start of a playback is a row of the download log (barracuda on #3358, acrobot's decision): the bytes may be the original with
    // its metadata. Seeking (a range from elsewhere) writes none; a log that cannot be written stops the video (fail closed, as a download)
    if (isPlaybackStart(asked))
      try {
        await this.downloads.notePlayback(id, user.id, videoSizeOf(stream));
      } catch (error) {
        stream.cancel();
        throw error;
      }
    sendVideo(response, stream);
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
    refuseMachineWriter(user, LIBRARY);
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
    refuseMachineWriter(user, LIBRARY);
    await this.links.remove(user, id);
    return { ok: true };
  }
}

/**
 * The browser's `Range`, only as ONE byte range (`bytes=0-`, `bytes=100-199`, `bytes=-500`): that is what a video player sends. Anything
 * else (several ranges, another unit, a malformed one) is dropped, and the whole video is asked for.
 */
export function singleByteRange(header: string | undefined): string | null {
  const value = header?.trim() ?? "";
  return /^bytes=(\d+-\d*|-\d+)$/.test(value) ? value : null;
}

/**
 * Writes a video answer: the status (206 for a range), the type and length the library declared, `Accept-Ranges` and `Content-Range`,
 * the same private cache, `nosniff` and sandbox policy as a picture, then the stream. When the viewer leaves (the player seeks and drops
 * the old request, or the page is closed), the library's answer is stopped; a library stream that breaks ends the response.
 */
export function sendVideo(
  response: ServerResponse,
  stream: MediaLibraryVideoStream,
): void {
  response.statusCode = stream.status;
  response.setHeader("Content-Type", stream.contentType);
  if (stream.contentLength !== null)
    response.setHeader("Content-Length", String(stream.contentLength));
  response.setHeader("Accept-Ranges", "bytes");
  if (stream.contentRange)
    response.setHeader("Content-Range", stream.contentRange);
  response.setHeader("Cache-Control", "private, max-age=3600");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  );
  const body = Readable.fromWeb(
    stream.body as Parameters<typeof Readable.fromWeb>[0],
  );
  response.on("close", () => {
    stream.cancel();
    body.destroy();
  });
  body.on("error", () => response.destroy());
  body.pipe(response);
}

/**
 * A playback's start: no range, or one from the first byte (the player's first request, and the screen's two-byte check). A signal, not a
 * control: a client asking `bytes=1-` on purpose is not a start (barracuda on #3358; docs/mediatar-immich.md, Video playback).
 */
export function isPlaybackStart(range: string | null): boolean {
  return range === null || range.startsWith("bytes=0-");
}

/** The video's whole size: the total of `Content-Range` (`bytes 0-1/1000`), else the length of a whole answer, else 0. */
export function videoSizeOf(
  stream: Pick<
    MediaLibraryVideoStream,
    "contentRange" | "contentLength" | "status"
  >,
): number {
  const total = /\/(\d+)$/.exec(stream.contentRange ?? "")?.[1];
  if (total) return Number(total);
  return stream.status === 200 ? (stream.contentLength ?? 0) : 0;
}
