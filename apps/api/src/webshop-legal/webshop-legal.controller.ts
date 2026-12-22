import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Put,
} from "@nestjs/common";
import { IsString, MaxLength } from "class-validator";
import {
  PERMISSIONS,
  webshopLegalParagraphs,
  type AuthenticatedUser,
  type WebshopLegalOverview,
} from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { WebshopLegalRepository } from "./webshop-legal.repository.js";
import {
  isLegalBlockId,
  isLegalVersion,
  legalOverview,
} from "./webshop-legal.view.js";

/**
 * AT MOST THIS MANY CHARACTERS A TEXT: a long terms-and-conditions text is some tens of thousands; the limit is there so a pasted file
 * (a whole page's markup, a book) is refused instead of being stored and mailed to every customer.
 */
export const LEGAL_TEXT_MAX = 200_000;

export class SaveWebshopLegalTextDto {
  @IsString() @MaxLength(LEGAL_TEXT_MAX) text!: string;
}

/**
 * THE ORDER CONFIRMATION'S LEGAL TEXTS (acrobot 77757, 2026-12-22): the settings page "Webshop jogi szövegek" reads and saves them here, with the
 * same right as the mail templates (`SETTINGS_MANAGE`). A version is one of those the checkout records (`WEBSHOP_LEGAL_VERSIONS`); a text is plain text,
 * paragraphs separated by a blank line; an empty text deletes the row (the block is the marked placeholder again, and a live confirmation holds).
 */
@Controller("settings/webshop-legal")
export class WebshopLegalController {
  constructor(private readonly repository: WebshopLegalRepository) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async overview(): Promise<WebshopLegalOverview> {
    return legalOverview(await this.repository.rows());
  }

  @Put(":version/:blockId")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async save(
    @Param("version") version: string,
    @Param("blockId") blockId: string,
    @Body() input: SaveWebshopLegalTextDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<WebshopLegalOverview> {
    if (!isLegalVersion(version))
      throw new NotFoundException("Nincs ilyen jogi verzió.");
    if (!isLegalBlockId(blockId))
      throw new NotFoundException("Nincs ilyen jogi dokumentum.");
    if (typeof input?.text !== "string")
      throw new BadRequestException("A szöveg kötelező.");
    /*
      A TEXT WITHOUT A PARAGRAPH (empty, blank lines) IS NO TEXT: the row goes. Otherwise a block of spaces would be "saved" and
      the version would look complete in the list while the mail still printed the placeholder.
    */
    if (webshopLegalParagraphs(input.text).length === 0)
      await this.repository.remove(version, blockId);
    else
      await this.repository.save({
        version,
        blockId,
        text: input.text.replace(/\r\n?/g, "\n"),
        updatedByUserId: user.id,
      });
    return legalOverview(await this.repository.rows());
  }
}
