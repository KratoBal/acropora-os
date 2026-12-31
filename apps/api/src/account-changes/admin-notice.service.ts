import {
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";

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
  async tell(notice: {
    subjects: readonly AccessSubject[];
    title: string;
    body: string;
  }): Promise<{ reached: number }> {
    const admins = await this.recipients();
    const push = await this.push(
      notice,
      admins.map((admin) => admin.id),
    );
    const attempts = [];
    for (const admin of admins)
      if (!push.reachedUserIds.includes(admin.id))
        attempts.push({
          userId: admin.id,
          ...(await this.post(admin.email, notice)),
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

  private async recipients() {
    const admins = await this.repository.admins();
    const skips = accessNoticeSkips(this.environment);
    const kept = admins.filter(({ email }) => !skips.has(email.toLowerCase()));
    if (kept.length > 0 || admins.length === 0) return kept;
    this.logger.warn(
      "ACCESS_NOTICE_SKIP_EMAILS would leave nobody to tell: it is not applied",
    );
    return admins;
  }

  /** A push path that breaks altogether is the mail's case, not the end of the notice. */
  private async push(
    notice: Parameters<AdminNoticeService["tell"]>[0],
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

  /** One mail each: a bad address does not take the others with it. Only the error's name is kept, its text can quote the address. */
  private async post(
    to: string,
    { title, body }: { title: string; body: string },
  ): Promise<{ delivered: boolean; reason?: string }> {
    try {
      await this.mail.send({
        to: [to],
        subject: title,
        text: `${body}\n\n${FOOTER}`,
      });
      return { delivered: true };
    } catch (error) {
      const reason = error instanceof Error ? error.name : "unknown";
      this.logger.warn(`Access notice: a mail was not sent (${reason})`);
      return { delivered: false, reason };
    }
  }
}
