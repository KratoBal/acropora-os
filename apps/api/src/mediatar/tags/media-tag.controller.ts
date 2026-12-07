import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import { MediaTagAddDto, MediaTaggingRunDto } from "./media-tag.dto.js";
import { MediaTagService } from "./media-tag.service.js";

/**
 * THE MEDIATAR'S TAGS OVER HTTP (mediatar-ai-cimkezes; the contract with the screen: murena 68085, nautilus 68088). Reading needs
 * `mediatar.view`; adding, turning down, restoring, removing a tag and starting a run need `mediatar.tag` as well. The tag id is a
 * row id (cuid), the picture's an Immich UUID. Nothing here writes to Immich. A partner account is refused on every route whatever rights it
 * carries (task os-mediatar-belsos-kapu): the library and its tags are the company's own material.
 */
@Controller("mediatar")
export class MediaTagController {
  constructor(private readonly tags: MediaTagService) {}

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

  /** How far the tagging album is: its picture count, the pictures done, the estimated remainder (task mediatar-cimkezes-allapot). */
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
