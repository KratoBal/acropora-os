import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { WebshopAccountDeletionService } from "./webshop-account-deletion.service.js";

/**
 * WEBSHOP-FIÓK TÖRLÉSE A VEVŐ KÉRÉSÉRE (kártya 73bc282f): kereső, egy fiók (mi vész el), törlés. Nem vonható vissza, és a kereső vevői
 * e-mail-címeket ad: mind a három a beállítások kezelőié (`SETTINGS_MANAGE`).
 */
@Controller("webshop-accounts")
export class WebshopAccountDeletionController {
  constructor(private readonly accounts: WebshopAccountDeletionService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  search(@Query("q") q: string) {
    return this.accounts.search(q);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  get(@Param("id") id: string) {
    return this.accounts.get(id);
  }

  @Post(":id/delete")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  delete(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.accounts.delete(id, body, user.id);
  }
}
