import { Injectable, Logger } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { budapestDay } from "./tags/media-tag.service.js";

export const MEDIA_PREVIEW_VOLUME_AUDIT_ACTION = "MEDIATAR_PREVIEW_VOLUME";

/**
 * HOW MANY PREVIEW-SIZE PICTURES A PERSON MAY OPEN BEFORE THE AUDIT LOG SAYS SO (barracuda's P3 on the live head 65bd4a5b, card 312cc583): the preview
 * (about 1440 px) goes through the OS's thumbnail route without a log line, because the open picture and the grid are built on it, and a person with
 * `mediatar.view` could therefore take every preview of the library without a trace. The web asks for a preview only when ONE picture is opened (the
 * detail view), so a person at work opens tens a day; the first level is far above that, the second is a sweep.
 */
export const MEDIA_PREVIEW_VOLUME_THRESHOLDS = [300, 1500] as const;

/** One audit row for a person's preview count crossing a level on a Budapest day. Append-only, like the other audit rows of the Mediatar. */
@Injectable()
export class MediaPreviewVolumeRepository {
  async record(userId: string, day: string, threshold: number): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId,
        action: MEDIA_PREVIEW_VOLUME_AUDIT_ACTION,
        entityType: "User",
        entityId: userId,
        metadata: { day, threshold },
      },
    });
  }
}

/**
 * THE SIGNAL, NOT THE LEDGER: a count per person per Budapest day, kept in the process (so a restart starts it over, and a person can then cross a level
 * a second time), and one audit row each time a level is reached. Nothing is refused and nothing is slowed: a sweep is made VISIBLE, not stopped (a
 * limit is a separate decision: barracuda did not propose one, the grid and the detail view are real use). It never throws: a failed audit write is
 * logged and the picture is served all the same.
 */
@Injectable()
export class MediaPreviewVolume {
  private readonly logger = new Logger("MediaPreviewVolume");
  private day = "";
  private readonly counts = new Map<string, number>();

  constructor(private readonly repository: MediaPreviewVolumeRepository) {}

  /** One preview served to this person; returns the count of the day for them (for the test). */
  note(userId: string, now: Date = new Date()): number {
    const today = budapestDay(now);
    if (today !== this.day) {
      this.day = today;
      this.counts.clear();
    }
    const count = (this.counts.get(userId) ?? 0) + 1;
    this.counts.set(userId, count);
    const level = MEDIA_PREVIEW_VOLUME_THRESHOLDS.find((t) => t === count);
    if (level !== undefined) {
      this.logger.warn(
        `a person opened ${count} previews today (level ${level}): an audit row is written`,
      );
      this.repository.record(userId, today, level).catch(() => {
        this.logger.error(
          `the audit row for the preview volume of a person could not be written (level ${level})`,
        );
      });
    }
    return count;
  }
}
