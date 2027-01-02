import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  WEBSHOP_ORDER_STATUSES,
  billingEmailModeFor,
  type AuthenticatedUser,
  type BillingEmailMode,
  type BillingEmailStatus,
  type BillingDocumentDetail,
  type BillingIssueConfirmation,
  type BillingDocumentDraftInput,
  type WebshopInvoiceConfirmation,
  type WebshopInvoiceIssueResult,
  type WebshopInvoiceSummary,
  type WebshopProformaAdvance,
  type WebshopProformaSummary,
  type WebshopOrderDetail,
  type WebshopOrderStatus,
} from "@acropora/types";
import { Prisma } from "@acropora/database";
import {
  GIFT_CARD_CLIENT,
  type GiftCardClientFactory,
} from "../../webshop-gift-cards/webshop-gift-cards.service.js";

import { BillingDocumentEmailDraftService } from "../../billing/billing-document-email-draft.service.js";
import {
  BillingDocumentEmailService,
  isUnansweredLetter,
} from "../../billing/billing-document-email.service.js";
import {
  advanceRateUncovered,
  finalBalanceMismatch,
  grossByVatRate,
} from "../../billing/billing-document-issue.js";
import { BillingDocumentIssueService } from "../../billing/billing-document-issue.service.js";
import { BillingDocumentsService } from "../../billing/billing-documents.service.js";
import {
  webshopStockSettleEnabled,
  webshopStockSettleSince,
} from "../../billing/webshop-stock-settle.js";
import type { BillingDocumentDraftDto } from "../../billing/dto/billing-document-draft.dto.js";
import { CustomersRepository } from "../../customers/customers.repository.js";
import type { CreateCustomerDto } from "../../customers/dto/customer.dto.js";
import type { MedusaOrderDetailRow } from "../../integrations/medusa/medusa-admin.client.js";
import {
  buyerMismatch,
  missingBuyerFill,
  customerKeyOf,
  deliveryNoteDraftOf,
  cancelledOrderOf,
  cancelledOrderRefusal,
  giftCardSaleOf,
  goodsOf,
  invoiceDraftOf,
  invoicePaymentMethodChoices,
  type GiftCardDeduction,
  invoiceRefusal,
  newCustomerOf,
  orderTaxKeyOf,
  orderLanguageOf,
  advanceProformaDraftOf,
  proformaDraftOf,
  proformaRefusal,
  siteStornoStockWarning,
} from "./webshop-order-invoice.rules.js";
import {
  GIFT_CARD_CREDIT_REFERENCE,
  GIFT_CARD_INVOICE_SHAPE,
  loyaltyInvoiceShapeOf,
  nothingToPayOf,
} from "./webshop-order-credits.rules.js";
import {
  BANK_TRANSFER_PROVIDER_ID,
  orderPaymentProviderId,
  primaryPaymentCollection,
} from "./webshop-orders.rules.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";
import { WebshopOrderTaxCheckService } from "./webshop-order-tax-check.service.js";
import { taxCheckRefusal } from "./webshop-order-tax-check.rules.js";

const statusOf = (
  code: string | null | undefined,
): WebshopOrderStatus | null =>
  code && (WEBSHOP_ORDER_STATUSES as readonly string[]).includes(code)
    ? (code as WebshopOrderStatus)
    : null;

/**
 * THE DOCUMENT IS THE MONEY THAT CAME IN (S1, S2): it goes out paid, so its gross must be the transfer, to the fillér. An order
 * changed since the proforma (a line edit) would issue a paid document for an amount nobody paid.
 */
function requireTransferGross(
  saved: BillingDocumentDetail,
  paid: { amount: string; currency: string },
  what: string,
): void {
  if (
    Math.round(Number(saved.totals.grossAmount) * 100) !==
      Math.round(Number(paid.amount) * 100) ||
    saved.currency.toUpperCase() !== paid.currency.toUpperCase()
  )
    throw new ConflictException(
      `${what} bruttója (${Number(saved.totals.grossAmount)} ${saved.currency}) nem egyezik a beérkezett utalással (${Number(paid.amount)} ${paid.currency}): a rendelés a díjbekérő óta változott. ${what} nem készül el; nézd meg a rendelést és a díjbekérőt.`,
    );
}

/** Which send of the proforma the page means (card 67fea282). */
export interface ProformaPress {
  requestId?: string;
  mode?: BillingEmailMode;
}

/**
 * A WEBSHOP RENDELÉS SZÁMLÁJA (Rendelések, 4. PR). A rendelésből vázlat
 * készül a számlázásban (`WEBSHOP_ORDER` forrás, rendelésenként egy, fix
 * azonosítóval), és ugyanaz a kiállítás állítja ki, ami a kézi számlát: a
 * Számlázz.hu-hívás, a kiállítás-zár és a „nem tudni, elkészült-e” állapot
 * egy helyen él.
 *
 * A TESZT-SZERVEREN NINCS VALÓDI KIÁLLÍTÁS (acrobot 26310): ott az
 * álszámlázó (`SZAMLAZZ_AGENT_MODE=stub`) megy, a `BILLING_ISSUE_ENABLED`
 * nem kapcsolható be. A módot a vevő és a vázlat létrehozása ELŐTT nézzük,
 * hogy kikapcsolt kiállításnál ne maradjon utána partner.
 *
 * A DUPLA KATTINTÁS: a vázlat azonosítója rendelésenként fix, a kiállítás
 * kiállított bizonylatot kétszer nem állít ki, és a vevő kulcsa egyedi. Ami
 * egy szerveren belül még összeakadhatna (két egyidejű kérés két új partnert
 * hozna létre), azt a rendelésenkénti sor rendezi.
 */
@Injectable()
export class WebshopOrderInvoiceService {
  private readonly running = new Map<string, Promise<unknown>>();

  constructor(
    private readonly orders: WebshopOrdersService,
    private readonly repository: WebshopOrdersRepository,
    private readonly customers: CustomersRepository,
    private readonly documents: BillingDocumentsService,
    private readonly issuing: BillingDocumentIssueService,
    private readonly email: BillingDocumentEmailService,
    private readonly emailDrafts: BillingDocumentEmailDraftService,
    private readonly taxCheck: WebshopOrderTaxCheckService,
    @Inject(GIFT_CARD_CLIENT)
    private readonly giftCards: GiftCardClientFactory,
  ) {}

  /**
   * A DÍJBEKÉRŐ KIÁLLÍTÁSA ÉS KIKÜLDÉSE EGY GOMBBAL (kártya bb3a6bd5; Balázs,
   * 2026-10-06 16:31 UTC: „Leadja a rendelest es mi kuldjuk neki gombbal a
   * dijbekerot”). Csak előre utalásos rendelésnél.
   *
   * Ha a díjbekérő még nincs kiállítva, előbb kiállítja (PROFORMA, 8 nap,
   * átutalás); utána kiküldi a vevőnek az OS kiküldő útján, a bizonylatok
   * alap levélszövegével. A Számlázz.hu sosem küld (Balázs, 2026-09-30). Ha
   * már kiment, ugyanez a gomb ÚJRAKÜLDI (a lejárt díjbekérőt is: Balázs
   * 16:41, „a dijbekero ujrakuldheto”).
   */
  sendProforma(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
    confirmation?: BillingIssueConfirmation,
    /** An advance proforma (card d31a66a3, 2a): the same one the window was opened with. */
    advance?: WebshopProformaAdvance,
    /** The amount the window showed: every first send carries it, and the issue checks it (barracuda on #2837). */
    shownGross?: string,
    /** The page's key and mode of this press (card 67fea282); an older page names neither. */
    press?: ProformaPress,
  ): Promise<WebshopOrderDetail> {
    return this.serial(orderId, () =>
      this.sendProformaNow(
        orderId,
        user,
        now,
        confirmation,
        advance,
        shownGross,
        press,
      ),
    );
  }

  /**
   * THE PROFORMA'S CONFIRMATION WINDOW (card 7ba97e0d follow-up, acrobot 47358): the draft the send would issue, saved,
   * and the shared summary of it. Only before the first issue: a resend makes no new document and asks no window. The
   * send address is the ORDER's e-mail, where the proforma has always gone, so the summary's `buyerEmail` says that.
   */
  proformaSummary(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
    advance?: WebshopProformaAdvance,
  ): Promise<WebshopProformaSummary> {
    return this.serial(orderId, async () => {
      const prepared = await this.prepareProforma(orderId, user, now, advance);
      if (prepared.kind === "issued")
        throw new ConflictException(
          "A díjbekérő már ki van állítva: az újraküldés nem kér megerősítést.",
        );
      // the window names the order's e-mail, and the digest covers it (barracuda on #2429)
      const summary = await this.issuing.summary(
        prepared.saved.id,
        now,
        prepared.order.email?.trim() || null,
      );
      return {
        ...summary,
        documentId: prepared.saved.id,
        // what the proforma asks for, so the window can say it (an advance's first send checks it back)
        grossAmount: prepared.saved.totals.grossAmount,
        advance: advance !== undefined,
      };
    });
  }

  /**
   * Everything the send checks before it issues, and the saved draft when there is none issued yet: the refusals, the
   * mail gate, the address (a proforma that could not go out is not made), the customer, the buyer check.
   */
  private async prepareProforma(
    orderId: string,
    user: AuthenticatedUser,
    now: Date,
    advance?: WebshopProformaAdvance,
  ): Promise<
    | { kind: "issued"; order: MedusaOrderDetailRow }
    | {
        kind: "draft";
        saved: BillingDocumentDetail;
        order: MedusaOrderDetailRow;
      }
  > {
    this.requireIssuing();
    const { order, status } = await this.orders.source(orderId);
    // canceled in the shop (card cc4a8ccb): no payment request, neither a new one nor an issued one again
    if (order.status === "canceled")
      throw new ConflictException(
        cancelledOrderRefusal("canceled", "díjbekérő nem küldhető"),
      );
    if (
      orderPaymentProviderId(
        primaryPaymentCollection(order.payment_collections),
      ) !== BANK_TRANSFER_PROVIDER_ID
    )
      throw new ConflictException(
        "Díjbekérő csak előre utalásos rendeléshez küldhető.",
      );
    if (nothingToPayOf(order))
      throw new ConflictException(
        "A rendelésen nincs fizetendő összeg, ezért díjbekérő nem küldhető.",
      );
    const refusal = proformaRefusal(statusOf(status?.status));
    if (refusal) throw new ConflictException(refusal);
    /*
      A LEVÉL-KAPU A KIÁLLÍTÁS ELŐTT (stage-próba, 2026-10-07): a díjbekérő
      azért készül, hogy a vevő megkapja. Zárt kapunál eddig előbb kiállt egy
      valódi bizonylat, és csak a küldés utasított el; a válasz hiba volt, a
      bizonylat mégis megmaradt. Most semmi nem készül, és a kapu mondata jön.
    */
    const mailClosed = this.email.gateRefusal();
    if (mailClosed) throw new ServiceUnavailableException(mailClosed);
    // the address too, for the same reason: it was checked only after the issue
    if (!order.email?.trim())
      throw new ConflictException(
        "A rendelésen nincs e-mail cím, ezért a díjbekérő nem küldhető ki.",
      );

    const proforma = (
      await this.repository.invoices([orderId], "PROFORMA")
    ).get(orderId);
    if (proforma?.status === "ISSUING")
      throw new ConflictException(
        "A díjbekérő már kiállítás alatt van, és ellenőrzésre vár: nézd meg a Számlázz.hu-n, mielőtt újra próbálod.",
      );
    if (proforma?.status === "ISSUE_FAILED")
      throw new ConflictException(
        "A díjbekérő kiállítása elutasítva maradt. Nyisd meg a bizonylatot a Számlázásban, ott látod az okát.",
      );
    if (proforma?.status === "ISSUED") return { kind: "issued", order };

    /*
      A NAV ÁLTAL ISMERETLEN VAGY HIBÁS ALAKÚ ADÓSZÁMRA NEM ÁLLÍTUNK KI SZÁMLÁT (kártya c977aed2, P2). A vevő létrehozása ELŐTT áll: egy hibás adószámmal ne maradjon utána OS-partner. A kirakat pénztára a céges vásárlás adószámát
      a formátum és az ellenőrző számjegy szerint őrzi; hogy a cég LÉTEZIK-e, itt dől el, a kiállítás előtt. Csak a NAV egyértelmű
      "nincs ilyen" válasza állít meg: ha a NAV nem érhető el, a számla nem akad el rajta.
    */
    const taxRefusal = taxCheckRefusal(await this.taxCheck.check(order));
    if (taxRefusal) throw new ConflictException(taxRefusal);

    const customerId = await this.customerFor(order, user);
    const buyer = await this.filledBuyer(order, customerId, user);
    const mismatch = buyerMismatch(order, buyer);
    if (mismatch) throw new ConflictException(mismatch);
    // an advance proforma asks for part of the total (card d31a66a3, 2a); without one, the whole order as before
    const draft = advance
      ? advanceProformaDraftOf(order, {
          customerId,
          now,
          loyaltyShape: loyaltyInvoiceShapeOf(),
          advance,
        })
      : proformaDraftOf(order, {
          customerId,
          now,
          loyaltyShape: loyaltyInvoiceShapeOf(),
          ...(await this.unitsOf(order)),
        });
    if (!draft.ok) throw new UnprocessableEntityException(draft.message);
    let saved: BillingDocumentDetail = proforma
      ? await this.documents.update(
          proforma.id,
          this.dto({
            ...draft.draft,
            id: undefined,
            expectedUpdatedAt: (await this.documents.detail(proforma.id))
              .updatedAt,
          }),
        )
      : await this.documents.create(this.dto(draft.draft), user);
    /*
      the document carries what it is (card 2c5fbfb5): the shop is told an advance only for a proforma made as one. A changed mark
      is a write, so the draft's `updatedAt` moves: the issue checks it (`billing-document-issue.service`, "A vázlatot időközben
      mentették"), so the send goes on with the fresh one, not the one the save answered (the #2844 regression, acrobot 61414).
    */
    if (
      await this.repository.markProformaAdvance(saved.id, advance !== undefined)
    )
      saved = await this.documents.detail(saved.id);
    return { kind: "draft", saved, order };
  }

  private async sendProformaNow(
    orderId: string,
    user: AuthenticatedUser,
    now: Date,
    confirmation?: BillingIssueConfirmation,
    advance?: WebshopProformaAdvance,
    shownGross?: string,
    press?: ProformaPress,
  ): Promise<WebshopOrderDetail> {
    const prepared = await this.prepareProforma(orderId, user, now, advance);
    const { order } = prepared;
    if (prepared.kind === "draft") {
      // a new proforma is made only through the window (a resend needs none): the route's one caller is the page
      if (!confirmation)
        throw new BadRequestException(
          "A díjbekérő kiállítása előtt nyisd meg a megerősítést.",
        );
      /*
        THE AMOUNT THE WINDOW SHOWED IS THE AMOUNT ISSUED (card d31a66a3, 2a; barracuda on #2837): the window's digest covers the
        buyer and the dates, not the lines, and an advance proforma's lines come from what the person typed. So every first send
        carries the amount its window showed, with an advance or without: a window opened for an advance and a send that comes
        without it (a stale tab, a retry) would otherwise issue the whole order's proforma the person never saw. A send with
        another amount, or none, stops here instead of issuing what was not shown.
      */
      if (shownGross === undefined)
        throw new BadRequestException(
          "A díjbekérő összege hiányzik a kiküldésből: nyisd meg újra a megerősítést.",
        );
      if (Number(shownGross) !== Number(prepared.saved.totals.grossAmount))
        throw new ConflictException(
          "A díjbekérő összege nem az, amit a megerősítés mutatott. Nyisd meg újra a megerősítést.",
        );
      // what the window showed is what the proforma carries (the shared issuer re-checks the digest and the dates)
      await this.issuing.issue(
        prepared.saved.id,
        prepared.saved.updatedAt,
        user,
        confirmation,
        now,
        order.email?.trim() || null,
      );
    }
    const proforma = (
      await this.repository.invoices([orderId], "PROFORMA")
    ).get(orderId);
    if (proforma?.status !== "ISSUED")
      throw new ConflictException(
        "A díjbekérő kiállítása nem fejeződött be, ezért nem ment ki. Nézd meg a bizonylatot a Számlázásban.",
      );

    const document = await this.documents.detail(proforma.id);
    const mode = billingEmailModeFor(
      "ISSUED",
      (document.emailStatus ?? null) as BillingEmailStatus | null,
    );
    if (!mode)
      throw new ConflictException(
        "Épp fut a díjbekérő kiküldése; várd meg az eredményét.",
      );
    const letter = await this.emailDrafts.templateDraft(
      orderLanguageOf(order.metadata),
    );
    // the sending service drops a repeated key, and refuses a named mode the document is past (a first send after one went out)
    await this.email.send(
      proforma.id,
      {
        requestId: press?.requestId ?? randomUUID(),
        mode: press?.mode ?? mode,
        to: [order.email!.trim()],
        cc: [],
        bcc: [],
        subject: letter.subject,
        body: letter.body,
        bodyHtml: letter.bodyHtml,
      },
      user,
    );
    return this.orders.detail(orderId, now);
  }

  /** Rendelésenként egyszerre egy kiállítás; a második a sor végén indul. */
  private serial<T>(orderId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.running.get(orderId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.running.set(orderId, next);
    void next
      .catch(() => undefined)
      .finally(() => {
        if (this.running.get(orderId) === next) this.running.delete(orderId);
      });
    return next;
  }

  /**
   * `confirmation` is what the confirmation window showed (card 7ba97e0d, S2): the HTTP route requires it. Without it
   * the invoice is issued as before (the draft's dates, no sending); nothing calls it so today, the parameter keeps the
   * internal call shape of the shared issuer.
   */
  issue(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
    confirmation?: WebshopInvoiceConfirmation,
  ): Promise<WebshopInvoiceIssueResult<WebshopOrderDetail>> {
    return this.serial(orderId, () =>
      this.issueNow(
        (id, by, at) =>
          this.prepareInvoice(id, by, at, confirmation?.paymentMethod),
        orderId,
        user,
        now,
        confirmation,
      ),
    );
  }

  /**
   * THE ADVANCE INVOICE OF AN ADVANCE TRANSFER (card d31a66a3, S2): the same window and issue as the order's invoice, on the
   * draft made from the advance proforma (`prepareAdvance`). The route requires the confirmation.
   */
  issueAdvance(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
    confirmation?: WebshopInvoiceConfirmation,
  ): Promise<WebshopInvoiceIssueResult<WebshopOrderDetail>> {
    return this.serial(orderId, () =>
      this.issueNow(
        (id, by, at) => this.prepareAdvance(id, by, at),
        orderId,
        user,
        now,
        confirmation,
      ),
    );
  }

  /**
   * THE FINAL INVOICE ON THE BALANCE (card d31a66a3, S4): the same window and issue as the order's invoice, on the draft made
   * from the advance invoice with the whole order's lines (`prepareFinal`). The route requires the confirmation.
   */
  issueFinal(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
    confirmation?: WebshopInvoiceConfirmation,
  ): Promise<WebshopInvoiceIssueResult<WebshopOrderDetail>> {
    return this.serial(orderId, () =>
      this.issueNow(
        (id, by, at) => this.prepareFinal(id, by, at),
        orderId,
        user,
        now,
        confirmation,
      ),
    );
  }

  /** The final invoice's confirmation window: the draft the issue makes, saved, and the shared summary of it. */
  finalSummary(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopInvoiceSummary> {
    return this.serial(orderId, async () => {
      const prepared = await this.prepareFinal(orderId, user, now);
      if (prepared.kind === "issued")
        throw new ConflictException(
          "A rendelés végszámlája már ki van állítva.",
        );
      const summary = await this.issuing.summary(prepared.saved.id, now);
      return this.withStockWarnings(
        { ...summary, documentId: prepared.saved.id },
        prepared.order,
      );
    });
  }

  /** The advance invoice's confirmation window: the draft the issue makes, saved, and the shared summary of it. */
  advanceSummary(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopInvoiceSummary> {
    return this.serial(orderId, async () => {
      const prepared = await this.prepareAdvance(orderId, user, now);
      if (prepared.kind === "issued")
        throw new ConflictException(
          "A rendelés előlegszámlája már ki van állítva.",
        );
      const summary = await this.issuing.summary(prepared.saved.id, now);
      return { ...summary, documentId: prepared.saved.id };
    });
  }

  /**
   * THE CONFIRMATION WINDOW'S VALUES FOR THE ORDER'S INVOICE (card 7ba97e0d, S2): the very draft the issue makes (the
   * same refusals, the same customer, the same rules), saved, and the shared summary of it. The issue that follows
   * rebuilds the draft from the order the same way, so an unchanged order gives the same values and the same digest.
   */
  invoiceSummary(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
    paymentMethod?: string | null,
  ): Promise<WebshopInvoiceSummary> {
    return this.serial(orderId, async () => {
      const prepared = await this.prepareInvoice(
        orderId,
        user,
        now,
        paymentMethod,
      );
      if (prepared.kind === "issued")
        throw new ConflictException("A rendelés számlája már ki van állítva.");
      const summary = await this.issuing.summary(prepared.saved.id, now);
      const choices = invoicePaymentMethodChoices(prepared.order);
      return this.withStockWarnings(
        {
          ...summary,
          documentId: prepared.saved.id,
          paymentMethodChoices: choices ? [...choices] : null,
        },
        prepared.order,
      );
    });
  }

  private requireIssuing(): void {
    const mode = this.issuing.issueMode();
    if (mode === "off" || mode === "conflict")
      throw new ConflictException(
        mode === "off"
          ? "A számla kiállítása ezen a szerveren nincs bekapcsolva."
          : "A kiállítás beállítása ellentmondásos: a valódi kiállítás és az álszámlázó egyszerre van bekapcsolva.",
      );
  }

  private async issueNow(
    prepare: (
      orderId: string,
      user: AuthenticatedUser,
      now: Date,
    ) => ReturnType<WebshopOrderInvoiceService["prepareInvoice"]>,
    orderId: string,
    user: AuthenticatedUser,
    now: Date,
    confirmation?: WebshopInvoiceConfirmation,
  ): Promise<WebshopInvoiceIssueResult<WebshopOrderDetail>> {
    const prepared = await prepare(orderId, user, now);
    if (prepared.kind === "issued")
      return { order: await this.orders.detail(orderId, now), mail: null };
    const { saved, order } = prepared;
    // the address the window showed (`buyerEmail`, inside the digest the issue checks): read before the issue
    const sendTo = confirmation?.send
      ? (await this.issuing.summary(saved.id, now)).buyerEmail
      : null;
    if (confirmation?.send && !sendTo)
      throw new ConflictException(
        "A partnernek nincs e-mail címe, ezért a számla nem küldhető ki: add meg a partnernél, vagy ne küldd ki.",
      );
    await this.issuing.issue(
      saved.id,
      saved.updatedAt,
      user,
      confirmation,
      now,
    );
    /*
      "ELKÜLDÖM E-MAILBEN" (Balázs 2026-11-11 11:20): the issued invoice goes to the address the window showed, with
      the Levelezés template, the way the proforma goes out. THE INVOICE IS ISSUED ALREADY: whatever the sending does
      (a closed mail gate, a provider error, a send already running) is reported next to the fresh order, never as a
      failed issue (barracuda on #2419: a failed request would offer "Számla kiállítása" again on an issued invoice).
    */
    const mail = sendTo
      ? await this.sendIssued(saved.id, sendTo, order, user)
      : null;
    return { order: await this.orders.detail(orderId, now), mail };
  }

  private async sendIssued(
    documentId: string,
    to: string,
    order: MedusaOrderDetailRow,
    user: AuthenticatedUser,
  ): Promise<NonNullable<WebshopInvoiceIssueResult<unknown>["mail"]>> {
    try {
      const document = await this.documents.detail(documentId);
      const mode = billingEmailModeFor(
        "ISSUED",
        (document.emailStatus ?? null) as BillingEmailStatus | null,
      );
      if (!mode)
        return {
          to,
          sent: false,
          error:
            "A számla kiküldése épp fut; várd meg az eredményét a bizonylatnál.",
        };
      const letter = await this.emailDrafts.templateDraft(
        orderLanguageOf(order.metadata),
        "WEBSHOP_ORDER",
      );
      await this.email.send(
        documentId,
        {
          requestId: randomUUID(),
          mode,
          to: [to],
          cc: [],
          bcc: [],
          subject: letter.subject,
          body: letter.body,
          bodyHtml: letter.bodyHtml,
        },
        user,
      );
      return { to, sent: true };
    } catch (error) {
      return {
        to,
        sent: false,
        error:
          error instanceof Error && error.message
            ? error.message
            : "A levél nem ment ki.",
        ...(isUnansweredLetter(error) ? { unanswered: true as const } : {}),
      };
    }
  }

  /**
   * The order's invoice draft, made and saved exactly as the issue needs it: the refusals, the customer (made if
   * missing), the buyer check, the draft rules. "issued" when the order already has its invoice.
   */
  private async prepareInvoice(
    orderId: string,
    user: AuthenticatedUser,
    now: Date,
    /** The window's pick of the payment method (a pay-at-store order); anything the order does not offer is refused. */
    paymentMethod?: string | null,
  ): Promise<
    | { kind: "issued" }
    | {
        kind: "draft";
        saved: BillingDocumentDetail;
        order: MedusaOrderDetailRow;
      }
  > {
    this.requireIssuing();

    // a gift card sale's document is an advance invoice on the order's invoice id (S5): it is this order's invoice too
    const existing =
      (await this.repository.invoices([orderId])).get(orderId) ??
      (await this.repository.giftCardSaleInvoices([orderId])).get(orderId);
    if (existing?.status === "ISSUED") return { kind: "issued" };
    if (existing?.status === "ISSUING")
      throw new ConflictException(
        "Ennek a rendelésnek a számlája már kiállítás alatt van, és ellenőrzésre vár: nézd meg a Számlázz.hu-n, mielőtt újra próbálod.",
      );
    if (existing?.status === "ISSUE_FAILED")
      throw new ConflictException(
        "A rendelés számlájának kiállítása elutasítva maradt. Nyisd meg a bizonylatot a Számlázásban, ott látod az okát.",
      );

    // after a storno the order is invoiced again, on a new document (card 24a40d20)
    const cancelled = existing
      ? undefined
      : (await this.repository.cancelledInvoices([orderId])).get(orderId);
    if (cancelled) await this.requireRestored(orderId);

    const { order, status } = await this.orders.source(orderId);
    // canceled in the shop's admin, whatever the business status says (card cc4a8ccb)
    if (order.status === "canceled")
      throw new ConflictException(
        cancelledOrderRefusal("canceled", "számla nem állítható ki"),
      );
    const refusal = invoiceRefusal(statusOf(status?.status));
    if (refusal) throw new ConflictException(refusal);
    // a gift card's sale document is the order's one document (S5): a second one is not made here
    if (cancelled && giftCardSaleOf(order) !== "none")
      throw new ConflictException(
        "Az ajándékkártya eladásának bizonylatát sztornózták: új bizonylat innen nem állítható ki, ezt kézzel kell rendezni.",
      );
    // the payment method pick (a pay-at-store order) is refused before any partner or draft is made
    if (
      paymentMethod &&
      !invoicePaymentMethodChoices(order)?.includes(paymentMethod)
    )
      throw new BadRequestException(
        invoicePaymentMethodChoices(order)
          ? `A(z) „${paymentMethod}” fizetési mód ennél a rendelésnél nem választható.`
          : "Ennél a rendelésnél a számla fizetési módja a rendelésé, nem választható.",
      );
    const paid =
      orderPaymentProviderId(
        primaryPaymentCollection(order.payment_collections),
      ) === BANK_TRANSFER_PROVIDER_ID &&
      // nothing left to pay: no transfer is waited for. A recorded transfer is money that came in, and keeps the transfer's rules
      !(
        nothingToPayOf(order) &&
        !(await this.repository.transferReceipts([orderId])).has(orderId)
      )
        ? await this.paidTransfer(orderId, "whole")
        : null;
    // a gift card is sold for a bank card only (Balázs, 2026-12-12 17:36 UTC): a transfer's invoice rules do not know its advance
    if (paid && giftCardSaleOf(order) !== "none")
      throw new ConflictException(
        "Ajándékkártyát csak bankkártyával lehet venni: ennek az utalásos rendelésnek a számlája nem állítható ki, nézd meg, hogyan jött létre.",
      );

    /*
      A NAV ÁLTAL ISMERETLEN VAGY HIBÁS ALAKÚ ADÓSZÁMRA NEM ÁLLÍTUNK KI SZÁMLÁT (kártya c977aed2, P2). A vevő létrehozása ELŐTT áll: egy hibás adószámmal ne maradjon utána OS-partner. A kirakat pénztára a céges vásárlás adószámát
      a formátum és az ellenőrző számjegy szerint őrzi; hogy a cég LÉTEZIK-e, itt dől el, a kiállítás előtt. Csak a NAV egyértelmű
      "nincs ilyen" válasza állít meg: ha a NAV nem érhető el, a számla nem akad el rajta.
    */
    const taxRefusal = taxCheckRefusal(await this.taxCheck.check(order));
    if (taxRefusal) throw new ConflictException(taxRefusal);

    const customerId = await this.customerFor(order, user);
    const buyer = await this.filledBuyer(order, customerId, user);
    const mismatch = buyerMismatch(order, buyer);
    if (mismatch) throw new ConflictException(mismatch);
    const draft = invoiceDraftOf(order, {
      customerId,
      now,
      loyaltyShape: loyaltyInvoiceShapeOf(),
      giftCardShape: GIFT_CARD_INVOICE_SHAPE,
      giftCardDeductions: await this.giftCardDeductions(order),
      ...(paid ? { paidOn: paid.receivedOn } : {}),
      ...(paymentMethod ? { paymentMethod } : {}),
      ...(await this.stockProductsOf(order)),
      ...(await this.unitsOf(order)),
    });
    if (!draft.ok) throw new UnprocessableEntityException(draft.message);

    let saved: BillingDocumentDetail = existing
      ? await this.documents.update(
          existing.id,
          this.dto({
            ...draft.draft,
            id: undefined,
            expectedUpdatedAt: (await this.documents.detail(existing.id))
              .updatedAt,
          }),
        )
      : await this.documents.create(
          this.dto(
            cancelled
              ? {
                  ...draft.draft,
                  id: await this.repository.nextInvoiceDraftId(orderId),
                }
              : draft.draft,
          ),
          user,
        );
    if (paid) {
      // the invoice names the proforma it settles; a write moves `updatedAt`, so the issue goes on with the fresh draft
      if (await this.repository.linkInvoiceProforma(saved.id, paid.proformaId))
        saved = await this.documents.detail(saved.id);
      requireTransferGross(saved, paid, "A számla");
    }
    return { kind: "draft", saved, order };
  }

  private async cancelledSale(orderId: string) {
    const row = (await this.repository.cancelledInvoices([orderId])).get(
      orderId,
    );
    return row ? { ...row, status: "ISSUED" as const } : undefined;
  }

  /**
   * A CANCELLED INVOICE'S STOCK AND SHOP RESERVATION COME BACK BEFORE THE NEXT INVOICE TAKES THEM AGAIN. Settling a new
   * invoice while the old one's restore is still owed finds nothing reserved, and the late restore then puts the
   * reservation back under goods already invoiced.
   */
  private async requireRestored(orderId: string): Promise<void> {
    const since = webshopStockSettleSince();
    if (!since) return;
    const pending = await this.repository.pendingInvoiceStock({
      since,
      orderIds: [orderId],
      limit: 50,
    });
    if (pending.some((entry) => entry.missing === "restore"))
      throw new ConflictException(
        "A sztornózott számla készlete és a webshop foglalása még nincs visszaállítva, ezért új számla most nem készül. A rendszer újra megpróbálja: próbáld néhány perc múlva.",
      );
  }

  /**
   * THE ADVANCE INVOICE DRAFT (card d31a66a3, S2). Made from the advance proforma the recorded transfer paid, through the
   * billing's own `advanceFromProforma` (one per proforma, linked to it, so Számlázz.hu gets its number), fulfilled and due on
   * the day the advance came in, and its gross must be the advance to the fillér. The same three gates as the invoice's,
   * turned the other way: no transfer, a WHOLE transfer (that is the order's invoice), or a foreign Számlázz.hu invoice stops it.
   * Not tied to the order's confirmation: an advance is invoiced when it comes in.
   */
  private async prepareAdvance(
    orderId: string,
    user: AuthenticatedUser,
    _now: Date,
  ): Promise<
    | { kind: "issued" }
    | {
        kind: "draft";
        saved: BillingDocumentDetail;
        order: MedusaOrderDetailRow;
      }
  > {
    this.requireIssuing();
    const existing = (
      await this.repository.invoices([orderId], "ADVANCE_INVOICE")
    ).get(orderId);
    if (existing?.status === "ISSUED") return { kind: "issued" };
    if (existing?.status === "ISSUING")
      throw new ConflictException(
        "A rendelés előlegszámlája már kiállítás alatt van, és ellenőrzésre vár: nézd meg a Számlázz.hu-n, mielőtt újra próbálod.",
      );
    if (existing?.status === "ISSUE_FAILED")
      throw new ConflictException(
        "A rendelés előlegszámlájának kiállítása elutasítva maradt. Nyisd meg a bizonylatot a Számlázásban, ott látod az okát.",
      );

    const { order, status } = await this.orders.source(orderId);
    const cancelled = cancelledOrderOf(order, status?.status);
    if (cancelled)
      throw new ConflictException(
        cancelledOrderRefusal(cancelled, "előlegszámla nem állítható ki"),
      );
    const refusal = proformaRefusal(statusOf(status?.status));
    if (refusal) throw new ConflictException(refusal);
    if (
      orderPaymentProviderId(
        primaryPaymentCollection(order.payment_collections),
      ) !== BANK_TRANSFER_PROVIDER_ID
    )
      throw new ConflictException(
        "Előlegszámla csak előre utalásos rendeléshez állítható ki.",
      );
    const paid = await this.paidTransfer(orderId, "advance");
    const made = await this.documents.advanceFromProforma(
      paid.proformaId,
      user,
    );
    // a concurrent issue from the billing editor: the order page then shows it
    if (made.status === "ISSUED") return { kind: "issued" };
    if (made.status !== "DRAFT")
      throw new ConflictException(
        "A rendelés előlegszámlája kiállítás alatt van vagy elutasítva maradt: nézd meg a Számlázásban.",
      );
    const saved = (await this.repository.setDraftDays(made.id, paid.receivedOn))
      ? await this.documents.detail(made.id)
      : made;
    requireTransferGross(saved, paid, "Az előlegszámla");
    return { kind: "draft", saved, order };
  }

  /**
   * THE FINAL INVOICE DRAFT (card d31a66a3, S4). After an advance and its advance invoice, once the balance came in (S3): the
   * billing's own `finalFromAdvance` (one per advance invoice, deducting it), with the WHOLE order's lines as its invoice would
   * carry them (`invoiceDraftOf`; the advance proforma's single line would leave nothing to pay), fulfilled and due on the
   * balance's day, and going out paid. What it leaves to pay must be the balance to the fillér (acrobot 62375: otherwise it
   * stops, naming both amounts; the customer has paid already). The gates: an advance transfer (not a whole one), its issued
   * advance invoice, the recorded balance, and no foreign Számlázz.hu invoice (`paidTransfer`).
   */
  private async prepareFinal(
    orderId: string,
    user: AuthenticatedUser,
    now: Date,
  ): Promise<
    | { kind: "issued" }
    | {
        kind: "draft";
        saved: BillingDocumentDetail;
        order: MedusaOrderDetailRow;
      }
  > {
    this.requireIssuing();
    const existing = (
      await this.repository.invoices([orderId], "FINAL_INVOICE")
    ).get(orderId);
    if (existing?.status === "ISSUED") return { kind: "issued" };
    if (existing?.status === "ISSUING")
      throw new ConflictException(
        "A rendelés végszámlája már kiállítás alatt van, és ellenőrzésre vár: nézd meg a Számlázz.hu-n, mielőtt újra próbálod.",
      );
    if (existing?.status === "ISSUE_FAILED")
      throw new ConflictException(
        "A rendelés végszámlájának kiállítása elutasítva maradt. Nyisd meg a bizonylatot a Számlázásban, ott látod az okát.",
      );
    if (
      !existing &&
      (await this.repository.cancelledInvoices([orderId])).has(orderId)
    )
      await this.requireRestored(orderId);

    const { order, status } = await this.orders.source(orderId);
    // a cancelled order gets no final invoice (barracuda N3a), before the status rule, which knows only the unsuccessful close
    const cancelled = cancelledOrderOf(order, status?.status);
    if (cancelled)
      throw new ConflictException(
        cancelledOrderRefusal(cancelled, "végszámla nem állítható ki"),
      );
    const refusal = invoiceRefusal(statusOf(status?.status));
    if (refusal) throw new ConflictException(refusal);
    if (
      orderPaymentProviderId(
        primaryPaymentCollection(order.payment_collections),
      ) !== BANK_TRANSFER_PROVIDER_ID
    )
      throw new ConflictException(
        "Végszámla a hátralékra csak előre utalásos rendeléshez állítható ki.",
      );
    await this.paidTransfer(orderId, "advance");
    const balance = (await this.repository.balanceReceipts([orderId])).get(
      orderId,
    );
    if (!balance)
      throw new ConflictException(
        "A végszámla a hátralék beérkezése után állítható ki: előbb rögzítsd a hátralékot (Hátralék beérkezett).",
      );
    const advanceInvoice = (
      await this.repository.invoices([orderId], "ADVANCE_INVOICE")
    ).get(orderId);
    if (advanceInvoice?.status !== "ISSUED")
      throw new ConflictException(
        "A végszámla az előlegszámlát vonja le: előbb állítsd ki az előlegszámlát.",
      );

    const advance = await this.documents.detail(advanceInvoice.id);
    if (!advance.customer)
      throw new ConflictException("Az előlegszámlának nincs partnere.");
    const draft = invoiceDraftOf(order, {
      customerId: advance.customer.id,
      now,
      loyaltyShape: loyaltyInvoiceShapeOf(),
      giftCardShape: GIFT_CARD_INVOICE_SHAPE,
      giftCardDeductions: await this.giftCardDeductions(order),
      paidOn: balance.receivedOn,
      ...(await this.stockProductsOf(order)),
      ...(await this.unitsOf(order)),
    });
    if (!draft.ok) throw new UnprocessableEntityException(draft.message);
    let made = await this.documents.finalFromAdvance(advanceInvoice.id, user, {
      lines: draft.draft.lines,
    });
    if (made.status === "ISSUED") return { kind: "issued" };
    if (made.status !== "DRAFT")
      throw new ConflictException(
        "A rendelés végszámlája kiállítás alatt van vagy elutasítva maradt: nézd meg a Számlázásban.",
      );
    // `finalFromAdvance` returns an existing draft as it is: its lines are rewritten from the order, so a draft made
    // before the lines named products, or before a line was swapped, takes the right stock (card 24a40d20)
    if (webshopStockSettleEnabled() && existing?.id === made.id)
      made = await this.documents.update(
        made.id,
        this.dto({
          ...draft.draft,
          id: undefined,
          documentType: "FINAL_INVOICE",
          invoiceFormat: made.invoiceFormat,
          expectedUpdatedAt: made.updatedAt,
        }),
      );
    const saved = (await this.repository.setDraftDays(
      made.id,
      balance.receivedOn,
    ))
      ? await this.documents.detail(made.id)
      : made;
    const mismatch = finalBalanceMismatch(
      saved.totals.grossAmount,
      advance.totals.grossAmount,
      saved.currency,
      {
        amount: new Prisma.Decimal(balance.amount),
        currency: balance.currency,
      },
    );
    if (mismatch) throw new ConflictException(mismatch);
    // the advance rate by rate on the final invoice (barracuda N3b), here too, so the window says it before the issue
    const uncovered = advanceRateUncovered(
      grossByVatRate(advance.lines, advance.currency),
      grossByVatRate(saved.lines, saved.currency),
      saved.currency,
    );
    if (uncovered) throw new ConflictException(uncovered);
    return { kind: "draft", saved, order };
  }

  /**
   * ELŐRE UTALÁSNÁL AZ OS ÁLLÍTJA KI A SZÁMLÁT, A BEÉRKEZÉS UTÁN (kártya d31a66a3, S1; acrobot 61615). A Számlázz.hu
   * „Díjbekérő automatikus számlázása” (Autokassza) KI van kapcsolva (emlék 2954, 2955), tehát a kifizetett díjbekérőből
   * nem készül magától számla: eddig az OS 409-cel elutasított, és így senki nem számlázott.
   *
   * Három kapu, a vevő és a vázlat ELŐTT, hogy egy elutasításnál ne maradjon utána semmi:
   * - beérkezés nélkül nincs számla (a pénz még nincs itt);
   * - előleg-díjbekérő beérkezésére nem a teljes számla jár, hanem előleg- és végszámla (S2, S4);
   * - ha a Számlázz.hu-n már van NEM az OS által kiállított számla ehhez a rendeléshez (az Autokassza visszakapcsolva, vagy
   *   kézzel kiállítva), a kiállítás megáll a számával: két számla ugyanarra a pénzre sztornót jelent.
   */
  private async paidTransfer(
    orderId: string,
    kind: "whole" | "advance",
  ): Promise<{
    receivedOn: string;
    amount: string;
    currency: string;
    proformaId: string;
  }> {
    const receipt = (await this.repository.transferReceipts([orderId])).get(
      orderId,
    );
    if (!receipt)
      throw new ConflictException(
        kind === "whole"
          ? "Előre utalásnál a számla az utalás beérkezése után állítható ki: előbb rögzítsd a beérkezést."
          : "Az előlegszámla az előleg beérkezése után állítható ki: előbb rögzítsd a beérkezést.",
      );
    // the whole transfer is invoiced by the order's invoice (S1), an advance one by the advance invoice (S2): never crosswise
    if (kind === "whole" && receipt.advance)
      throw new ConflictException(
        "Erre a rendelésre előleg érkezett: az előlegre előlegszámla jár (Előlegszámla kiállítása), a hátralékra később végszámla, nem egy teljes számla.",
      );
    if (kind === "advance" && !receipt.advance)
      throw new ConflictException(
        "Erre a rendelésre a teljes összeg érkezett: a rendelés számlája jár, nem előlegszámla.",
      );
    const proforma = await this.repository.transferReceiptProforma(orderId);
    if (!proforma?.number)
      throw new ConflictException(
        "A beérkezéshez rögzített díjbekérő nem található, vagy nincs száma, ezért a számla nem köthető hozzá.",
      );
    const foreign = await this.repository.foreignFeedInvoices(orderId, {
      number: proforma.number,
      reference: proforma.reference,
      issuedOn: proforma.issuedOn,
    });
    if (foreign.length)
      throw new ConflictException(
        `A Számlázz.hu-n már van számla ehhez a rendeléshez, amit nem az OS állított ki (${foreign.join(", ")}). Az OS nem állít ki mellé másikat: nézd meg a Számlázásban, ez-e a rendelés számlája.`,
      );
    return {
      receivedOn: receipt.receivedOn,
      amount: receipt.amount,
      currency: receipt.currency,
      proformaId: proforma.id,
    };
  }

  /**
   * A SZÁLLÍTÓLEVÉL (Balázs döntése, 2026-10-06; kártya 0a14f739 C/1): a
   * Számlázz.hu szállítólevele, ugyanazon a kiállításon át, mint a számla.
   * Csak kiállított számla után: a sorrend előbb számla, utána címke, és a
   * szállítólevél a számla tételeit viszi. Készletet nem mozgat (csak a
   * számla mozgat), e-mailt nem küld (a típusnak nincs kiküldése).
   *
   * Ugyanabban a rendelésenkénti sorban fut, mint a számla, így egy épp
   * kiállítás alatt álló számla mellé nem indul.
   */
  issueDeliveryNote(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    return this.serial(orderId, () =>
      this.issueDeliveryNoteNow(orderId, user, now),
    );
  }

  private async issueDeliveryNoteNow(
    orderId: string,
    user: AuthenticatedUser,
    now: Date,
  ): Promise<WebshopOrderDetail> {
    this.requireIssuing();

    const existing = (
      await this.repository.invoices([orderId], "DELIVERY_NOTE")
    ).get(orderId);
    if (existing?.status === "ISSUED") return this.orders.detail(orderId, now);
    // nothing leaves for an order that is over (card cc4a8ccb)
    const { order, status } = await this.orders.source(orderId);
    const calledOff = cancelledOrderOf(order, status?.status);
    if (calledOff)
      throw new ConflictException(
        cancelledOrderRefusal(calledOff, "szállítólevél nem állítható ki"),
      );
    if (existing?.status === "ISSUING")
      throw new ConflictException(
        "Ennek a rendelésnek a szállítólevele már kiállítás alatt van, és ellenőrzésre vár: nézd meg a Számlázz.hu-n, mielőtt újra próbálod.",
      );
    if (existing?.status === "ISSUE_FAILED")
      throw new ConflictException(
        "A rendelés szállítólevelének kiállítása elutasítva maradt. Nyisd meg a bizonylatot a Számlázásban, ott látod az okát.",
      );

    // the delivery note follows the order's invoice, or after an advance its issued final invoice (S4)
    const invoice = (await this.repository.settlingInvoices([orderId])).get(
      orderId,
    );
    if (invoice?.status !== "ISSUED")
      throw new ConflictException(
        "A szállítólevél a kiállított számla tételeiből készül: előbb állítsd ki a számlát.",
      );
    const draft = deliveryNoteDraftOf(
      orderId,
      await this.documents.detail(invoice.id),
    );
    if (!draft.ok) throw new UnprocessableEntityException(draft.message);

    const saved: BillingDocumentDetail = existing
      ? await this.documents.update(
          existing.id,
          this.dto({
            ...draft.draft,
            id: undefined,
            expectedUpdatedAt: (await this.documents.detail(existing.id))
              .updatedAt,
          }),
        )
      : await this.documents.create(this.dto(draft.draft), user);
    await this.issuing.issue(saved.id, saved.updatedAt, user);
    return this.orders.detail(orderId, now);
  }

  /** A vázlat a számlázás DTO-ja: ugyanazt a normalizálást kapja, mint a felületről jövő. */
  /**
   * THE SOLD CARDS BEHIND THE ORDER'S GIFT CARD CREDITS (card fc2b3d19, S5), by credit line id: the card from the shop (the credit
   * line's `reference_id`), and the sale's issued document from the OS (the card's `order_id`). A card issued from the OS (no
   * sale) is `null`: its line stays the 0% payment. A credit with no card id is left out, and the draft refuses it by name.
   * Stops, naming the card, when the sale's document is not issued or was cancelled: there is nothing yet to take off.
   */
  private async giftCardDeductions(
    order: MedusaOrderDetailRow,
  ): Promise<Map<string, GiftCardDeduction | null>> {
    const result = new Map<string, GiftCardDeduction | null>();
    const lines = (order.credit_lines ?? []).filter(
      (line) =>
        line.reference === GIFT_CARD_CREDIT_REFERENCE && line.reference_id,
    );
    if (!lines.length) return result;
    const client = await this.giftCards();
    for (const line of lines) {
      let card: Awaited<ReturnType<typeof client.get>>;
      try {
        card = await client.get(line.reference_id!);
      } catch {
        throw new ServiceUnavailableException(
          "A rendelésen beváltott ajándékkártya nem olvasható a webshopból, ezért a számla most nem készül el: próbáld újra.",
        );
      }
      if (card.source !== "sale" || !card.order_id) {
        result.set(line.id, null);
        continue;
      }
      const sale =
        (await this.repository.giftCardSaleInvoices([card.order_id])).get(
          card.order_id,
        ) ??
        (await this.repository.invoices([card.order_id])).get(card.order_id) ??
        // a cancelled sale document: named as cancelled below, not as never issued
        (await this.cancelledSale(card.order_id));
      const name = `Az ajándékkártya (…${card.code_last4})`;
      if (sale?.status !== "ISSUED" || !sale.number)
        throw new ConflictException(
          `${name} eladásának bizonylata még nincs kiállítva, ezért a beváltás nem vonható le: előbb a kártyát vásárló rendelés bizonylatát állítsd ki.`,
        );
      const document = await this.documents.detail(sale.id);
      if (document.cancellation)
        throw new ConflictException(
          `${name} eladásának bizonylatát (${sale.number}) sztornózták, ezért a beváltás nem vonható le: ezt kézzel kell rendezni.`,
        );
      const rates = [
        ...new Set(document.lines.map((row) => Number(row.vatRatePercent))),
      ];
      if (rates.length !== 1)
        throw new ConflictException(
          `${name} eladásának bizonylatán (${sale.number}) nem egy ÁFA-kulcs áll, ezért a levonás kulcsa nem állapítható meg.`,
        );
      result.set(line.id, {
        documentNumber: sale.number,
        rate: rates[0]!,
        saleGross: Number(document.totals.grossAmount),
        redeemedTotal:
          Math.round((card.initial_amount - card.balance) * 100) / 100,
        last4: card.code_last4,
      });
    }
    return result;
  }

  /** The OS product of each goods line, only with `WEBSHOP_STOCK_SETTLE` on: otherwise no line names a product. */
  private async stockProductsOf(order: MedusaOrderDetailRow) {
    if (!webshopStockSettleEnabled()) return {};
    return {
      stockProducts: await this.repository.webshopStockProducts(
        goodsOf(order).flatMap((line) => line.sku ?? []),
      ),
    };
  }

  /** The goods' OS units, whatever the stock switch says: the line's unit is not a stock movement (card 243c26b7). */
  private async unitsOf(order: MedusaOrderDetailRow) {
    return {
      units: await this.repository.unitsBySku(
        goodsOf(order).flatMap((line) => line.sku ?? []),
      ),
    };
  }

  /** The window says which goods the invoice will not take from stock. */
  private async withStockWarnings(
    summary: WebshopInvoiceSummary,
    order: MedusaOrderDetailRow,
  ): Promise<WebshopInvoiceSummary> {
    if (!webshopStockSettleEnabled()) return summary;
    const cancelled = (await this.repository.cancelledInvoices([order.id])).get(
      order.id,
    );
    const warnings = [
      ...(cancelled?.feedOnly
        ? [siteStornoStockWarning(cancelled.number)]
        : []),
      ...(await this.repository.webshopStockWarnings(goodsOf(order))),
    ];
    if (!warnings.length) return summary;
    return {
      ...summary,
      stockWarnings: [...(summary.stockWarnings ?? []), ...warnings],
    };
  }

  private dto(draft: BillingDocumentDraftInput): BillingDocumentDraftDto {
    return draft as BillingDocumentDraftDto;
  }

  /**
   * A VEVŐ OS-PARTNERE (acrobot 4. döntése). Sorrend: a webshop-kötés; ha
   * nincs, az aktív partner ugyanezzel az e-mail címmel (pontosan egy); ha
   * nincs, új partner a számlázási címből. Több azonos e-mailes partnernél nem
   * választunk helyettük: a számla vevője jogi adat.
   */
  private async customerFor(
    order: MedusaOrderDetailRow,
    user: AuthenticatedUser,
  ): Promise<string> {
    const key = customerKeyOf(order);
    if (!key)
      throw new ConflictException(
        "A rendelésen nincs vevő-azonosító és e-mail cím, ezért a számla nem állítható ki.",
      );
    // (1) a rendelés kulcsa már kötött egy vevőhöz
    const linked = await this.repository.customerByKey(key);
    const taxKey = orderTaxKeyOf(order);
    if (linked && !taxKey) return linked;
    /*
      (1b) A CÉGES RENDELÉS SZÁMLÁJA A RENDELÉS CÉGÉÉ, NEM A VEVŐ SAJÁT PARTNERÉÉ (Balázs 2026-12-17 10:53 UTC, acrobot 75970): egy belépett
      vevő céges rendelésének kulcsa a magán-partneréhez volt kötve, és a számla oda ment volna (a kiállítást csak az eltérés-ellenőrzés
      állította meg). Ha a rendelésen adószám áll, a kulcs szerinti partner csak akkor marad, ha ugyanaz az adószáma; különben az
      adószám dönt (2), a kulcs a magán-partneren marad, és nem kötjük át.
    */
    if (linked && taxKey) {
      const sameTax = (await this.repository.customersByTaxKey(taxKey)).some(
        (match) => match.id === linked,
      );
      if (sameTax) return linked;
    }

    /*
      (2) A CÉGET AZ ADÓSZÁM AZONOSÍTJA, NEM AZ E-MAIL (kártya c499739d, Balázs 2026-11-11 10:54 UTC, joggal): egy webshopos céges
      rendelés egy másik e-mail cím miatt új vevő-sort hozott létre, holott az adószám egyértelműen megmondja, melyik cég. Ahol a
      rendelésen van adószám, az adószám kulcsa (magyar: az első nyolc számjegy; közösségi: országkóddal) dönt: egy találat az a vevő,
      TÖBB találat nem készül el számla (a vevők összevonása dönt, nem mi), nincs találat: új vevő, az e-mail NEM számít.
    */
    if (taxKey) {
      const allByTax = await this.repository.customersByTaxKey(taxKey);
      /*
        A TÜKÖR NYER (barracuda, #2405 review; a döntés üzleti, acrobot dönt): ugyanaz a cég rendszerint KÉT soron áll (a régi vevő-sor
        és a Partnerek tükre, mérve az Állatkertnél), és a számlázás a TÜKRÖT tekinti a jó vevőnek (`customers.repository.ts`: "the
        mirror IS the right buyer"). Ha a találatok között PONTOSAN EGY partner-tükör van, az az a vevő; több tükör, vagy tükör nélküli
        több sor: nincs eldöntve, és a számla nem készül el.
      */
      const mirrors = allByTax.filter((match) => match.partnerMirror);
      const byTax =
        allByTax.length > 1 && mirrors.length === 1 ? mirrors : allByTax;
      if (byTax.length > 1)
        throw new ConflictException(
          `Az OS-ben több partner is ezzel az adószámmal áll (${byTax
            .map((match) => match.displayName)
            .join(
              ", ",
            )}). Vond össze vagy archiváld a fölöslegeset, utána állítsd ki a számlát.`,
        );
      const found = byTax[0];
      // the key stays where it is (1b): a company partner found by the tax number is not linked to a key another partner holds
      if (found)
        return found.linked || linked
          ? found.id
          : this.repository.linkCustomer(found.id, key);
      return this.newCustomer(order, user, linked ? null : key);
    }

    // (3) adószám NÉLKÜL (magánszemély): az e-mail cím, mint eddig
    const email = order.email?.trim();
    const matches = email ? await this.repository.customersByEmail(email) : [];
    if (matches.length > 1)
      throw new ConflictException(
        `Az OS-ben több partner is ezzel az e-mail címmel áll (${matches
          .map((match) => match.displayName)
          .join(
            ", ",
          )}). Vond össze vagy archiváld a fölöslegeset, utána állítsd ki a számlát.`,
      );
    const match = matches[0];
    if (match)
      return match.linked
        ? match.id
        : this.repository.linkCustomer(match.id, key);

    // (4) új vevő csak, ha egyik sem
    return this.newCustomer(order, user, key);
  }

  /**
   * A partner számlázási adatai, az üres mezők a rendelésből kitöltve (75969, 75970; `missingBuyerFill`): az üres partner-mező hiányzó
   * adat, nem eltérés. Ami a partneren más értékkel áll, azt nem írja felül: az eltérés marad, és a dolgozó dönt.
   */
  private async filledBuyer(
    order: MedusaOrderDetailRow,
    customerId: string,
    user: AuthenticatedUser,
  ) {
    const buyer = await this.repository.customerBuyer(customerId);
    if (!buyer)
      throw new ConflictException("A rendelés OS-partnere nem található.");
    const fill = missingBuyerFill(order, buyer);
    if (!fill) return buyer;
    await this.repository.fillCustomerBuyer(customerId, fill, {
      orderId: order.id,
      userId: user.id,
    });
    return (await this.repository.customerBuyer(customerId)) ?? buyer;
  }

  /**
   * "PARTNER FRISSÍTÉSE A RENDELÉS ADATAIVAL" (75969): a kiállítás ablakából, egy valódi eltérésnél. Ugyanaz a partner, amit a kiállítás
   * választana (`customerFor`), és a rendelés számlázási adatai rá kerülnek. A válasz a friss összegző-hiba nélküli állapotot nem
   * ígéri: az ablak utána újra kéri az összegzőt.
   */
  async syncBuyer(
    orderId: string,
    user: AuthenticatedUser,
  ): Promise<{ customerId: string }> {
    return this.serial(orderId, async () => {
      const { order } = await this.orders.source(orderId);
      const wanted = newCustomerOf(order);
      if (!wanted.ok) throw new ConflictException(wanted.message);
      const customerId = await this.customerFor(order, user);
      /*
        MAGÁNSZEMÉLY RENDELÉSE CÉGADATOS PARTNEREN (barracuda 75994): az e-mail alapján talált partner egy cég (adószám vagy cégnév
        áll rajta). Átírva egy gombnyomás vinné el a cég adószámát, és a név-eltérés a cégnév miatt meg is maradna. Ehelyett a rendelés
        saját magánszemély-partnert kap a rendelés adataiból, és a kulcsa oda kerül; a cég változatlan.
      */
      const key = customerKeyOf(order);
      if (
        wanted.customer.type === "PERSON" &&
        key &&
        (await this.repository.customerHasCompanyData(customerId))
      ) {
        // the new partner and its key in ONE transaction: a failed move leaves no key-less partner behind (barracuda 76076)
        const created = await this.customers.create(
          wanted.customer as CreateCustomerDto,
          user.id,
          (tx, newId) =>
            this.repository.moveCustomerKey(
              key,
              customerId,
              newId,
              { orderId, userId: user.id },
              tx,
            ),
        );
        return { customerId: created.id };
      }
      const { addresses, ...customer } = wanted.customer;
      const { type: _type, isDefault: _isDefault, ...address } = addresses[0]!;
      await this.repository.syncCustomerBuyer(
        customerId,
        { ...customer, address },
        { orderId, userId: user.id },
      );
      return { customerId };
    });
  }

  private async newCustomer(
    order: MedusaOrderDetailRow,
    user: AuthenticatedUser,
    /** null: the key is another partner's (1b), the new company partner is not linked */
    key: string | null,
  ): Promise<string> {
    const wanted = newCustomerOf(order);
    if (!wanted.ok) throw new ConflictException(wanted.message);
    const created = await this.customers.create(
      wanted.customer as CreateCustomerDto,
      user.id,
    );
    return key ? this.repository.linkCustomer(created.id, key) : created.id;
  }
}
