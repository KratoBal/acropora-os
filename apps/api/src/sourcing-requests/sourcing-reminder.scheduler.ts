import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { budapestDayKey } from "@acropora/types";

import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import {
  dueSourcingReminders,
  sourcingReminderKey,
  sourcingReminderPushes,
} from "./sourcing-reminder.rules.js";
import { SourcingRequestsRepository } from "./sourcing-requests.repository.js";

/** Once an hour, the first one five minutes after start. */
export const SOURCING_REMINDER_INTERVAL_MS = 60 * 60_000;
export const SOURCING_REMINDER_STARTUP_DELAY_MS = 5 * 60_000;
/** The sending window, Budapest hours: from 09:00 up to 20:00 (as the run-out reminder's, acrobot 45563). */
export const SOURCING_REMINDER_WINDOW = { from: 9, until: 20 } as const;

export type SourcingReminderRun = {
  outcome: "OUTSIDE_WINDOW" | "IDLE" | "RAN" | "FAILED";
  /** signals due and not yet told */
  due: number;
  /** pushes sent this run, and how many of them reached a device */
  pushes: number;
  delivered: number;
  /** signals left for the next run by the per-owner cap */
  deferred: number;
};

/** Whether the moment is inside the sending window, in Budapest hours. */
export function inSourcingReminderWindow(moment: Date): boolean {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Budapest",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(moment),
  );
  return (
    hour >= SOURCING_REMINDER_WINDOW.from &&
    hour < SOURCING_REMINDER_WINDOW.until
  );
}

/**
 * THE SOURCING REQUESTS' REMINDERS (beszerzes-s4, card 7fdeb4bb, plan "Signals"): once an hour, between 09:00 and 20:00
 * Budapest time, a push to the request's owner when an item's expected day has passed before it arrived, or when a price
 * was given and nothing moved for three days (`sourcing-reminder.rules.ts`). It READS the requests and WRITES only the
 * notification log: no status, no request row changes.
 *
 * ONCE PER SIGNAL AND CYCLE: a signal counts as told when the log holds a row of it with at least one device reached. A
 * run that reaches nobody (no device, every device refused) writes no such row and tries again in the next run, so a
 * reminder is not lost to a phone that was off, and not repeated once it arrived. At least once, not exactly once: two
 * processes running the same hour could both send.
 *
 * ALWAYS ON, no switch: it pushes only to colleagues who own a request, and the staging server's push redirect
 * (`PUSH_REDIRECT_TO_USER_IDS`) already keeps a test run off real phones.
 */
@Injectable()
export class SourcingReminderScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(SourcingReminderScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  now: () => Date = () => new Date();

  constructor(
    private readonly repository: SourcingRequestsRepository,
    private readonly notifications: NotificationsService,
    private readonly log: NotificationLogRepository,
  ) {}

  onModuleInit(): void {
    this.schedule(SOURCING_REMINDER_STARTUP_DELAY_MS);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One run. Counts only in the log: no name, no item, no customer. */
  async runOnce(): Promise<SourcingReminderRun> {
    const empty = { due: 0, pushes: 0, delivered: 0, deferred: 0 };
    const now = this.now();
    if (!inSourcingReminderWindow(now))
      return { outcome: "OUTSIDE_WINDOW", ...empty };
    try {
      const candidates = await this.repository.reminderCandidates({
        today: budapestDayKey(now),
        now,
      });
      const told = await this.log.sourcingRemindersTold([
        ...new Set(candidates.map((candidate) => candidate.itemId)),
      ]);
      const due = dueSourcingReminders(
        candidates,
        budapestDayKey(now),
        now,
      ).filter((reminder) => !told.has(sourcingReminderKey(reminder)));
      if (due.length === 0) return { outcome: "IDLE", ...empty };

      const { pushes, deferred } = sourcingReminderPushes(due);
      let delivered = 0;
      for (const push of pushes) {
        const summary = await this.notifications.deliverSourcingReminder({
          ownerId: push.ownerId,
          requestId: push.requestId,
          title: push.title,
          body: push.body,
          reminders: push.reminders.map(({ itemId, kind, cycle }) => ({
            itemId,
            kind,
            cycle,
          })),
        });
        if (summary.sent > 0) delivered++;
      }
      this.logger.log(
        `Beszerzési emlékeztető: ${due.length} jelzés esedékes, ${pushes.length} push, ${delivered} ért el eszközt, ${deferred} a következő körre marad.`,
      );
      return {
        outcome: "RAN",
        due: due.length,
        pushes: pushes.length,
        delivered,
        deferred,
      };
    } catch (error) {
      // the next run tries again. Only the kind and the code: a database error can quote a value
      const code =
        error instanceof Error && "code" in error
          ? ` ${String(error.code)}`
          : "";
      this.logger.error(
        `Beszerzési emlékeztető elbukott: ${error instanceof Error ? error.name : "UNKNOWN"}${code}`,
      );
      return { outcome: "FAILED", ...empty };
    }
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => {
        if (!this.stopped) this.schedule(SOURCING_REMINDER_INTERVAL_MS);
      });
    }, delayMs);
    this.timer.unref();
  }
}
