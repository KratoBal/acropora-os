import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import {
  aquawizSyncIntervalMinutes,
  aquawizSyncSwitch,
  describeAquaWizSyncState,
} from "./aquawiz-sync.config.js";
import { AquaWizSyncService } from "./aquawiz-sync.service.js";

const STARTUP_DELAY_MS = 120_000;

/**
 * Runs the AquaWiz import on a timer when it is on, and says so in ONE log line at start either way. OFF BY DEFAULT: nothing contacts the
 * manufacturer unless AQUAWIZ_SYNC_ENABLED is true. The run itself never throws (it returns its outcome), so a failed hour cannot stop
 * the timer.
 */
@Injectable()
export class AquaWizSyncScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AquaWizSyncScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly sync: AquaWizSyncService) {}

  onModuleInit(): void {
    const switchState = aquawizSyncSwitch(process.env.AQUAWIZ_SYNC_ENABLED);
    const intervalMinutes = aquawizSyncIntervalMinutes();
    this.logger.log(describeAquaWizSyncState(switchState, intervalMinutes));
    if (!switchState.on) return;
    this.schedule(STARTUP_DELAY_MS, intervalMinutes * 60_000);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number, intervalMs: number): void {
    this.timer = setTimeout(() => {
      void this.sync.runOnce().finally(() => {
        if (!this.stopped) this.schedule(intervalMs, intervalMs);
      });
    }, delayMs);
    this.timer.unref();
  }
}
