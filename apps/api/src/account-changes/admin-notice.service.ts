import {
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";

import { TicketMailError } from "../notifications/mail/gmail-mail.sender.js";
import {
  MAIL_SENDER,
  type MailSender,
} from "../notifications/mail/mail.port.js";
import {
  type AccessSubject,
  NotificationLogRepository,
} from "../notifications/notification-log.repository.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { NOTIFICATIONS_ENV } from "../notifications/push-redirect.js";
import { AccountChangeRepository } from "./account-change.repository.js";

const FOOTER =
  "Ezt a levelet az Acropora OS küldte a tulajdonosoknak és az adminoknak. Ha a változást nem ismered fel, szólj a többieknek, és nézd meg a Felhasználók lapot.";
const FOOTER_CONCERNED =
  "Ezt a levelet az Acropora OS küldte, mert a változás a te fiókodat érinti. Ha nem tudsz róla, szólj a tulajdonosnak vagy egy adminnak.";

export interface AccessNotice {
  subjects: readonly AccessSubject[];
  title: string;
  body: string;
  /** what a push says instead when it cannot hold everything: these subjects only. Everybody gets the whole in an e-mail then. */
  short?: { subjects: readonly AccessSubject[]; body: string };
}

/**
 * ACCESS_NOTICE_SKIP_EMAILS: admins who get no access notice, comma separated (an account of a machine, with no phone and no mail box). Only who
 * is TOLD: what happens to such an account is told to the others as before. Empty or absent: nobody is left out.
 */
export function accessNoticeSkips(environment: NodeJS.ProcessEnv): Set<string> {
  return new Set(
    (environment.ACCESS_NOTICE_SKIP_EMAILS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * TELLS THE OWNERS AND THE ADMINS: a push on the phone, and an e-mail to everybody whose phone did not take it: there is none, the provider
 * refused it, or one of several devices did not get it. A second word too many is better than none: there may be one person to tell. Whoever
 * made the change is told too: that is how a colleague sees that somebody else is using the account.
 */
@Injectable()
export class AdminNoticeService implements OnModuleInit {
  private readonly logger = new Logger(AdminNoticeService.name);

  constructor(
    private readonly repository: AccountChangeRepository,
    private readonly notifications: NotificationsService,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    private readonly log: NotificationLogRepository,
    @Optional()
    @Inject(NOTIFICATIONS_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  onModuleInit(): void {
    this.logger.log(
      `Access notices leave out ${accessNoticeSkips(this.environment).size} address(es)`,
    );
  }

  /** `reached`: devices and mail boxes. Nobody reached: the caller asks again. */
  async tell({ short, ...notice }: AccessNotice): Promise<{ reached: number }> {
    const admins = await this.recipients();
    const push = await this.push(
      { ...notice, ...short },
      admins.map((admin) => admin.id),
    );
    const attempts = [];
    for (const admin of admins)
      if (short || !push.reachedUserIds.includes(admin.id))
        attempts.push({
          userId: admin.id,
          ...(await this.post(admin.email, notice, FOOTER)),
        });
    await this.log.recordAccessNotice({
      subjects: notice.subjects,
      channel: "mail",
      attempts,
    });
    return {
      reached: push.sent + attempts.filter((a) => a.delivered).length,
    };
  }

  /** An account on the list of those that get no notice: a machine's. */
  isLeftOut(email: string): boolean {
    return accessNoticeSkips(this.environment).has(email.toLowerCase());
  }

  /** The person whose account it is, by e-mail. A left-out address counts as told: there is nobody behind it. */
  async tellConcerned(
    { subjects, title, body }: AccessNotice,
    { userId, email }: { userId: string; email: string },
  ): Promise<boolean> {
    if (this.isLeftOut(email)) return true;
    const attempt = await this.post(email, { title, body }, FOOTER_CONCERNED);
    await this.log.recordAccessNotice({
      subjects,
      channel: "mail",
      attempts: [{ userId, ...attempt }],
    });
    return attempt.delivered;
  }

  private async recipients() {
    const admins = await this.repository.admins();
    const skips = accessNoticeSkips(this.environment);
    const kept = admins.filter(({ email }) => !skips.has(email.toLowerCase()));
    if (kept.length === 0)
      this.logger.error(
        "Access notice: there is no owner or admin to tell. See ACCESS_NOTICE_SKIP_EMAILS",
      );
    return kept;
  }

  /** A push path that breaks altogether is the mail's case, not the end of the notice. */
  private async push(
    notice: Omit<AccessNotice, "short">,
    userIds: readonly string[],
  ): Promise<{ sent: number; reachedUserIds: readonly string[] }> {
    try {
      return await this.notifications.deliverAccessNotice({
        ...notice,
        userIds,
      });
    } catch (error) {
      this.logger.warn(
        `Access notice: the push failed (${error instanceof Error ? error.name : "unknown"})`,
      );
      return { sent: 0, reachedUserIds: [] };
    }
  }

  /** One mail each: a bad address does not take the others with it. Only the error's code or name is kept, its text can quote the address. */
  private async post(
    to: string,
    { title, body }: { title: string; body: string },
    footer: string,
  ): Promise<{ delivered: boolean; reason?: string }> {
    try {
      await this.mail.send({
        to: [to],
        subject: title,
        text: `${body}\n\n${footer}`,
      });
      return { delivered: true };
    } catch (error) {
      const reason =
        error instanceof TicketMailError
          ? error.code
          : error instanceof Error
            ? error.name
            : "unknown";
      this.logger.warn(`Access notice: a mail was not sent (${reason})`);
      return { delivered: false, reason };
    }
  }
}
