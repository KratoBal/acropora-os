import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import {
  MediaTagAddDto,
  MediaTaggingAlbumSetDto,
  MediaTaggingRunDto,
} from "./media-tag.dto.js";
import { MediaTagService } from "./media-tag.service.js";
import { MediaTaggingAlbums } from "./media-tagging-albums.js";

/**
 * THE MEDIATAR'S TAGS OVER HTTP (mediatar-ai-cimkezes; the contract with the screen: murena 68085, nautilus 68088). Reading needs
 * `mediatar.view`; adding, turning down, restoring, removing a tag and starting a run need `mediatar.tag` as well. The tag id is a
 * row id (cuid), the picture's an Immich UUID. Nothing here writes to Immich. A partner account is refused on every route whatever rights it
 * carries (task os-mediatar-belsos-kapu): the library and its tags are the company's own material.
 */
@Controller("mediatar")
export class MediaTagController {
  constructor(
    private readonly tags: MediaTagService,
    private readonly albums: MediaTaggingAlbums,
  ) {}

  /** The closed lists with their Hungarian labels: the screen shows tags only while this answers. */
  @Get("tag-vocabulary")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  vocabulary(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.vocabulary();
  }

  /** A picture's tags, the turned-down AI tags included (`rejected: true`). */
  @Get("assets/:id/tags")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  tagsOf(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.forAsset(id);
  }

  /** A person's tag. Twice is one tag: `created` says whether this call made it. */
  @Post("assets/:id/tags")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  add(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() input: MediaTagAddDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.add(id, input, user.id);
  }

  @Post("assets/:id/tags/:tagId/reject")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  reject(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("tagId") tagId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.setRejected(id, tagId, true, user.id);
  }

  @Post("assets/:id/tags/:tagId/restore")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  restore(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("tagId") tagId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.setRejected(id, tagId, false, user.id);
  }

  /** Only a person's tag; an AI tag is turned down instead (`reject`, which can be taken back). */
  @Delete("assets/:id/tags/:tagId")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  async remove(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("tagId") tagId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    await this.tags.remove(id, tagId);
    return { ok: true };
  }

  /** The tagging calls of one picture: model, size, detail, tokens and time, measured. */
  @Get("assets/:id/tagging-runs")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  runsOf(
    @Param("id", new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.runsOf(id);
  }

  /** Today's paid tagging calls and tokens against the daily ceiling. */
  @Get("tagging/usage")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  usage(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.usageToday();
  }

  /** The scheduled rounds, newest first (30): what each looked at, sent and spent, and why it stopped. */
  @Get("tagging/batches")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  batches(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.latestBatches();
  }

  /**
   * THE ALBUM SWITCHES (task os-mediatar-cimkezes-albumok; Balázs 2026-12-11, msg 1580890462011531275): every album of the library with
   * its tagging switch. Reading needs `mediatar.tag`; switching needs `settings.manage` (the owner and the admin, as the other system-wide
   * switches) and a reason, which goes to the audit row with who and when.
   */
  @Get("tagging/albums")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  taggingAlbums(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.albums.list();
  }

  @Put("tagging/albums/:albumId")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.SETTINGS_MANAGE)
  setTaggingAlbum(
    @Param("albumId", new ParseUUIDPipe()) albumId: string,
    @Body() input: MediaTaggingAlbumSetDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.albums.set(albumId, input.enabled, input.reason, user.id);
  }

  /** How far the tagging albums are: their picture count, the pictures done, the estimated remainder (task mediatar-cimkezes-allapot). */
  @Get("tagging/progress")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  progress(@CurrentUser() user: AuthenticatedUser) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.progress();
  }

  /** A tagging run on chosen pictures (one picture a request, under the daily ceiling): a paid model call per picture. */
  @Post("tagging/runs")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG)
  run(
    @Body() input: MediaTaggingRunDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.tags.run(input, user.id);
  }
}
