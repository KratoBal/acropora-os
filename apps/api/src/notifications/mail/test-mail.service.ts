import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";

import { escapeHtml } from "@acropora/rich-text";

import { TICKET_MAIL_ENV } from "./gmail-mail.sender.js";
import { InlineImageMailSender } from "./inline-image.mail-sender.js";
import type { MailSender } from "./mail.port.js";
import { redirectedMail } from "./redirecting-mail.sender.js";
import { TestMailCaptureRepository } from "./test-mail-capture.repository.js";
import { mailDestination } from "./ticket-mail.rules.js";

/** How long a collected test mail is kept (acrobot 76657: 30 days). */
export const TEST_MAIL_RETENTION_DAYS = 30;

/**
 * THE COLLECTOR'S TWO ACTIONS (acrobot 76650, 76657; task teszt-levelgyujto-os, second PR).
 *
 * FORWARD: a collected mail sent ONLY to the redirect address (`TICKET_MAIL_REDIRECT_TO`), marked exactly as the redirect marks it
 * (`redirectedMail`: the real recipients in the subject and at the top of both bodies). No other address can be named, so the
 * endpoint cannot become a way to mail anybody. Its inline images are resolved again by the sender below the redirect; its
 * attachments were never stored (name, type and size only), so the forwarded mail says which ones it does not carry.
 *
 * PURGE: rows older than 30 days go. Only where mails are collected: production never has a row.
 */
@Injectable()
export class TestMailService {
  private readonly logger = new Logger(TestMailService.name);

  constructor(
    @Inject(TestMailCaptureRepository)
    private readonly repository: Pick<
      TestMailCaptureRepository,
      "get" | "deleteOlderThan"
    >,
    /* the sender BELOW the redirect: the forward is already redirected here, it must not be collected again */
    @Inject(InlineImageMailSender)
    private readonly sender: MailSender,
    @Optional()
    @Inject(TICKET_MAIL_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  /** `true` where mails are collected: the redirect is an address. The endpoints answer 404 elsewhere. */
  collecting(): boolean {
    return mailDestination(this.environment).kind === "on";
  }

  async forward(id: string): Promise<{ forwarded: true }> {
    const destination = mailDestination(this.environment);
    if (destination.kind !== "on") throw new NotFoundException();
    const row = await this.repository.get(id);
    if (!row) throw new NotFoundException();
    const missing = row.attachments.filter((a) => !a.inline);
    const noteText = missing.length
      ? `[A gyűjtő a mellékleteket nem őrzi, ezek kimaradtak: ${missing.map((a) => a.filename).join(", ")}]`
      : "";
    // the HTML body too (barracuda on #3607): a mail client shows the HTML, and the note must not be where nobody reads it
    const noteHtml = noteText ? `<hr><p>${escapeHtml(noteText)}</p>` : "";
    await this.sender.send(
      redirectedMail(
        {
          to: row.to,
          cc: row.cc,
          bcc: row.bcc,
          subject: row.subject,
          text: noteText ? `${row.text}\n\n${noteText}` : row.text,
          ...(row.html === null ? {} : { html: `${row.html}${noteHtml}` }),
          ...(row.fromAddress ? { from: row.fromAddress } : {}),
        },
        destination.to,
      ),
    );
    this.logger.warn(
      `A teszt-gyujto ${id} levelet tovabbkuldtek a probacimre.`,
    );
    return { forwarded: true };
  }

  async purge(now: Date = new Date()): Promise<number> {
    if (!this.collecting()) return 0;
    return this.repository.deleteOlderThan(
      new Date(now.getTime() - TEST_MAIL_RETENTION_DAYS * 24 * 60 * 60 * 1000),
    );
  }
}
