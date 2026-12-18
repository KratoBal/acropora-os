import { Injectable } from "@nestjs/common";
import { Repository, prisma } from "@acropora/database";

import type { OutgoingMail } from "./mail.port.js";

/**
 * THE TEST MAIL COLLECTOR'S TABLE (acrobot 76650, 76657; task teszt-levelgyujto-os). `RedirectingMailSender` writes a row here
 * instead of sending, when the redirect is an address and `TICKET_MAIL_SINK` is not `redirect`. Attachments and inline images are
 * kept as name, type and size: the bytes are not needed to see what a mail would have carried, and they would only grow the table.
 */
export type TestMailAttachmentInfo = {
  filename: string;
  contentType: string;
  sizeBytes: number;
  inline: boolean;
};

export type TestMailSummary = {
  id: string;
  createdAt: Date;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  attachmentCount: number;
};

export type TestMailDetail = TestMailSummary & {
  fromAddress: string | null;
  text: string;
  html: string | null;
  attachments: TestMailAttachmentInfo[];
};

export const TEST_MAIL_COLLECTOR = Symbol("TEST_MAIL_COLLECTOR");

/** What the sender needs: keep one mail, get its id. */
export interface TestMailCollector {
  capture(mail: OutgoingMail): Promise<{ id: string }>;
}

const attachmentsOf = (mail: OutgoingMail): TestMailAttachmentInfo[] => [
  ...(mail.attachments ?? []).map((a) => ({
    filename: a.filename,
    contentType: a.contentType,
    sizeBytes: a.bytes.byteLength,
    inline: false,
  })),
  ...(mail.inlineImages ?? []).map((a) => ({
    filename: a.filename,
    contentType: a.contentType,
    sizeBytes: a.bytes.byteLength,
    inline: true,
  })),
];

const asAttachments = (value: unknown): TestMailAttachmentInfo[] =>
  Array.isArray(value) ? (value as TestMailAttachmentInfo[]) : [];

@Injectable()
export class TestMailCaptureRepository
  extends Repository
  implements TestMailCollector
{
  constructor() {
    super(prisma);
  }

  async capture(mail: OutgoingMail): Promise<{ id: string }> {
    const row = await this.database.testMailCapture.create({
      data: {
        fromAddress: mail.from ?? null,
        to: [...mail.to],
        cc: [...(mail.cc ?? [])],
        bcc: [...(mail.bcc ?? [])],
        subject: mail.subject,
        text: mail.text,
        html: mail.html ?? null,
        attachments: attachmentsOf(mail),
      },
      select: { id: true },
    });
    return { id: row.id };
  }

  /** The newest first; no body (acrobot 76657: the list does not carry it). */
  async list(input: {
    since?: Date;
    take: number;
  }): Promise<TestMailSummary[]> {
    const rows = await this.database.testMailCapture.findMany({
      where: input.since ? { createdAt: { gte: input.since } } : {},
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.take,
      select: {
        id: true,
        createdAt: true,
        to: true,
        cc: true,
        bcc: true,
        subject: true,
        attachments: true,
      },
    });
    return rows.map(({ attachments, ...row }) => ({
      ...row,
      attachmentCount: asAttachments(attachments).length,
    }));
  }

  /** The 30-day retention (`TestMailRetentionScheduler`): rows kept before the cutoff are deleted; the count is returned. */
  async deleteOlderThan(cutoff: Date): Promise<number> {
    const { count } = await this.database.testMailCapture.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    return count;
  }

  async get(id: string): Promise<TestMailDetail | null> {
    const row = await this.database.testMailCapture.findUnique({
      where: { id },
      select: {
        id: true,
        createdAt: true,
        fromAddress: true,
        to: true,
        cc: true,
        bcc: true,
        subject: true,
        text: true,
        html: true,
        attachments: true,
      },
    });
    if (!row) return null;
    const attachments = asAttachments(row.attachments);
    return { ...row, attachments, attachmentCount: attachments.length };
  }
}
