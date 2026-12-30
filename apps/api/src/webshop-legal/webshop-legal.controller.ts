import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  UseInterceptors,
} from "@nestjs/common";
import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import {
  PERMISSIONS,
  WEBSHOP_LEGAL_TEST_VERSION,
  webshopLegalIsComplete,
  webshopLegalMissing,
  webshopLegalParagraphs,
  type AuthenticatedUser,
  type WebshopLegalOverview,
} from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import {
  LEGAL_TOO_LONG,
  LegalBodyInterceptor,
} from "./webshop-legal-body.interceptor.js";
import { WebshopLegalRepository } from "./webshop-legal.repository.js";
import {
  LEGAL_VERSION_ID,
  isLegalBlockId,
  isLegalVersion,
  legalOverview,
  textsOf,
  versionsOf,
} from "./webshop-legal.view.js";

/**
 * AT MOST THIS MANY CHARACTERS A TEXT: a long terms-and-conditions text is some tens of thousands; the limit is there so a pasted file
 * (a whole page's markup, a book) is refused instead of being stored and mailed to every customer.
 */
export const LEGAL_TEXT_MAX = 200_000;

export class SaveWebshopLegalTextDto {
  @IsString()
  @MaxLength(LEGAL_TEXT_MAX, { message: LEGAL_TOO_LONG })
  text!: string;
}

export class CreateWebshopLegalVersionDto {
  @IsString() @MinLength(3) @MaxLength(63) id!: string;
  @IsString() @MinLength(3) @MaxLength(120) label!: string;
  /** Copy this version's four texts into the new one (an unknown id is a 404). */
  @IsOptional() @IsString() copyFrom?: string;
}

export class ActivateWebshopLegalVersionDto {
  @IsString() @MinLength(1) @MaxLength(63) version!: string;
}

const LOCKED =
  "A verzióval már ment ki visszaigazoló, ezért a szövege nem módosítható: hozz létre belőle új verziót, és azt szerkeszd.";

/**
 * THE ORDER CONFIRMATION'S LEGAL TEXTS AND VERSIONS (acrobot 77757, 77794, 77796, 2026-12-22): the settings page "Webshop jogi szövegek" reads and saves them here, with
 * the same right as the mail templates (`SETTINGS_MANAGE`). A version is what the checkout records (`legal_version`): one of the code's three or one an editor
 * created; its text is plain text, paragraphs separated by a blank line; an empty text deletes the row (the block is the marked placeholder again, and a live
 * confirmation holds). A version a live confirmation has gone out with is LOCKED (409 on a text save): a change is a new version. Exactly one version is ACTIVE:
 * the one the live checkout records, and only a COMPLETE, non-test version can be made active.
 */
@Controller("settings/webshop-legal")
@UseInterceptors(LegalBodyInterceptor)
export class WebshopLegalController {
  constructor(private readonly repository: WebshopLegalRepository) {}

  private async overviewNow(): Promise<WebshopLegalOverview> {
    return legalOverview(
      await this.repository.rows(),
      await this.repository.versionRows(),
    );
  }

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  overview(): Promise<WebshopLegalOverview> {
    return this.overviewNow();
  }

  @Put(":version/:blockId")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async save(
    @Param("version") version: string,
    @Param("blockId") blockId: string,
    @Body() input: SaveWebshopLegalTextDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<WebshopLegalOverview> {
    const stored = versionsOf(await this.repository.versionRows());
    if (!isLegalVersion(version, stored))
      throw new NotFoundException("Nincs ilyen jogi verzió.");
    if (!isLegalBlockId(blockId))
      throw new NotFoundException("Nincs ilyen jogi dokumentum.");
    if (typeof input?.text !== "string")
      throw new BadRequestException("A szöveg kötelező.");
    /*
      A TEXT WITHOUT A PARAGRAPH (empty, blank lines) IS NO TEXT: the row goes. Otherwise a block of spaces would be "saved" and
      the version would look complete in the list while the mail still printed the placeholder.
    */
    const text =
      webshopLegalParagraphs(input.text).length === 0
        ? null
        : input.text.replace(/\r\n?/g, "\n");
    const result = await this.repository.saveText({
      version,
      blockId,
      text,
      updatedByUserId: user.id,
    });
    if (result === "locked") throw new ConflictException(LOCKED);
    if (result === "unknown-version")
      throw new NotFoundException("Nincs ilyen jogi verzió.");
    return this.overviewNow();
  }

  @Post("versions")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async createVersion(
    @Body() input: CreateWebshopLegalVersionDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<WebshopLegalOverview> {
    const stored = versionsOf(await this.repository.versionRows());
    if (isLegalVersion(input.id, stored))
      throw new ConflictException("Már van ilyen azonosítójú jogi verzió.");
    if (!LEGAL_VERSION_ID.test(input.id))
      throw new BadRequestException(
        "A verzió azonosítója kisbetűből, számból és kötőjelből áll (3-63 karakter, nem kezdődhet kötőjellel).",
      );
    // an object property name (`constructor`, `toString`...) is no id: the maps the shared package and the view build are keyed by it
    if (input.id in {})
      throw new BadRequestException(
        "Ez az azonosító foglalt, válassz másikat.",
      );
    if (!input.label.trim())
      throw new BadRequestException("A verzió megnevezése kötelező.");
    if (input.copyFrom && !isLegalVersion(input.copyFrom, stored))
      throw new NotFoundException("Nincs ilyen jogi verzió a másoláshoz.");
    const result = await this.repository.createVersion({
      id: input.id,
      label: input.label.trim(),
      copyFrom: input.copyFrom ?? null,
      createdByUserId: user.id,
    });
    if (result === "exists")
      throw new ConflictException("Már van ilyen azonosítójú jogi verzió.");
    if (result === "unknown-version")
      throw new NotFoundException("Nincs ilyen jogi verzió a másoláshoz.");
    return this.overviewNow();
  }

  @Put("active")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async activate(
    @Body() input: ActivateWebshopLegalVersionDto,
  ): Promise<WebshopLegalOverview> {
    const versionRows = await this.repository.versionRows();
    const stored = versionsOf(versionRows);
    if (!isLegalVersion(input.version, stored))
      throw new NotFoundException("Nincs ilyen jogi verzió.");
    if (input.version === WEBSHOP_LEGAL_TEST_VERSION)
      throw new BadRequestException(
        "A teszt kirakat verziója nem lehet az éles kassza aktív verziója.",
      );
    const texts = textsOf(await this.repository.rows());
    if (!webshopLegalIsComplete(input.version, texts, stored))
      throw new ConflictException(
        `A verzió nem aktiválható, amíg hiányzik: ${webshopLegalMissing(input.version, texts, stored).join(", ")}.`,
      );
    const result = await this.repository.activate(input.version);
    if (result === "unknown-version")
      throw new NotFoundException("Nincs ilyen jogi verzió.");
    return this.overviewNow();
  }
}
