import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { GameStudioKeyDto } from "./game-studio.dto.js";
import { GameStudioEnabledGuard } from "./game-studio.guards.js";
import { GameStudioService } from "./game-studio.service.js";

/** The studio's keys, made by an admin: `users.manage` on each route, like the agents' keys. */
@Controller("game/studio-keys")
export class GameStudioKeyController {
  constructor(private readonly studio: GameStudioService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.USERS_MANAGE)
  @Header("Cache-Control", "private, no-store")
  list() {
    return this.studio.listKeys();
  }

  @Post()
  @UseGuards(GameStudioEnabledGuard)
  @RequirePermissions(PERMISSIONS.USERS_MANAGE)
  @Header("Cache-Control", "private, no-store")
  create(
    @Body() input: GameStudioKeyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.studio.createKey(input, user.id);
  }

  @Post(":id/revoke")
  @RequirePermissions(PERMISSIONS.USERS_MANAGE)
  @Header("Cache-Control", "private, no-store")
  revoke(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.studio.revokeKey(id, user.id);
  }
}
