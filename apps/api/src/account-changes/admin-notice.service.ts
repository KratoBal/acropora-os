import { Inject, Injectable, Logger } from "@nestjs/common";

import {
  MAIL_SENDER,
  type MailSender,
} from "../notifications/mail/mail.port.js";
import {
  type AccessSubject,
  NotificationLogRepository,
} from "../notifications/notification-log.repository.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { AccountChangeRepository } from "./account-change.repository.js";

const FOOTER =
  "Ezt a levelet az Acropora OS küldte a tulajdonosoknak és az adminoknak. Ha a változást nem ismered fel, szólj a többieknek, és nézd meg a Felhasználók lapot.";

/**
 * TELLS THE OWNERS AND THE ADMINS: a push on the phone, and an e-mail to those who have no phone in the OS. When the push reached nobody at all,
 * everyone gets the mail. Whoever made the change is told too: that is how a colleague sees that somebody else is using the account.
 */
@Injectable()
export class AdminNoticeService {
  private readonly logger = new Logger(AdminNoticeService.name);

  constructor(
    private readonly repository: AccountChangeRepository,
    private readonly notifications: NotificationsService,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    private readonly log: NotificationLogRepository,
  ) {}

  /** `reached`: devices and mail boxes. Nobody reached: the caller asks again. */
  async tell(notice: {
    subjects: readonly AccessSubject[];
    title: string;
    body: string;
  }): Promise<{ reached: number }> {
    const admins = await this.repository.admins();
    const { sent } = await this.notifications.deliverAccessNotice({
      ...notice,
      userIds: admins.map((admin) => admin.id),
    });
    const attempts = [];
    for (const admin of admins.filter((a) => sent === 0 || !a.hasPhone))
      attempts.push({
        userId: admin.id,
        ...(await this.post(admin.email, notice)),
      });
    await this.log.recordAccessNotice({
      subjects: notice.subjects,
      channel: "mail",
      attempts,
    });
    return { reached: sent + attempts.filter((a) => a.delivered).length };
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
