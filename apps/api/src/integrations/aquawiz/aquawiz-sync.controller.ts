import { Controller, Get } from "@nestjs/common";
import { PERMISSIONS, type AquaWizSyncStatusView } from "@acropora/types";

import { RequireAnyPermission } from "../../auth/decorators/require-permissions.decorator.js";
import {
  aquawizSyncIntervalMinutes,
  aquawizSyncSwitch,
  describeAquaWizSyncState,
} from "./aquawiz-sync.config.js";
import { AquaWizSyncService } from "./aquawiz-sync.service.js";

/**
 * The state a monitor reads: the switch (the same sentence as the start-up log), the last real run, the last success and the count of
 * readings refused by the plausibility window. It holds closed codes and times only: no account data, no password, no value. So reading
 * it needs the settings right OR the aquarium view right (a monitor account has the second, as it reads the measurement log anyway),
 * while the account itself (`/integrations/aquawiz/connection`) stays `settings.manage` only.
 */
@Controller("integrations/aquawiz/sync")
export class AquaWizSyncController {
  constructor(private readonly sync: AquaWizSyncService) {}

  @Get()
  @RequireAnyPermission(PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.AQUARIUMS_VIEW)
  status(): AquaWizSyncStatusView {
    const switchState = aquawizSyncSwitch(process.env.AQUAWIZ_SYNC_ENABLED);
    const intervalMinutes = aquawizSyncIntervalMinutes();
    return {
      enabled: switchState.on,
      intervalMinutes,
      description: describeAquaWizSyncState(switchState, intervalMinutes),
      ...this.sync.status(),
    };
  }
}
