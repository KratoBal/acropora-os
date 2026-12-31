import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";

import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import { AccountChangeRepository } from "./account-change.repository.js";
import { AdminNoticeService } from "./admin-notice.service.js";
import { isNight } from "./night.js";
import { signInLockNotice } from "./sign-in-lock-notice.js";

export const SIGN_IN_LOCK_INTERVAL_MS = 60_000;
/** After a notice: the next one waits this long and carries everything since. Somebody who keeps trying must not make the phone ring all day. */
export const SIGN_IN_LOCK_QUIET_MS = 60 * 60_000;
/** After a run that reached nobody. */
export const SIGN_IN_LOCK_RETRY_MS = 15 * 60_000;
/** How far back a lock is told: an old one is no longer news. Longer than the quiet time, so nothing falls between two notices. */
export const SIGN_IN_LOCK_WINDOW_MS = 2 * 60 * 60_000;
/** In the morning: the whole night, and what was still untold when it began. */
export const SIGN_IN_LOCK_NIGHT_WINDOW_MS = 12 * 60 * 60_000;

export interface SignInLockRun {
  outcome: "IDLE" | "WAITING" | "RAN" | "FAILED";
  reached: number;
}

/**
 * THE OWNERS AND THE ADMINS ARE TOLD when the sign-in brake locks (task t-20261231-zarolas-ertesites). `sign-in-lock-notice.ts` says which
 * locks are worth it. Read from the audit log and told once, as the account changes are. Not at night (`night.ts`): the brake has stopped whoever
 * it was, and the morning's notice tells of the whole night.
 */
@Injectable()
export class SignInLockScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SignInLockScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private waitUntil = 0;
  now: () => Date = () => new Date();

  constructor(
    private readonly repository: AccountChangeRepository,
    private readonly admins: AdminNoticeService,
    private readonly log: NotificationLogRepository,
  ) {}

  onModuleInit(): void {
    this.schedule();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One run. Counts only in the log: no name. */
  async runOnce(): Promise<SignInLockRun> {
    const now = this.now().getTime();
    if (now < this.waitUntil || isNight(this.now()))
      return { outcome: "WAITING", reached: 0 };
    try {
      const since = new Date(now - SIGN_IN_LOCK_WINDOW_MS);
      const locks = await this.repository.locksSince(
        isNight(since) ? new Date(now - SIGN_IN_LOCK_NIGHT_WINDOW_MS) : since,
      );
      const told = await this.log.accessNoticesTold(
        "AuditLog",
        locks.map(({ id }) => id),
      );
      const fresh = locks.filter(({ id }) => !told.has(id));
      const notice = signInLockNotice(fresh);
      if (!notice) return { outcome: "IDLE", reached: 0 };

      const { reached } = await this.admins.tell(notice);
      this.waitUntil =
        now + (reached > 0 ? SIGN_IN_LOCK_QUIET_MS : SIGN_IN_LOCK_RETRY_MS);
      this.logger[reached > 0 ? "log" : "warn"](
        `Sign-in locks: ${fresh.length} to tell, ${reached} reached`,
      );
      return { outcome: "RAN", reached };
    } catch (error) {
      this.waitUntil = now + SIGN_IN_LOCK_RETRY_MS;
      // the kind only: a database error can quote a value
      this.logger.error(
        `Sign-in lock notice failed: ${error instanceof Error ? error.name : "UNKNOWN"}`,
      );
      return { outcome: "FAILED", reached: 0 };
    }
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => {
        if (!this.stopped) this.schedule();
      });
    }, SIGN_IN_LOCK_INTERVAL_MS);
    this.timer.unref();
  }
}
