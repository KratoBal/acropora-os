import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  billingEmailDelivery,
  billingEmailModeFor,
  BILLING_MAIL_NOT_SENT,
  BILLING_MAIL_OUTCOME_UNKNOWN,
  type AuthenticatedUser,
  type BillingDocumentDetail,
  type BillingDocumentEmailInput,
  type BillingDocumentStatus,
  type BillingDocumentType,
  type BillingEmailStatus,
  type InvoiceFormat,
} from "@acropora/types";

import {
  TICKET_MAIL_ENV,
  TicketMailError,
} from "../notifications/mail/gmail-mail.sender.js";
import { headerSafe } from "../notifications/mail/mail-header.js";
import {
  MAIL_SENDER,
  type MailSender,
} from "../notifications/mail/mail.port.js";
import { richHtmlToText, sanitizeRichHtml } from "@acropora/rich-text";
import {
  mailGate,
  mailModeOf,
  mailDestination,
} from "../notifications/mail/ticket-mail.rules.js";
import { DOCUMENT_STORE } from "../service-assets/document-store/document-store.provider.js";
import type { DocumentStore } from "../service-assets/document-store/document-store.js";
import {
  billingEmailRecipients,
  billingEmailValues,
  MODE_LABEL,
  renderBillingEmail,
  renderBillingEmailHtml,
  billingDocumentMailFrom,
} from "./billing-document-email.js";
import { BillingDocumentLanguageService } from "./billing-document-language.service.js";
import { BillingDocumentEmailRepository } from "./billing-document-email.repository.js";
import { issuedPdfKey } from "./issued-pdf-key.js";
import {
  BillingDocumentsRepository,
  type BillingDocumentRow,
} from "./billing-documents.repository.js";
import { toBillingDocumentDetail } from "./billing-documents.service.js";
import { WebshopOrderCancellationService } from "./webshop-order-cancellation.service.js";
import { webshopOrderOf } from "./billing-document-issue.js";
import { cancelledOrderRefusal } from "../orders/webshop-orders/webshop-order-invoice.rules.js";

/** Miért nem megy ki levél ebben a környezetben: a teendő a hibaüzenetben. */
const GATE_SENTENCE = {
  "mail-off":
    "A levélküldés ebben a környezetben ki van kapcsolva (TICKET_MAIL_MODE).",
  "path-off":
    "A számlázási bizonylatok kiküldése ebben a környezetben ki van kapcsolva (TICKET_MAIL_BILLING_DOCUMENT).",
  "no-redirect":
    "A próbacím (TICKET_MAIL_REDIRECT_TO) nincs beállítva, ezért nem küldünk levelet.",
  "no-sender": "A levélküldő (Gmail) nincs beállítva ebben a környezetben.",
} as const;

/** The send got no answer from the mail service: the letter may have arrived. */
export function isUnansweredLetter(error: unknown): boolean {
  return (
    error instanceof HttpException &&
    (error.getResponse() as { code?: string }).code ===
      BILLING_MAIL_OUTCOME_UNKNOWN
  );
}

const notSent = (message: string) => ({ code: BILLING_MAIL_NOT_SENT, message });
const unknownOutcome = (message: string) => ({
  code: BILLING_MAIL_OUTCOME_UNKNOWN,
  message,
});

/**
 * A KIÁLLÍTOTT BIZONYLAT KIKÜLDÉSE (szerződés, `POST :id/email`).
 *
 * SOHA NEM ÁLLÍT KI ÚJ BIZONYLATOT és a Számlázz.hu-t sem hívja: csak `ISSUED`
 * sorra fut, és a kiállításkor tárolt PDF megy csatolmányként. A sorrend:
 *
 *   1. ugyanaz a `requestId` a meglévő kézbesítést adja vissza, küldés nélkül; a SIKERTELEN (FAILED) küldés kérése
 *      viszont újra küld (kártya 67fea282): arról tudjuk, hogy nem ment ki;
 *   2. az állapot és a mód (`billingEmailModeFor`, ugyanaz a szabály, mint a
 *      felületé): rossz mód 409, és megmondja, melyik illik;
 *   3. a címzettek és a sablon: hibás cím vagy feloldhatatlan változó 400, és
 *      ilyenkor a `requestId` nem foglalódik le;
 *   4. a levél-kapu (`TICKET_MAIL_MODE`, `TICKET_MAIL_BILLING_DOCUMENT`, a
 *      próbacím) és a küldő: zárva 503, egy mondattal;
 *   5. a feltételes foglalás (`SENDING`): két kattintásból egy levél;
 *   6. egy küldés, utána egy tranzakcióban a kézbesítési sor, az állapot és az
 *      auditnapló eseménye.
 */
@Injectable()
export class BillingDocumentEmailService {
  private readonly logger = new Logger(BillingDocumentEmailService.name);

  constructor(
    private readonly documents: BillingDocumentsRepository,
    private readonly repository: BillingDocumentEmailRepository,
    @Inject(DOCUMENT_STORE) private readonly documentStore: DocumentStore,
    @Optional()
    @Inject(MAIL_SENDER)
    private readonly sender: MailSender | null = null,
    @Optional()
    @Inject(TICKET_MAIL_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    /** The mail's language by the document's order (d5c6befd); without it every mail is Hungarian, as before. */
    @Optional()
    @Inject(BillingDocumentLanguageService)
    private readonly language: BillingDocumentLanguageService | null = null,
    /** Whether a webshop order is over (card cc4a8ccb); without it a webshop proforma is not sent. */
    @Optional()
    @Inject(WebshopOrderCancellationService)
    private readonly cancellation: WebshopOrderCancellationService | null = null,
  ) {}

  /**
   * MEHET-E LEVÉL EBBEN A KÖRNYEZETBEN: `null`, ha igen, különben a mondat,
   * amivel a küldés elutasítaná. Kívülről is kérdezhető, hogy egy olyan hívó,
   * amelyik a küldés ELŐTT valódi bizonylatot állít ki (a webshop díjbekérője),
   * zárt kapunál ne állítson ki olyat, amit senki nem kap meg (bb3a6bd5, a
   * stage-próba lelete 2026-10-07: 503 jött, a díjbekérő mégis elkészült).
   */
  gateRefusal(): string | null {
    const gate = mailGate({
      mode: mailModeOf(this.environment.TICKET_MAIL_MODE),
      pathMode: mailModeOf(this.environment.TICKET_MAIL_BILLING_DOCUMENT),
      redirect: mailDestination(this.environment),
    });
    if (gate.kind === "closed") return GATE_SENTENCE[gate.reason];
    if (!this.sender) return GATE_SENTENCE["no-sender"];
    return null;
  }

  /**
   * A proforma asks for money, so it does not go out for an order that is over, even one issued before (card cc4a8ccb).
   * An invoice, a storno or a correction still does.
   */
  private async refuseProformaOfCalledOffOrder(
    row: BillingDocumentRow,
  ): Promise<void> {
    const orderId =
      row.documentType === "PROFORMA" ? webshopOrderOf(row) : null;
    if (!orderId) return;
    const state = (await this.cancellation?.of(orderId)) ?? null;
    if (state === "unreadable" || !this.cancellation)
      throw new ServiceUnavailableException(
        notSent(
          "A webshop nem olvasható, ezért nem tudjuk, le van-e mondva a rendelés: a díjbekérő most nem megy ki. Próbáld újra, amikor a webshop elérhető.",
        ),
      );
    if (state)
      throw new ConflictException(
        cancelledOrderRefusal(state, "a díjbekérő nem küldhető"),
      );
  }

  async send(
    id: string,
    input: BillingDocumentEmailInput,
    user: AuthenticatedUser,
  ): Promise<BillingDocumentDetail> {
    const previous = await this.repository.deliveryByRequestId(input.requestId);
    if (previous && previous.invoiceId !== id)
      throw new ConflictException(
        "Ez a kérés-azonosító egy másik bizonylat kiküldéséhez tartozik.",
      );
    // a failed send is known not to have gone, so the same request sends again; every other one is only answered
    const again = previous?.outcome === "FAILED";
    if (previous && !again) return this.detail(id);

    const row = await this.documents.find(id);
    if (!row) throw new NotFoundException("A bizonylat nem található.");
    const status = row.status as BillingDocumentStatus;
    const emailStatus = row.emailStatus as BillingEmailStatus | null;
    if (status !== "ISSUED")
      throw new ConflictException("Csak kiállított bizonylat küldhető ki.");
    if (
      billingEmailDelivery(
        row.documentType as BillingDocumentType,
        row.invoiceFormat as InvoiceFormat | null,
      ) === "NONE"
    )
      throw new ConflictException("Ez a bizonylattípus nem küldhető ki.");
    await this.refuseProformaOfCalledOffOrder(row);
    // ...unless the letter went out, is going, or may have gone since that failure (another, unanswered send)
    if (
      again &&
      (emailStatus !== "FAILED" ||
        row.mailDeliveries[0]?.outcome === "INDETERMINATE")
    )
      return toBillingDocumentDetail(row);
    const mode = billingEmailModeFor(status, emailStatus);
    if (mode === null)
      throw new ConflictException(
        "Épp fut egy kiküldés ennél a bizonylatnál; várd meg az eredményét.",
      );
    if (!again && input.mode !== mode)
      throw new ConflictException(
        `Ennél a bizonylatnál most ${MODE_LABEL[mode]} indítható, nem ${MODE_LABEL[input.mode]}.`,
      );

    const recipients = billingEmailRecipients(input);
    if (!recipients.ok)
      throw new BadRequestException(
        recipients.invalid.length > 0
          ? `Hibás e-mail cím: ${recipients.invalid.join(", ")}.`
          : "Legalább egy címzett kell.",
      );

    const current = toBillingDocumentDetail(row);
    const values = billingEmailValues(
      row,
      current.customer?.name ?? row.partnerName,
      (await this.language?.of(row)) ?? "hu",
    );
    const subject = renderBillingEmail(input.subject, values);
    // A formázott törzs a jegy-levél mintáját követi (acrobot 25346): az
    // értékek escape-elve kerülnek be, utána tisztítás, és a szöveges
    // alternatíva a tisztított HTML-ből készül, nem a `body`-ból.
    const body = input.bodyHtml?.trim()
      ? renderBillingEmailHtml(input.bodyHtml, values)
      : renderBillingEmail(input.body, values);
    if (!subject.ok || !body.ok) {
      const failed = [subject, body].filter((result) => !result.ok);
      const unknown = [
        ...new Set(failed.flatMap((r) => (r.ok ? [] : r.unknown))),
      ];
      const missing = [
        ...new Set(failed.flatMap((r) => (r.ok ? [] : r.missing))),
      ];
      throw new BadRequestException(
        [
          unknown.length > 0
            ? `Ismeretlen változó: ${unknown.map((name) => `{${name}}`).join(", ")}.`
            : null,
          missing.length > 0
            ? `Ennél a bizonylatnál nincs értéke: ${missing.map((name) => `{${name}}`).join(", ")}.`
            : null,
          "Írd át a szöveget, és küldd újra.",
        ]
          .filter(Boolean)
          .join(" "),
      );
    }

    const closed = this.gateRefusal();
    if (closed) throw new ServiceUnavailableException(notSent(closed));
    // a `gateRefusal` mar kimondta, ha nincs kuldo; ez a sor a forditonak szol
    const sender = this.sender;
    if (!sender)
      throw new ServiceUnavailableException(
        notSent(GATE_SENTENCE["no-sender"]),
      );

    const pdfMissing = new ConflictException(
      `A(z) ${row.invoiceNumber ?? row.id} bizonylat PDF-je nem érhető el nálunk, ezért nincs mit csatolni.`,
    );
    if (!row.pdfStorageKey) throw pdfMissing;
    const pdf = await this.documentStore.get(issuedPdfKey(row));
    if (!pdf) throw pdfMissing;

    if (!(await this.repository.claim(id, mode))) {
      // A párhuzamos kérés nyert. Ha ugyanez a kérés volt, és már rögzítve
      // van, annak az eredménye a válasz; különben még fut.
      if (
        !again &&
        (await this.repository.deliveryByRequestId(input.requestId))
      )
        return this.detail(id);
      throw new ConflictException(
        "Épp fut egy kiküldés ennél a bizonylatnál; várd meg az eredményét.",
      );
    }

    const sentTo = {
      to: recipients.to,
      cc: recipients.cc,
      bcc: recipients.bcc,
    };
    const safeSubject = headerSafe(subject.text);
    let outcome: "SENT" | "FAILED" | "INDETERMINATE" = "SENT";
    let error: string | null = null;
    try {
      await sender.send({
        ...sentTo,
        from: billingDocumentMailFrom(row, this.environment),
        subject: safeSubject,
        ...(input.bodyHtml?.trim()
          ? (() => {
              const html = sanitizeRichHtml(body.text);
              return { html, text: richHtmlToText(html) };
            })()
          : { text: body.text }),
        attachments: [
          {
            filename: `${row.invoiceNumber ?? row.id}.pdf`,
            contentType: "application/pdf",
            bytes: pdf,
          },
        ],
      });
    } catch (cause) {
      outcome =
        cause instanceof TicketMailError &&
        cause.code === "TICKET_MAIL_SEND_INDETERMINATE"
          ? "INDETERMINATE"
          : "FAILED";
      error = cause instanceof Error ? cause.message : "ismeretlen hiba";
    }

    try {
      await this.repository.finish({
        id,
        requestId: input.requestId,
        mode,
        userId: user.id,
        previousEmailStatus: emailStatus,
        recipients: sentTo,
        subject: safeSubject,
        outcome,
        error,
      });
    } catch {
      this.logger.error(
        `A(z) ${row.invoiceNumber ?? id} kiküldésének rögzítése nem sikerült (kimenet: ${outcome}).`,
      );
      // a letter that went out carries no code: it must not be read as "not sent"
      throw new InternalServerErrorException(
        outcome === "SENT"
          ? "A levél kiment, de a rögzítése nálunk nem sikerült. NE küldd újra; szólj a fejlesztőnek."
          : outcome === "FAILED"
            ? notSent("A kiküldés nem sikerült, és a rögzítése sem.")
            : unknownOutcome(
                "Nem tudni, megérkezett-e a levél, és a kísérlet rögzítése sem sikerült. Előbb nézd meg a címzettnél; szólj a fejlesztőnek.",
              ),
      );
    }

    if (outcome === "INDETERMINATE")
      throw new ServiceUnavailableException(
        unknownOutcome(
          "A levél kiküldésének kimenetele bizonytalan: nem kaptunk választ, ezért nem tudjuk, megérkezett-e. NE próbáld újra azonnal: előbb nézd meg a címzettnél, hogy megkapta-e.",
        ),
      );
    if (outcome === "FAILED")
      throw new BadGatewayException(
        notSent(
          `A levél kiküldése nem sikerült (${error}). Az újrapróbálással megismételheted.`,
        ),
      );
    return this.detail(id);
  }

  private async detail(id: string): Promise<BillingDocumentDetail> {
    const row = await this.documents.find(id);
    if (!row) throw new NotFoundException("A bizonylat nem található.");
    return toBillingDocumentDetail(row);
  }
}
