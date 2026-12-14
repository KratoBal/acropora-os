import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { refuseMachineWriter } from "../mediatar/machine-role-write.js";
import { TeleprompterScriptDto } from "./dto/teleprompter-script.dto.js";
import { TeleprompterScriptsService } from "./teleprompter-scripts.service.js";

/**
 * THE PROMPTER'S TEXTS (task os-sugo-hangkovetes, acrobot 68682): on the server, per user, so a text typed on the computer is there on
 * the iPad and the iPhone too. The right is the prompter's own (`mediatar.view`, the same as the /sugo page); the owner is the session's
 * user, never a parameter.
 */
/** What a machine account may not write (it only reads the Mediatár, see `refuseMachineWriter`). */
const SCRIPT = "A súgószöveg írása";

@Controller("teleprompter-scripts")
export class TeleprompterScriptsController {
  constructor(private readonly service: TeleprompterScriptsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.list(user.id);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  get(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.get(user.id, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  create(
    @Body() input: TeleprompterScriptDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    refuseMachineWriter(user, SCRIPT);
    return this.service.create(user.id, input);
  }

  @Put(":id")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  update(
    @Param("id") id: string,
    @Body() input: TeleprompterScriptDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    refuseMachineWriter(user, SCRIPT);
    return this.service.update(user.id, id, input);
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW)
  remove(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    refuseMachineWriter(user, SCRIPT);
    return this.service.remove(user.id, id);
  }
}
