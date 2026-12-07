import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import {
  MediaTaggingBatchService,
  batchLine,
} from "./media-tagging-batch.service.js";
import {
  mediaTaggingAlbum,
  mediaTaggingSchedule,
} from "./media-tagging.config.js";

/** The first round after the start (the modules and the database connection first). */
export const MEDIA_TAGGING_START_DELAY_MS = 5 * 60_000;
/** Between two rounds: new pictures arrive in batches from a phone or a camera, an hour is soon enough. */
export const MEDIA_TAGGING_TICK_MS = 60 * 60_000;

/**
 * THE SCHEDULE OF THE MEDIATAR TAGGING (mediatar-ai-cimkezes, plan point 5), after the repo's own pattern
 * (`webshop-transfer-pairing.scheduler.ts`): a start delay, an unref'd interval, a guard against overlapping rounds, and a round's
 * failure never leaves the scheduler. OFF unless `MEDIA_TAGGING_ENABLED` is exactly `true` (`media-tagging.config.ts`), read once at
 * the start; a malformed daily budget keeps it off and says why. Switched on but with no tagging album (`MEDIA_TAGGING_ALBUM_ID`), it
 * starts no round and says so once: a round could send nothing anyway (the round stops as NO_ALBUM, the second line of the gate).
 */
@Injectable()
export class MediaTaggingScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MediaTaggingScheduler.name);
  private starter: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly batches: MediaTaggingBatchService) {}

  onModuleInit(): void {
    const schedule = mediaTaggingSchedule();
    if (schedule.mode === "off") {
      if (schedule.reason)
        this.logger.warn(`Mediatár címkézés: KI (${schedule.reason})`);
      return;
    }
    const album = mediaTaggingAlbum();
    if (album.albumId === null) {
      this.logger.warn(`Mediatár címkézés: BE, de nem fut (${album.reason})`);
      return;
    }
    this.logger.log(
      `Mediatár címkézés: BE, napi ${schedule.dailyImages} kép, csak a címkézési albumból`,
    );
    this.starter = setTimeout(() => {
      void this.tick(schedule.dailyImages);
      this.timer = setInterval(
        () => void this.tick(schedule.dailyImages),
        MEDIA_TAGGING_TICK_MS,
      );
      this.timer.unref();
    }, MEDIA_TAGGING_START_DELAY_MS);
    this.starter.unref();
  }

  onModuleDestroy(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  /** One round; answers its log line (the test reads it), or null when a round was already running or it failed. */
  async tick(dailyImages: number): Promise<string | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const line = batchLine(await this.batches.runRound(dailyImages));
      this.logger.log(line);
      return line;
    } catch (error) {
      this.logger.error(
        `Mediatár címkézés: a kör megállt (${error instanceof Error ? error.name : "UNKNOWN"})`,
      );
      return null;
    } finally {
      this.running = false;
    }
  }
}
