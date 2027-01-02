import { Prisma, prisma, type SyncRunTrigger } from "@acropora/database";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import type {
  GlsSyncRunSummary,
  GlsSyncState,
  GlsSyncStatus,
} from "@acropora/types";

import { errorKind, goOnAfter } from "../google/mail-pull.js";
import { GlsDocumentError } from "./gls-documents.parser.js";
import {
  glsGmailCredentials,
  glsSyncIntervalMinutes,
  glsSyncSwitch,
} from "./gls-gmail.config.js";
import { GlsGmailClient, GlsGmailError } from "./gls-gmail.client.js";
import { GlsSettlementService } from "./gls-settlement.service.js";

/** The environment the pull reads its switch and key from (a test hands in its own). */
export const GLS_SYNC_ENV = Symbol("GLS_SYNC_ENV");

const ACTIVE_KEY = "GLS_GMAIL_SYNC";
const STALE_RUN_AFTER_MS = 30 * 60_000;
/** A mail whose reading stopped the process this many times is not begun again. */
export const GLS_MAX_UNFINISHED_READS = 2;

function errorCodeOf(error: unknown, fallback: string): string {
  return error instanceof GlsGmailError || error instanceof GlsDocumentError
    ? error.code
    : fallback;
}

/** The pull's state, from the same readers the scheduler's log line uses. */
export function glsSyncState(
  environment: NodeJS.ProcessEnv = process.env,
): GlsSyncState {
  const switchState = glsSyncSwitch(environment.GMAIL_GLS_SYNC_ENABLED);
  if (!switchState.on)
    return (
      {
        NOT_SET: "DISABLED_NOT_SET",
        OFF: "DISABLED_OFF",
        UNRECOGNISED: "DISABLED_UNRECOGNISED",
      } as const
    )[switchState.reason];
  return glsGmailCredentials(environment) ? "ENABLED" : "NO_KEY";
}

/**
 * THE GLS GMAIL PULL: the GLS senders' mails, each XLSX attachment (and a
 * compensation letter's PDF) through
 * the same path as a hand upload (so a file already in is a duplicate, and
 * nothing is stored twice). A mail is fetched once: afterwards it is known by
 * its id, also when one of its files was refused. Every run is recorded, so
 * the page can say when it last ran and what it found.
 *
 * A mail is written down BEFORE it is read, as an unfinished read: if reading
 * it stops the whole process, the next run knows, and after the second time it
 * leaves that mail alone and says so. A failure of the reading that the process
 * survives takes the mark off again, so a network or database error there does
 * not use these up. Such an unexpected failure does not stop the pull: the
 * mails behind it are read, and the run is recorded as failed (`goOnAfter`).
 */
@Injectable()
export class GlsGmailSyncService {
  private readonly logger = new Logger(GlsGmailSyncService.name);

  constructor(
    private readonly gmail: GlsGmailClient,
    private readonly settlements: GlsSettlementService,
    @Optional()
    @Inject(GLS_SYNC_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  async status(): Promise<GlsSyncStatus> {
    const [last, lastScheduled] = await Promise.all([
      prisma.glsSyncRun.findFirst({ orderBy: { startedAt: "desc" } }),
      prisma.glsSyncRun.findFirst({
        where: { trigger: "SCHEDULED" },
        orderBy: { startedAt: "desc" },
      }),
    ]);
    return {
      state: glsSyncState(this.environment),
      canRunNow: glsGmailCredentials(this.environment) !== null,
      intervalMinutes: glsSyncIntervalMinutes(this.environment),
      lastRun: last ? summary(last) : undefined,
      lastScheduledRun: lastScheduled ? summary(lastScheduled) : undefined,
    };
  }

  /**
   * One pull. The trigger is REQUIRED: the page's "did it run by itself"
   * line counts only SCHEDULED runs, so a caller that does not say which it
   * is must not compile.
   */
  async sync(trigger: SyncRunTrigger): Promise<GlsSyncRunSummary> {
    if (!glsGmailCredentials(this.environment))
      throw new BadRequestException(
        "Nincs Gmail-kulcs beállítva, a GLS-leveleket nem lehet lehúzni.",
      );
    const runId = await this.startRun(trigger);
    const counts = {
      messagesSeen: 0,
      documentsRead: 0,
      duplicateCount: 0,
      failedCount: 0,
    };
    let unexpected: unknown;
    try {
      const ids = await this.gmail.listMessageIds();
      counts.messagesSeen = ids.length;
      const unfinishedReads = new Map(
        (
          await prisma.glsGmailMessage.findMany({
            where: { gmailMessageId: { in: ids } },
            select: { gmailMessageId: true, unfinishedReads: true },
          })
        ).map((row) => [row.gmailMessageId, row.unfinishedReads]),
      );
      // not met yet, or begun and never finished
      for (const id of ids.filter((id) => unfinishedReads.get(id) !== 0)) {
        const before = unfinishedReads.get(id) ?? 0;
        if (before >= GLS_MAX_UNFINISHED_READS) {
          counts.failedCount++;
          await prisma.glsGmailMessage.update({
            where: { gmailMessageId: id },
            data: { unfinishedReads: 0, errorCode: "GLS_GMAIL_READ_GIVEN_UP" },
          });
          this.logger.error(
            `GLS Gmail: mail ${id} left alone, reading it did not finish ${before} times; its files have to be uploaded by hand`,
          );
          continue;
        }
        await prisma.glsGmailMessage.upsert({
          where: { gmailMessageId: id },
          create: { gmailMessageId: id, documentCount: 0, unfinishedReads: 1 },
          update: { unfinishedReads: before + 1 },
        });
        let documentCount = 0;
        let messageError: string | null = null;
        try {
          const message = await this.gmail.getMessage(id);
          for (const file of [...message.xlsx, ...message.pdf]) {
            try {
              const result = await this.settlements.ingest(
                file.buffer,
                file.fileName,
                null,
              );
              documentCount++;
              if (result.duplicate) counts.duplicateCount++;
              else counts.documentsRead++;
            } catch (error) {
              if (!(error instanceof GlsDocumentError)) throw error;
              counts.failedCount++;
              messageError = error.code;
              this.logger.warn(
                `GLS Gmail: ${file.fileName} was not read (${error.code})`,
              );
            }
          }
          if (message.xlsx.length + message.pdf.length === 0)
            messageError = "GLS_GMAIL_NO_XLSX";
          await prisma.glsGmailMessage.update({
            where: { gmailMessageId: id },
            data: {
              receivedAt: message.receivedAt,
              subject: message.subject,
              documentCount,
              errorCode: messageError,
              unfinishedReads: 0,
            },
          });
        } catch (error) {
          await this.takeBackMark(id, before);
          // a mail that cannot be fetched is not recorded: the next run tries
          // it again (a network error is not a verdict on the mail)
          if (error instanceof GlsGmailError) {
            counts.failedCount++;
            this.logger.warn(
              `GLS Gmail: mail ${id} not fetched (${error.code})`,
            );
            continue;
          }
          await goOnAfter(error);
          counts.failedCount++;
          unexpected ??= error;
          this.logger.error(
            `GLS Gmail: mail ${id} could not be read (${errorKind(error)}); the next run tries it again`,
          );
        }
      }
      if (unexpected) throw unexpected;
      return summary(
        await prisma.glsSyncRun.update({
          where: { id: runId },
          data: {
            ...counts,
            status: "APPLIED",
            activeKey: null,
            completedAt: new Date(),
          },
        }),
      );
    } catch (error) {
      await prisma.glsSyncRun.update({
        where: { id: runId },
        data: {
          ...counts,
          status: "FAILED",
          activeKey: null,
          completedAt: new Date(),
          errorCode: errorCodeOf(error, "GLS_GMAIL_SYNC_FAILED"),
        },
      });
      throw error;
    }
  }

  /** The process lived through the failure: the mail stands as before this run. */
  private async takeBackMark(id: string, before: number): Promise<void> {
    try {
      if (before === 0)
        await prisma.glsGmailMessage.delete({ where: { gmailMessageId: id } });
      else
        await prisma.glsGmailMessage.update({
          where: { gmailMessageId: id },
          data: { unfinishedReads: before },
        });
    } catch (error) {
      // the failure that brought us here is the one to report
      this.logger.warn(
        `GLS Gmail: the mark on mail ${id} stays (${error instanceof Error ? error.name : "unknown"})`,
      );
    }
  }

  private async startRun(trigger: SyncRunTrigger): Promise<string> {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.glsSyncRun.updateMany({
          where: {
            activeKey: ACTIVE_KEY,
            status: "RUNNING",
            updatedAt: { lt: new Date(Date.now() - STALE_RUN_AFTER_MS) },
          },
          data: {
            activeKey: null,
            status: "FAILED",
            completedAt: new Date(),
            errorCode: "GLS_GMAIL_SYNC_STALE",
          },
        });
        const run = await tx.glsSyncRun.create({
          data: { activeKey: ACTIVE_KEY, status: "RUNNING", trigger },
        });
        return run.id;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException("GLS_GMAIL_SYNC_ALREADY_RUNNING");
      throw error;
    }
  }
}

function summary(run: {
  status: "RUNNING" | "APPLIED" | "FAILED";
  trigger: SyncRunTrigger | null;
  startedAt: Date;
  completedAt: Date | null;
  messagesSeen: number;
  documentsRead: number;
  duplicateCount: number;
  failedCount: number;
  errorCode: string | null;
}): GlsSyncRunSummary {
  return {
    status: run.status,
    trigger: run.trigger ?? undefined,
    startedAt: run.startedAt.toISOString(),
    completedAt: run.completedAt?.toISOString(),
    messagesSeen: run.messagesSeen,
    documentsRead: run.documentsRead,
    duplicateCount: run.duplicateCount,
    failedCount: run.failedCount,
    errorCode: run.errorCode ?? undefined,
  };
}
