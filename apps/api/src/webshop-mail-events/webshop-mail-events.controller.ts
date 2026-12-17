import { Body, Controller, Get, Param, Put } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { WebshopMailEventsService } from "./webshop-mail-events.service.js";

/**
 * A WEBSHOP VEVŐI LEVELEINEK KAPCSOLÓI (kártya cdb171a9): az események és állapotuk, egy esemény ki-be kapcsolása. A
 * beállítások kezelőinek jár (`SETTINGS_MANAGE`), az olvasás is: egy levél kikapcsolása a vevőkapcsolat döntése.
 */
@Controller("webshop-mail-events")
export class WebshopMailEventsController {
  constructor(private readonly events: WebshopMailEventsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  get() {
    return this.events.get();
  }

  @Put(":id")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  setEnabled(@Param("id") id: string, @Body() body: unknown) {
    return this.events.setEnabled(id, body);
  }
}
