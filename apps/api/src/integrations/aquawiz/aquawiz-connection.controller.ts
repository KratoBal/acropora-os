import { Body, Controller, Delete, Get, Patch } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { AquaWizConnectionService } from "./aquawiz-connection.service.js";

@Controller("integrations/aquawiz/connection")
@RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
export class AquaWizConnectionController {
  constructor(private readonly service: AquaWizConnectionService) {}

  @Get()
  get() {
    return this.service.get();
  }

  /** The aquariums the import may be pointed at (internal ones only; see the repository). Needs the settings right, not the aquarium view right. */
  @Get("aquariums")
  targetAquariums() {
    return this.service.targetAquariums();
  }

  @Patch()
  update(@Body() input: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.service.update(input, user.id);
  }

  @Delete("password")
  clearPassword(@CurrentUser() user: AuthenticatedUser) {
    return this.service.clearPassword(user.id);
  }
}
