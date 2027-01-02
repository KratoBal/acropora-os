import { randomUUID } from "node:crypto";

import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import {
  billingEmailModeFor,
  BILLING_MAIL_NOT_SENT,
  BILLING_MAIL_OUTCOME_UNKNOWN,
  type AuthenticatedUser,
  type BillingEmailStatus,
  type UserRole,
} from "@acropora/types";

import { BillingDocumentEmailDraftService } from "../../billing/billing-document-email-draft.service.js";
import { BillingDocumentEmailService } from "../../billing/billing-document-email.service.js";
import { IpRateLimiter } from "../../common/ip-rate-limit.js";
import {
  medusaClientFromEnvironment,
  type MedusaAdminClient,
} from "../medusa/medusa-admin.client.js";
import { MedusaCredentialProvider } from "../medusa/medusa-credential.provider.js";
import {
  WEBSHOP_INVOICE_ENVIRONMENT,
  webshopInvoiceMailEnabled,
  webshopInvoiceSecret,
} from "./webshop-invoice.config.js";
import { WebshopInvoiceMailRepository } from "./webshop-invoice-mail.repository.js";
import { WebshopInvoiceRepository } from "./webshop-invoice.repository.js";
import { guestInvoicesOf } from "./webshop-invoice.rules.js";
import { verifyMailRequest } from "./webshop-invoice.token.js";

/** The user the customer's own send is written under (migration `webshop_invoice_mail`). */
export const GUEST_INVOICE_ACTOR_ID = "system-guest-invoice";

/**
 * All orders together: the same mail sender carries the company's other letters. It counts requests, not letters, and starts from
 * zero when the API restarts.
 */
const HOURLY_SENDS = 60;

type SignedRequest = { order_id?: unknown; ts?: unknown; sig?: unknown };

export type MailSendStatus =
  "sent" | "uncertain" | "partial" | "failed" | "paused" | "daily_limit";

/** What a refused or broken send means: surely not sent, or nobody knows. */
export function sendOutcomeOf(error: unknown): "failed" | "uncertain" {
  if (!(error instanceof HttpException)) return "uncertain";
  const response = error.getResponse();
  const code =
    typeof response === "object" && response !== null
      ? (response as { code?: unknown }).code
      : undefined;
  if (code === BILLING_MAIL_NOT_SENT) return "failed";
  if (code === BILLING_MAIL_OUTCOME_UNKNOWN) return "uncertain";
  // a refusal before anything was sent (400, 404, 409); a 500 may come after the letter left
  return error.getStatus() < 500 ? "failed" : "uncertain";
}

/**
 * THE GUEST'S INVOICE BY E-MAIL (card 485f2191). The shop has identified the guest; it sends the order's id only, and the address is
 * read HERE from the order, so a caller cannot choose where the invoice goes. The invoices are the ones the guest may download
 * (`guestInvoicesOf`), each in its own letter through the ordinary billing e-mail, with its PDF, in the order's language. Off unless
 * switched on; `null` is the one answer for off, a bad signature and nothing to send.
 */
@Injectable()
export class WebshopInvoiceMailService {
  private readonly logger = new Logger(WebshopInvoiceMailService.name);
  private readonly environment: NodeJS.ProcessEnv;
  private readonly hourly = new IpRateLimiter(
    HOURLY_SENDS,
    HOURLY_SENDS,
    3_600_000,
  );

  constructor(
    private readonly invoices: WebshopInvoiceRepository,
    private readonly requests: WebshopInvoiceMailRepository,
    private readonly email: BillingDocumentEmailService,
    private readonly drafts: BillingDocumentEmailDraftService,
    private readonly credentials: MedusaCredentialProvider,
    @Optional()
    @Inject(WEBSHOP_INVOICE_ENVIRONMENT)
    environment?: NodeJS.ProcessEnv,
    @Optional()
    private readonly clientFactory: (
      apiKey: string,
    ) => MedusaAdminClient = medusaClientFromEnvironment,
  ) {
    this.environment = environment ?? process.env;
  }

  /** Whether there is an invoice that could be sent; no link, no number. */
  async available(
    request: SignedRequest,
    nowMs: number = Date.now(),
    onAuthentic: () => void = () => undefined,
  ): Promise<{ available: boolean } | null> {
    const orderId = this.orderOf("available", request, nowMs);
    if (!orderId) return null;
    onAuthentic();
    const documents = await this.documentsOf(orderId);
    return {
      available: documents.length > 0 && this.email.gateRefusal() === null,
    };
  }

  /** `"unavailable"`: nothing can be sent from here now (the mail gate, the order or its address, the system user). */
  async send(
    request: SignedRequest,
    nowMs: number = Date.now(),
    onAuthentic: () => void = () => undefined,
  ): Promise<{ status: MailSendStatus } | "unavailable" | "busy" | null> {
    const orderId = this.orderOf("send", request, nowMs);
    if (!orderId) return null;
    onAuthentic();
    const documents = await this.documentsOf(orderId);
    if (documents.length === 0) return null;
    if (this.email.gateRefusal() !== null) return "unavailable";
    const to = await this.addressOf(orderId);
    const actor = await this.requests.actor(GUEST_INVOICE_ACTOR_ID);
    if (!to || !actor) return "unavailable";
    const user: AuthenticatedUser = {
      id: actor.id,
      email: actor.email,
      displayName: actor.displayName,
      role: actor.role as UserRole,
      customerId: null,
      supplierId: null,
    };

    const claim = await this.requests.claim(orderId, new Date(nowMs));
    if (claim.kind !== "send") return { status: claim.kind };
    if (!this.hourly.hit("all", nowMs)) {
      await this.requests.release(claim.id);
      return "busy";
    }

    const sent = [...claim.alreadySent];
    let uncertain = false;
    let failed = false;
    for (const document of documents) {
      if (sent.includes(document.id)) continue;
      try {
        await this.sendOne(document.id, to, user);
        sent.push(document.id);
      } catch (error) {
        const outcome = sendOutcomeOf(error);
        if (outcome === "failed") failed = true;
        else uncertain = true;
        // the kind only: a message may carry the address
        this.logger.warn(
          `invoice ${document.id} was not confirmed sent (${outcome}, ${error instanceof Error ? error.name : "error"})`,
        );
      }
    }
    const status: "sent" | "uncertain" | "partial" | "failed" = uncertain
      ? "uncertain"
      : !failed
        ? "sent"
        : sent.length > 0
          ? "partial"
          : "failed";
    // a retry of a partly sent request in which nothing new went is a failure, not one of the day's sends
    const state =
      failed && !uncertain && sent.length === claim.alreadySent.length
        ? "FAILED"
        : (status.toUpperCase() as "SENT" | "UNCERTAIN" | "PARTIAL");
    await this.requests.finish(claim.id, state, sent);
    return { status };
  }

  private async sendOne(
    invoiceId: string,
    to: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    const mode = billingEmailModeFor(
      "ISSUED",
      (await this.requests.emailStatusOf(
        invoiceId,
      )) as BillingEmailStatus | null,
    );
    // another send of this document is in flight: nobody knows yet whether it arrives
    if (!mode) throw new Error("SEND_IN_FLIGHT");
    const letter = await this.drafts.draft(invoiceId);
    await this.email.send(
      invoiceId,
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
  }

  private orderOf(
    action: "available" | "send",
    request: SignedRequest,
    nowMs: number,
  ): string | null {
    const secret = webshopInvoiceSecret(this.environment);
    if (!secret || !webshopInvoiceMailEnabled(this.environment)) return null;
    const valid = verifyMailRequest(
      secret,
      action,
      { orderId: request.order_id, ts: request.ts, sig: request.sig },
      Math.floor(nowMs / 1000),
    );
    return valid ? (request.order_id as string) : null;
  }

  private async documentsOf(orderId: string) {
    const candidates = await this.invoices.candidatesOf(orderId);
    const stornoed = await this.invoices.stornoedAmong(
      candidates.map((row) => row.id),
    );
    return guestInvoicesOf(candidates, stornoed);
  }

  private async addressOf(orderId: string): Promise<string | null> {
    try {
      const client = this.clientFactory(
        (await this.credentials.resolve()).apiKey,
      );
      return (await client.order(orderId))?.email?.trim() || null;
    } catch (error) {
      this.logger.warn(
        `the order could not be read for its invoice mail (${error instanceof Error ? error.name : "error"})`,
      );
      return null;
    }
  }
}
