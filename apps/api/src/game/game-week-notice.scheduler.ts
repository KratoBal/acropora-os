import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { prisma } from "@acropora/database";

import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { GameAdminService } from "./game-admin.service.js";
import {
  gameWeekNotices,
  upcomingWeekNotices,
  type GameWeekNoticeKind,
} from "./game-week-notice.js";

/** Every 15 minutes, the first one 90 seconds after start. A draw notice is due at the close, so a quarter of an hour is the lateness it can have. */
export const GAME_WEEK_NOTICE_INTERVAL_MS = 15 * 60_000;
export const GAME_WEEK_NOTICE_STARTUP_DELAY_MS = 90_000;

/** JATEK_WEEK_NOTICE_AUTO=on: the scheduled notice runs. ANYTHING ELSE, or nothing: it does not (acrobot 66573: off by default; acrobot turns it on live). */
export const gameWeekNoticeAuto = (environment: NodeJS.ProcessEnv) =>
  environment.JATEK_WEEK_NOTICE_AUTO?.trim().toLowerCase() === "on";

export type GameWeekNoticeRun = {
  outcome: "OFF" | "IDLE" | "RAN" | "FAILED";
  /** notices that were due and not yet delivered */
  due: number;
  /** pushes that reached at least one device */
  delivered: number;
};

/**
 * THE STATUS READ (task t-20261205-jatek-jelzes-allapot, acrobot 66635): what an operator asks after turning the switch on. Counts, week keys,
 * cases and times: no name, address, text or id of a person. `lastRun` and `nextRunAt` live in the process memory (a restart forgets them,
 * `startedAt` says since when this process has run).
 */
export interface GameWeekNoticeStatus {
  /** `JATEK_WEEK_NOTICE_AUTO` is exactly "on" */
  switchOn: boolean;
  /** the timer was started in this process (the switch was on at start) */
  scheduled: boolean;
  startedAt: string;
  intervalMinutes: number;
  /** active users holding the `GAME_WEEK_NOTICE` role */
  roleHolders: number;
  lastRun: {
    at: string;
    outcome: GameWeekNoticeRun["outcome"];
    due: number;
    delivered: number;
  } | null;
  nextRunAt: string | null;
  /** the cases due now, and whether each was already delivered */
  due: { week: string; kind: GameWeekNoticeKind; told: boolean }[];
  /** the cases that will become due, with the time (oldest first) */
  upcoming: { week: string; kind: string; dueAt: string }[];
  /** doubtful answers waiting for a person, per open or recently closed undrawn TEXT week */
  doubtful: { week: string; open: boolean; undecided: number }[];
}

/**
 * THE GIVEAWAY'S WEEKLY NOTICE (card 31445d0f, task t-20261205-jatek-heti-jelzes, acrobot 66573): one short push to the holders of the
 * `GAME_WEEK_NOTICE` role when a week needs a person (a missing prize, a draw due). It READS the giveaway and WRITES only the
 * notification log: it draws nothing and changes nothing in the game tables.
 *
 * ONCE PER CASE AND QUESTION: a case counts as told when the log holds a row of it with at least one device reached. A run that reaches
 * nobody (no role holder, no device, every device refused) writes no such row and tries again at the next run, so a notice is not lost to a
 * phone that was offline, and is not repeated once it arrived.
 */
@Injectable()
export class GameWeekNoticeScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GameWeekNoticeScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  environment: NodeJS.ProcessEnv = process.env;
  /** the test replaces it */
  database: Pick<typeof prisma, "userNotificationRole"> = prisma;
  now: () => Date = () => new Date();
  private warnedNoRecipients = false;
  private readonly startedAt = new Date();
  private scheduled = false;
  private lastRun: {
    at: Date;
    outcome: GameWeekNoticeRun["outcome"];
    due: number;
    delivered: number;
  } | null = null;
  private nextRunAt: Date | null = null;

  constructor(
    private readonly admin: GameAdminService,
    private readonly notifications: NotificationsService,
    private readonly log: NotificationLogRepository,
  ) {}

  onModuleInit(): void {
    if (!gameWeekNoticeAuto(this.environment)) {
      this.logger.log(
        "Game weekly notice is off (JATEK_WEEK_NOTICE_AUTO is not on)",
      );
      return;
    }
    this.logger.log(
      `Game weekly notice scheduled every ${GAME_WEEK_NOTICE_INTERVAL_MS / 60_000} min`,
    );
    this.scheduled = true;
    this.schedule(GAME_WEEK_NOTICE_STARTUP_DELAY_MS);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One run, remembered for the status read. */
  async runOnce(): Promise<GameWeekNoticeRun> {
    const run = await this.run();
    this.lastRun = { at: this.now(), ...run };
    return run;
  }

  /** One run. Counts only in the log: no week, no prize name, no address. */
  private async run(): Promise<GameWeekNoticeRun> {
    if (!gameWeekNoticeAuto(this.environment))
      return { outcome: "OFF", due: 0, delivered: 0 };
    try {
      const now = this.now();
      const notices = gameWeekNotices(
        await this.admin.weekNoticeFacts(now),
        now,
      );
      if (notices.length === 0)
        return { outcome: "IDLE", due: 0, delivered: 0 };

      let userIds: string[] | null = null;
      let due = 0;
      let delivered = 0;
      for (const notice of notices) {
        if (
          await this.log.gameWeekNoticeDelivered(notice.questionId, notice.kind)
        )
          continue;
        due++;
        userIds ??= (
          await this.database.userNotificationRole.findMany({
            where: { role: "GAME_WEEK_NOTICE", user: { isActive: true } },
            select: { userId: true },
            orderBy: { userId: "asc" },
          })
        ).map((row) => row.userId);
        if (userIds.length === 0) {
          if (!this.warnedNoRecipients) {
            this.warnedNoRecipients = true;
            this.logger.warn("GAME_WEEK_NOTICE_NO_RECIPIENTS");
          }
          continue;
        }
        const summary = await this.notifications.deliverGameWeekNotice({
          questionId: notice.questionId,
          kind: notice.kind,
          userIds,
          title: notice.title,
          body: notice.body,
        });
        if (summary.sent > 0) delivered++;
      }
      if (due > 0)
        this.logger.log(
          `Game weekly notice: ${due} due, ${delivered} delivered`,
        );
      return { outcome: "RAN", due, delivered };
    } catch (error) {
      // the next run tries again. Only the kind and the code: a database error can quote a value
      const code =
        error instanceof Error && "code" in error
          ? ` ${String(error.code)}`
          : "";
      this.logger.error(
        `Game weekly notice failed: ${error instanceof Error ? error.name : "UNKNOWN"}${code}`,
      );
      return { outcome: "FAILED", due: 0, delivered: 0 };
    }
  }

  /** What an operator asks after switching it on; READ ONLY (see `GameWeekNoticeStatus`). */
  async status(): Promise<GameWeekNoticeStatus> {
    const now = this.now();
    const facts = await this.admin.weekNoticeFacts(now);
    const due = [];
    for (const notice of gameWeekNotices(facts, now))
      due.push({
        week: notice.week,
        kind: notice.kind,
        told: await this.log.gameWeekNoticeDelivered(
          notice.questionId,
          notice.kind,
        ),
      });
    const roleHolders = await this.database.userNotificationRole.count({
      where: { role: "GAME_WEEK_NOTICE", user: { isActive: true } },
    });
    return {
      switchOn: gameWeekNoticeAuto(this.environment),
      scheduled: this.scheduled,
      startedAt: this.startedAt.toISOString(),
      intervalMinutes: GAME_WEEK_NOTICE_INTERVAL_MS / 60_000,
      roleHolders,
      lastRun: this.lastRun
        ? {
            at: this.lastRun.at.toISOString(),
            outcome: this.lastRun.outcome,
            due: this.lastRun.due,
            delivered: this.lastRun.delivered,
          }
        : null,
      nextRunAt: this.nextRunAt ? this.nextRunAt.toISOString() : null,
      due,
      upcoming: upcomingWeekNotices(facts, now).map((u) => ({
        week: u.week,
        kind: u.kind,
        dueAt: u.dueAt.toISOString(),
      })),
      doubtful: await this.admin.doubtfulByWeek(now),
    };
  }

  private schedule(delayMs: number): void {
    this.nextRunAt = new Date(this.now().getTime() + delayMs);
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => {
        if (!this.stopped) this.schedule(GAME_WEEK_NOTICE_INTERVAL_MS);
      });
    }, delayMs);
    this.timer.unref();
  }
}
