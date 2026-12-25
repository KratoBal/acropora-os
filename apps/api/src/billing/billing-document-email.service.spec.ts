import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  type HttpException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type {
  AuthenticatedUser,
  BillingDocumentEmailInput,
} from "@acropora/types";

import { TicketMailError } from "../notifications/mail/gmail-mail.sender.js";
import type {
  MailSender,
  OutgoingMail,
} from "../notifications/mail/mail.port.js";
import type {
  DocumentKey,
  DocumentStore,
} from "../service-assets/document-store/document-store.js";
import type { BillingDocumentEmailRepository } from "./billing-document-email.repository.js";
import { BillingDocumentEmailService } from "./billing-document-email.service.js";
import type {
  BillingDocumentRow,
  BillingDocumentsRepository,
} from "./billing-documents.repository.js";

const USER = { id: "user-1" } as AuthenticatedUser;
const OPEN = {
  TICKET_MAIL_MODE: "live",
  TICKET_MAIL_BILLING_DOCUMENT: "live",
  TICKET_MAIL_REDIRECT_TO: "off",
};
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

function row(overrides: Record<string, unknown> = {}): BillingDocumentRow {
  return {
    id: "doc-1",
    status: "ISSUED",
    emailStatus: "PENDING",
    documentType: "INVOICE",
    invoiceFormat: "ELECTRONIC",
    invoiceNumber: "E-ACR-2026-7",
    partnerName: "Partner Kft.",
    customer: null,
    currency: "HUF",
    language: "hu",
    netAmount: new Prisma.Decimal("1000"),
    vatAmount: new Prisma.Decimal("270"),
    grossAmount: new Prisma.Decimal("1270"),
    issueDate: new Date("2026-09-30T10:00:00Z"),
    dueDate: new Date("2026-10-08T00:00:00Z"),
    fulfillmentDate: null,
    paymentMethod: null,
    reference: null,
    note: null,
    sourceType: "MANUAL",
    sourceId: null,
    pdfStorageKey: "invoices/doc-1/billing-document.pdf",
    externalUrl: null,
    buyerSnapshot: {
      name: "Partner Kft.",
      country: "HU",
      zip: "1011",
      city: "Budapest",
      address: "Fő utca 1.",
      taxNumber: null,
      euTaxNumber: null,
      email: "szamla@partner.hu",
    },
    issueAttemptCount: 1,
    syncError: null,
    lines: [],
    mailDeliveries: [],
    createdAt: new Date("2026-09-30T09:00:00Z"),
    updatedAt: new Date("2026-09-30T10:00:00Z"),
    ...overrides,
  } as unknown as BillingDocumentRow;
}

const input = (
  overrides: Partial<BillingDocumentEmailInput> = {},
): BillingDocumentEmailInput => ({
  requestId: "7d1f3c2e-2f4b-4c1a-9e1d-0a1b2c3d4e5f",
  mode: "SEND",
  to: ["szamla@partner.hu"],
  cc: ["konyveles@partner.hu"],
  bcc: [],
  subject: "Acropora – {document_number}",
  body: "Kedves {customer_name}! Fizetendő: {gross_total}.",
  ...overrides,
});

function setup(
  options: {
    row?: BillingDocumentRow | null;
    env?: NodeJS.ProcessEnv;
    claim?: boolean;
    previous?: { invoiceId: string; outcome?: string } | null;
    sendError?: Error;
    sender?: boolean;
    /** The mail's language by the document's order (d5c6befd); left out = no language service, as before. */
    language?: "hu" | "en";
    /** What the shop says of the document's webshop order (card cc4a8ccb); left out = open. */
    cancelled?: "canceled" | "unreadable" | null;
  } = {},
) {
  const calls = {
    claim: 0,
    sent: [] as OutgoingMail[],
    finished: [] as Array<Record<string, unknown>>,
    pdfAsked: [] as DocumentKey[],
  };
  const current = options.row === undefined ? row() : options.row;
  const documents = {
    find: async () => current,
  } as unknown as BillingDocumentsRepository;
  const repository = {
    deliveryByRequestId: async () => options.previous ?? null,
    claim: async () => {
      calls.claim++;
      return options.claim ?? true;
    },
    finish: async (record: Record<string, unknown>) => {
      calls.finished.push(record);
    },
  } as unknown as BillingDocumentEmailRepository;
  const store = {
    get: async (key: DocumentKey) => {
      calls.pdfAsked.push(key);
      return PDF;
    },
  } as unknown as DocumentStore;
  const sender: MailSender = {
    send: async (mail) => {
      if (options.sendError) throw options.sendError;
      calls.sent.push(mail);
    },
  };
  const service = new BillingDocumentEmailService(
    documents,
    repository,
    store,
    options.sender === false ? null : sender,
    options.env ?? OPEN,
    options.language === undefined
      ? null
      : ({ of: async () => options.language } as never),
    { of: async () => options.cancelled ?? null } as never,
  );
  return { service, calls };
}

/** The refusal's class and its machine code: the status alone does not say whether the letter went out. */
const answeredWith =
  (type: new (...args: never[]) => HttpException, code: string) =>
  (error: unknown) =>
    error instanceof type &&
    (error.getResponse() as { code?: string }).code === code;

describe("BillingDocumentEmailService", () => {
  /*
    THE SENDER (acrobot 75812): the mail went with the ticket@ sender's default name, "Acropora Hibajegy kezelő". WHAT TURNS RED: a
    billing mail without its own From; a webshop order's document (its own source or its proforma's) under the company name, or the
    reverse; an env override that is ignored; the address leaving the ticket@ account unasked.
  */
  it("sends under the company's name, a webshop order's document under the shop's, from the ticket@ account", async () => {
    const plain = setup();
    await plain.service.send("doc-1", input(), USER);
    assert.equal(
      plain.calls.sent[0]!.from,
      '"Acropora Kft." <ticket@acropora.hu>',
    );
    for (const over of [
      { sourceType: "WEBSHOP_ORDER", sourceId: "order_1" },
      {
        proformaInvoice: {
          id: "p-1",
          invoiceNumber: "D-1",
          sourceType: "WEBSHOP_ORDER",
          sourceId: "order_1",
        },
      },
    ]) {
      const shop = setup({ row: row(over) });
      await shop.service.send("doc-1", input(), USER);
      assert.equal(
        shop.calls.sent[0]!.from,
        '"Acropora tengeri akvarisztika" <ticket@acropora.hu>',
        JSON.stringify(over),
      );
    }
    const custom = setup({
      env: {
        ...OPEN,
        GMAIL_TICKET_USER: "szamla@acropora.hu",
        BILLING_DOCUMENT_MAIL_FROM_NAME: "Acropora Számlázás",
      },
    });
    await custom.service.send("doc-1", input(), USER);
    assert.match(custom.calls.sent[0]!.from!, /<szamla@acropora\.hu>$/);
    assert.doesNotMatch(custom.calls.sent[0]!.from!, /Acropora Kft\./);
  });

  it("sends once: the rendered text, the three recipient lists and the stored PDF", async () => {
    const { service, calls } = setup();
    const detail = await service.send("doc-1", input(), USER);
    assert.equal(detail.id, "doc-1");
    assert.equal(calls.claim, 1);
    assert.equal(calls.sent.length, 1);
    const mail = calls.sent[0]!;
    assert.deepEqual(
      [mail.to, mail.cc, mail.bcc],
      [["szamla@partner.hu"], ["konyveles@partner.hu"], []],
    );
    assert.equal(mail.subject, "Acropora – E-ACR-2026-7");
    assert.equal(mail.text, "Kedves Partner Kft.! Fizetendő: 1270\u00a0Ft.");
    assert.deepEqual(
      mail.attachments?.map((a) => [a.filename, a.contentType, a.bytes]),
      [["E-ACR-2026-7.pdf", "application/pdf", PDF]],
    );
    assert.deepEqual(
      [calls.finished[0]!.mode, calls.finished[0]!.outcome],
      ["SEND", "SENT"],
    );
    assert.equal(calls.finished[0]!.previousEmailStatus, "PENDING");
  });

  it("attaches an issued TIG invoice's PDF from where the TIG issue stored it (an own row since #2421)", async () => {
    const { service, calls } = setup({
      row: row({ pdfStorageKey: "invoices/doc-1/invoice.pdf" }),
    });
    await service.send("doc-1", input(), USER);
    assert.deepEqual(calls.pdfAsked, [
      { owner: "invoice", ownerId: "doc-1", documentId: "invoice.pdf" },
    ]);
    assert.equal(calls.sent[0]!.attachments?.[0]?.bytes, PDF);
  });

  it("an English document fills the amount and the date the English way (d5c6befd)", async () => {
    const text = "Due: {gross_total} by {due_date}.";
    const english = setup({ language: "en" });
    await english.service.send("doc-1", input({ body: text }), USER);
    assert.equal(
      english.calls.sent[0]!.text,
      "Due: HUF\u00a01,270 by 8 October 2026.",
    );
    for (const options of [{ language: "hu" as const }, {}]) {
      const hungarian = setup(options);
      await hungarian.service.send("doc-1", input({ body: text }), USER);
      assert.equal(
        hungarian.calls.sent[0]!.text,
        "Due: 1270\u00a0Ft by 2026. 10. 08..",
        JSON.stringify(options),
      );
    }
  });

  it("sends a formatted body as cleaned HTML with a text alternative made from it", async () => {
    const { service, calls } = setup();
    await service.send(
      "doc-1",
      input({
        body: "ez nem számít",
        bodyHtml:
          "<p>Kedves <strong>{{customer_name}}</strong>!</p><script>alert(1)</script>",
      }),
      USER,
    );
    const mail = calls.sent[0]!;
    assert.match(mail.html ?? "", /<strong>Partner Kft\.<\/strong>/);
    assert.doesNotMatch(mail.html ?? "", /script/);
    assert.match(mail.text, /Kedves Partner Kft\.!/);
    assert.doesNotMatch(mail.text, /ez nem számít/);
  });

  it("answers a repeated requestId with the document, without sending again", async () => {
    const { service, calls } = setup({
      previous: { invoiceId: "doc-1", outcome: "SENT" },
    });
    await service.send("doc-1", input(), USER);
    assert.deepEqual([calls.claim, calls.sent.length], [0, 0]);
  });

  /*
    A FAILED SEND IS KNOWN NOT TO HAVE GONE (card 67fea282): the same request sends again. WHAT TURNS RED: a second press after a failure
    that answers as if the letter went, or a replay that sends although the letter may have gone since (another send, or one unanswered).
  */
  it("sends again when the same request failed, whatever mode the stale page names", async () => {
    const { service, calls } = setup({
      previous: { invoiceId: "doc-1", outcome: "FAILED" },
      row: row({ emailStatus: "FAILED" }),
    });
    await service.send("doc-1", input(), USER);
    assert.equal(calls.sent.length, 1);
    assert.deepEqual(
      [calls.finished[0]!.mode, calls.finished[0]!.outcome],
      ["RETRY", "SENT"],
    );
  });

  it("does not send a failed request again once the letter went out, is going, or may have gone", async () => {
    for (const overrides of [
      { emailStatus: "SENT" },
      { emailStatus: "SENDING" },
      {
        emailStatus: "FAILED",
        mailDeliveries: [{ outcome: "INDETERMINATE" }],
      },
    ]) {
      const { service, calls } = setup({
        previous: { invoiceId: "doc-1", outcome: "FAILED" },
        row: row(overrides as never),
      });
      await service.send("doc-1", input(), USER).catch(() => undefined);
      assert.deepEqual(
        [calls.claim, calls.sent.length],
        [0, 0],
        JSON.stringify(overrides),
      );
    }
  });

  it("refuses a requestId that belongs to another document", async () => {
    const { service, calls } = setup({ previous: { invoiceId: "doc-2" } });
    await assert.rejects(
      service.send("doc-1", input(), USER),
      ConflictException,
    );
    assert.equal(calls.sent.length, 0);
  });

  it("refuses what is not issued, not sent at all, or already sending, without a claim", async () => {
    for (const overrides of [
      { status: "DRAFT" },
      { documentType: "DELIVERY_NOTE", invoiceFormat: null },
      { emailStatus: "SENDING" },
    ]) {
      const { service, calls } = setup({ row: row(overrides) });
      await assert.rejects(
        service.send("doc-1", input(), USER),
        ConflictException,
        JSON.stringify(overrides),
      );
      assert.deepEqual([calls.claim, calls.sent.length], [0, 0]);
    }
  });

  it("names the mode that fits when the wrong one is asked", async () => {
    const { service } = setup({ row: row({ emailStatus: "SENT" }) });
    await assert.rejects(
      service.send("doc-1", input({ mode: "SEND" }), USER),
      (error: unknown) =>
        error instanceof ConflictException &&
        /újraküldés indítható/.test(error.message),
    );
    const retry = setup({ row: row({ emailStatus: "FAILED" }) });
    await retry.service.send("doc-1", input({ mode: "RETRY" }), USER);
    assert.equal(retry.calls.sent.length, 1);
  });

  it("stops on a bad address or an unresolved variable before claiming anything", async () => {
    for (const overrides of [
      { to: ["nem-cim"] },
      { body: "A {szamlaszam} szám." },
      { subject: "{order_number}" },
    ]) {
      const { service, calls } = setup();
      await assert.rejects(
        service.send("doc-1", input(overrides), USER),
        BadRequestException,
        JSON.stringify(overrides),
      );
      assert.deepEqual([calls.claim, calls.sent.length], [0, 0]);
    }
  });

  it("sends nothing while a mail switch is closed, the redirect is unset, or there is no sender", async () => {
    for (const [env, sender] of [
      [{ ...OPEN, TICKET_MAIL_MODE: "off" }, true],
      [{ ...OPEN, TICKET_MAIL_BILLING_DOCUMENT: undefined }, true],
      [{ ...OPEN, TICKET_MAIL_REDIRECT_TO: undefined }, true],
      [OPEN, false],
    ] as const) {
      const { service, calls } = setup({ env, sender });
      await assert.rejects(
        service.send("doc-1", input(), USER),
        answeredWith(ServiceUnavailableException, "MAIL_NOT_SENT"),
      );
      assert.deepEqual([calls.claim, calls.sent.length], [0, 0]);
    }
  });

  it("does not send when the claim is lost to a parallel request", async () => {
    const { service, calls } = setup({ claim: false });
    await assert.rejects(
      service.send("doc-1", input(), USER),
      ConflictException,
    );
    assert.equal(calls.sent.length, 0);
  });

  it("records a failed send as FAILED, and an unanswered one as INDETERMINATE", async () => {
    const failed = setup({ sendError: new Error("SMTP 550") });
    await assert.rejects(
      failed.service.send("doc-1", input(), USER),
      answeredWith(BadGatewayException, "MAIL_NOT_SENT"),
    );
    assert.equal(failed.calls.finished[0]!.outcome, "FAILED");

    const unknown = setup({
      sendError: new TicketMailError("TICKET_MAIL_SEND_INDETERMINATE"),
    });
    await assert.rejects(
      unknown.service.send("doc-1", input(), USER),
      answeredWith(ServiceUnavailableException, "MAIL_OUTCOME_UNKNOWN"),
    );
    assert.equal(unknown.calls.finished[0]!.outcome, "INDETERMINATE");
  });
});

// card cc4a8ccb. RED when: the proforma of a canceled webshop order goes out from the billing page, or its invoice does not
describe("the proforma of an order that is over", () => {
  const shopRow = (documentType: string) =>
    row({
      documentType,
      sourceType: "WEBSHOP_ORDER",
      sourceId: "order_1",
    } as never);

  it("is refused, nothing is claimed or sent", async () => {
    for (const [cancelled, status, message] of [
      ["canceled", 409, /le van mondva a webshopban: a díjbekérő nem küldhető/],
      ["unreadable", 503, /a díjbekérő most nem megy ki/],
    ] as const) {
      const s = setup({ row: shopRow("PROFORMA"), cancelled });
      await assert.rejects(
        s.service.send("doc-1", input(), USER),
        (error: HttpException) =>
          error.getStatus() === status &&
          message.test(JSON.stringify(error.getResponse())),
        cancelled,
      );
      assert.deepEqual([s.calls.claim, s.calls.sent.length], [0, 0]);
    }
  });

  it("an open order's proforma and a canceled order's invoice go out", async () => {
    for (const [documentType, cancelled] of [
      ["PROFORMA", null],
      ["INVOICE", "canceled"],
    ] as const) {
      const s = setup({ row: shopRow(documentType), cancelled });
      await s.service.send("doc-1", input(), USER);
      assert.equal(s.calls.sent.length, 1, documentType);
    }
  });
});
