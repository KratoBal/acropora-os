import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import { MediaVideoUploadService } from "./media-video-upload.service.js";

/** The first round after the start, and the round after that: the folders are small in number, an hour is soon enough. */
export const VIDEO_SWEEP_START_DELAY_MS = 60_000;
export const VIDEO_SWEEP_TICK_MS = 60 * 60_000;

/**
 * THE SWEEPER OF THE VIDEO UPLOADS (plan v2/4): an UPLOADING upload silent for a day is abandoned; a PROCESSING row whose HEARTBEAT stopped is failed as
 * `restart` (not "a row from before this process started": another instance may be working on it); the folders of finished uploads go after a day; a
 * folder with no database row is an orphan and goes (a PROCESSING one is never touched). It never leaves the scheduler on an error.
 */
@Injectable()
export class MediaVideoUploadSweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MediaVideoUploadSweeper.name);
  private starter: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly uploads: MediaVideoUploadService) {}

  onModuleInit(): void {
    this.starter = setTimeout(() => {
      void this.tick();
      this.timer = setInterval(() => void this.tick(), VIDEO_SWEEP_TICK_MS);
      this.timer.unref();
    }, VIDEO_SWEEP_START_DELAY_MS);
    this.starter.unref();
  }

  onModuleDestroy(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const done = await this.uploads.sweep();
      if (Object.values(done).some((n) => n > 0))
        this.logger.log(`video upload sweep: ${JSON.stringify(done)}`);
    } catch (error) {
      this.logger.error(`the video upload sweep failed: ${String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
