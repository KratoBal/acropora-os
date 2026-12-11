import { Controller, Get } from "@nestjs/common";
import { PERMISSIONS, type AquaWizSyncStatusView } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import {
  aquawizSyncIntervalMinutes,
  aquawizSyncSwitch,
  describeAquaWizSyncState,
} from "./aquawiz-sync.config.js";
import { AquaWizSyncService } from "./aquawiz-sync.service.js";

/** The state a monitor reads: the switch (the same sentence as the start-up log) and the last real run. Closed codes only. */
@Controller("integrations/aquawiz/sync")
@RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
export class AquaWizSyncController {
  constructor(private readonly sync: AquaWizSyncService) {}

  @Get()
  status(): AquaWizSyncStatusView {
    const switchState = aquawizSyncSwitch(process.env.AQUAWIZ_SYNC_ENABLED);
    const intervalMinutes = aquawizSyncIntervalMinutes();
    return {
      enabled: switchState.on,
      intervalMinutes,
      description: describeAquaWizSyncState(switchState, intervalMinutes),
      lastRun: this.sync.status(),
    };
  }
}
