import { Body, Controller, Get, Param, Post, Put } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { WebshopGiftCardsService } from "./webshop-gift-cards.service.js";

/**
 * A WEBSHOP AJÁNDÉKKÁRTYÁI (kártya 495c0007): lista, egy kártya a naplójával, kiadás, kikapcsolás. A kártya pénzt ér,
 * ezért mind a négy a beállítások kezelőinek jár (`SETTINGS_MANAGE`), a lista is.
 */
@Controller("webshop-gift-cards")
export class WebshopGiftCardsController {
  constructor(private readonly giftCards: WebshopGiftCardsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  list() {
    return this.giftCards.list();
  }

  /* A dizájnok (fc2b3d19, S3), az `:id` ELŐTT, hogy a `designs` ne kártya-azonosítóként menjen. */
  @Get("designs")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  designs() {
    return this.giftCards.designs();
  }

  @Put("designs")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  saveDesigns(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.giftCards.saveDesigns(body, user.id);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  get(@Param("id") id: string) {
    return this.giftCards.get(id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  issue(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.giftCards.issue(body, user.id);
  }

  @Post(":id/disable")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  disable(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.giftCards.disable(id, user.id);
  }
}
