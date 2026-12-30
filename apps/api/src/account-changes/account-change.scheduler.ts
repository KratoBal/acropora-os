import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";

import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import {
  accountChangePush,
  accountChangeText,
} from "./account-change-notice.js";
import { AccountChangeRepository } from "./account-change.repository.js";
import { AdminNoticeService } from "./admin-notice.service.js";

/** Every minute, the first one a minute after start. */
export const ACCOUNT_CHANGE_INTERVAL_MS = 60_000;
/** After a run that reached nobody: every failed try is a row in the log. */
export const ACCOUNT_CHANGE_RETRY_MS = 15 * 60_000;
/** How far back a change is still told: past a night's outage, not past a holiday. */
export const ACCOUNT_CHANGE_WINDOW_MS = 24 * 60 * 60_000;

export interface AccountChangeRun {
  outcome: "IDLE" | "RAN" | "FAILED" | "WAITING";
  /** changes to tell, not yet told */
  due: number;
  /** devices and mail boxes reached */
  reached: number;
}

/**
 * THE OWNERS AND THE ADMINS ARE TOLD when an account, a right, a machine token or a connection's key changes (task
 * t-20261231-os-fiok-jelzes): who, what, when (`admin-notice.service.ts` says how).
 *
 * IT READS THE AUDIT LOG, it is not called by the change: every way of changing an account writes there in its own transaction, the commands
 * of the server too, so a new one cannot forget to tell. The price is up to a minute.
 *
 * TOLD ONCE: a change counts as told when the notification log holds a row of it with somebody reached, as at the sourcing reminder. A run
 * that reaches nobody tries again a quarter of an hour later, until the window ends. At least once, not exactly once.
 */
@Injectable()
export class AccountChangeScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccountChangeScheduler.name);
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
  async runOnce(): Promise<AccountChangeRun> {
    if (this.now().getTime() < this.waitUntil)
      return { outcome: "WAITING", due: 0, reached: 0 };
    try {
      const rows = await this.repository.changesSince(
        new Date(this.now().getTime() - ACCOUNT_CHANGE_WINDOW_MS),
      );
      if (rows.length === 0) return { outcome: "IDLE", due: 0, reached: 0 };
      const names = await this.repository.names(
        rows
          .flatMap((row) => [row.entityId, row.userId])
          .filter((id) => id !== null),
      );
      const told = await this.log.accessNoticesTold(
        "AuditLog",
        rows.map((row) => row.id),
      );
      const due = rows
        .filter((row) => !told.has(row.id))
        .flatMap((row) => {
          const text = accountChangeText(
            row,
            names.get(row.entityId ?? "") ?? "törölt fiók",
          );
          const actor = row.userId ? (names.get(row.userId) ?? null) : null;
          return text ? [{ id: row.id, text, actor, at: row.createdAt }] : [];
        });
      if (due.length === 0) return { outcome: "IDLE", due: 0, reached: 0 };

      const { reached } = await this.admins.tell({
        subjects: due.map(({ id }) => ({ type: "AuditLog", id })),
        ...accountChangePush(due),
      });
      if (reached === 0)
        this.waitUntil = this.now().getTime() + ACCOUNT_CHANGE_RETRY_MS;
      this.logger[reached > 0 ? "log" : "warn"](
        `Account changes: ${due.length} to tell, ${reached} reached`,
      );
      return { outcome: "RAN", due: due.length, reached };
    } catch (error) {
      // tried again, but not every minute: the notice may have gone out and only its log row failed
      this.waitUntil = this.now().getTime() + ACCOUNT_CHANGE_RETRY_MS;
      // only the kind and the code: a database error can quote a value
      const code =
        error instanceof Error && "code" in error
          ? ` ${String(error.code)}`
          : "";
      this.logger.error(
        `Account change notice failed: ${error instanceof Error ? error.name : "UNKNOWN"}${code}`,
      );
      return { outcome: "FAILED", due: 0, reached: 0 };
    }
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => {
        if (!this.stopped) this.schedule();
      });
    }, ACCOUNT_CHANGE_INTERVAL_MS);
    this.timer.unref();
  }
}
