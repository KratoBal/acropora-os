import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";

import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import {
  type AccountChange,
  accountChangeNotice,
  accountChangeText,
  type AccountPerson,
  type AuditRow,
  boundUserId,
  concernedEmail,
  isAlarm,
} from "./account-change-notice.js";
import { AccountChangeRepository } from "./account-change.repository.js";
import { AdminNoticeService } from "./admin-notice.service.js";
import { isNight } from "./night.js";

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
 * AN OWNER OR ADMIN whose role, address or account was changed is told too, at the address before the change, on a list of its own: neither
 * the admins' notice nor this one stands in for the other.
 *
 * TOLD ONCE: a change counts as told when the notification log holds a row of it with somebody reached, as at the sourcing reminder. A run
 * that reaches nobody tries again a quarter of an hour later, until the window ends. At least once, not exactly once.
 *
 * AT NIGHT only a real alarm goes out (`night.ts`, `isAlarm`), the rest in one notice at eight.
 *
 * WHAT IS OLDER THAN THE WATCH ITSELF is history: never an alarm at night, and only people's accounts are told of it, not the connections' keys,
 * the machine tokens and the left-out accounts: setting up the watch comes with those.
 */
@Injectable()
export class AccountChangeScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccountChangeScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private waitUntil = 0;
  private concernedWaitUntil = 0;
  private started: Date | null = null;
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
    try {
      // before anything is read: a change made after this is no history
      this.started ??= await this.log.accessWatchStartedAt(this.now());
      const rows = await this.repository.changesSince(
        new Date(this.now().getTime() - ACCOUNT_CHANGE_WINDOW_MS),
      );
      if (rows.length === 0) return { outcome: "IDLE", due: 0, reached: 0 };
      const people = await this.repository.people(
        rows
          .flatMap((row) => [row.entityId, row.userId, boundUserId(row)])
          .filter((id) => id !== null),
      );
      await this.tellConcerned(rows, people);
      return await this.tellAdmins(rows, people);
    } catch (error) {
      // tried again, but not every minute: the notice may have gone out and only its log row failed
      this.waitUntil = this.now().getTime() + ACCOUNT_CHANGE_RETRY_MS;
      this.failed(error);
      return { outcome: "FAILED", due: 0, reached: 0 };
    }
  }

  private async tellAdmins(
    rows: readonly AuditRow[],
    people: ReadonlyMap<string, AccountPerson>,
  ): Promise<AccountChangeRun> {
    if (this.now().getTime() < this.waitUntil)
      return { outcome: "WAITING", due: 0, reached: 0 };
    const told = await this.log.accessNoticesTold(
      "AuditLog",
      rows.map((row) => row.id),
    );
    const waiting = rows
      .filter((row) => !told.has(row.id))
      .flatMap((row) => this.change(row, people));
    if (waiting.length === 0) return { outcome: "IDLE", due: 0, reached: 0 };
    const due = isNight(this.now())
      ? waiting.filter(({ alarm }) => alarm)
      : waiting;
    if (due.length === 0)
      return { outcome: "WAITING", due: waiting.length, reached: 0 };

    const { reached } = await this.admins.tell(accountChangeNotice(due));
    if (reached === 0)
      this.waitUntil = this.now().getTime() + ACCOUNT_CHANGE_RETRY_MS;
    this.logger[reached > 0 ? "log" : "warn"](
      `Account changes: ${due.length} to tell, ${reached} reached`,
    );
    return { outcome: "RAN", due: due.length, reached };
  }

  /** What breaks here does not take the admins' notice with it. */
  private async tellConcerned(
    rows: readonly AuditRow[],
    people: ReadonlyMap<string, AccountPerson>,
  ): Promise<void> {
    if (this.now().getTime() < this.concernedWaitUntil) return;
    let failed = false;
    try {
      const concerned = rows.filter((row) => concernedEmail(row));
      const told = await this.log.accessNoticesTold(
        "AuditLogConcerned",
        concerned.map((row) => row.id),
      );
      for (const row of concerned) {
        const email = concernedEmail(row);
        const change = this.change(row, people);
        if (told.has(row.id) || !email || !row.entityId || !change.length)
          continue;
        const delivered = await this.admins.tellConcerned(
          {
            ...accountChangeNotice(change),
            subjects: [{ type: "AuditLogConcerned", id: row.id }],
          },
          { userId: row.entityId, email },
        );
        if (!delivered) failed = true;
      }
    } catch (error) {
      failed = true;
      this.failed(error);
    }
    if (failed)
      this.concernedWaitUntil = this.now().getTime() + ACCOUNT_CHANGE_RETRY_MS;
  }

  private change(
    row: AuditRow,
    people: ReadonlyMap<string, AccountPerson>,
  ): AccountChange[] {
    const person = people.get(row.entityId ?? "");
    const history = !this.started || row.createdAt < this.started;
    if (
      history &&
      (!row.action.startsWith("user.") ||
        (person && this.admins.isLeftOut(person.email)))
    )
      return [];
    const text = accountChangeText(row, person?.name ?? "törölt fiók");
    if (!text) return [];
    return [
      {
        id: row.id,
        text,
        actor: people.get(row.userId ?? "")?.name ?? null,
        at: row.createdAt,
        alarm: !history && isAlarm(row, people),
      },
    ];
  }

  /** Only the kind and the code: a database error can quote a value. */
  private failed(error: unknown): void {
    const code =
      error instanceof Error && "code" in error ? ` ${String(error.code)}` : "";
    this.logger.error(
      `Account change notice failed: ${error instanceof Error ? error.name : "UNKNOWN"}${code}`,
    );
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
