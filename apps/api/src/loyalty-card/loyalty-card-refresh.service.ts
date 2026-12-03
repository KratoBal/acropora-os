import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from "@nestjs/common";

import type {
  LoyaltyCardWalletRefreshPreview,
  LoyaltyCardWalletRefreshResult,
} from "@acropora/types";

import { LoyaltyCardTextsService } from "../loyalty-card-texts/loyalty-card-texts.service.js";
import { LoyaltyWalletLinks } from "../loyalty-wallet/loyalty-wallet.service.js";
import {
  MAIL_SENDER,
  type MailSender,
} from "../notifications/mail/mail.port.js";
import { TICKET_MAIL_ENV } from "../notifications/mail/gmail-mail.sender.js";
import {
  LOYALTY_CARD_OFF_MESSAGE,
  loyaltyCardOn,
} from "./loyalty-card.switch.js";
import {
  loyaltyCardMail,
  loyaltyCardMailFrom,
  loyaltyCardQrPng,
} from "./loyalty-card-mail.js";
import { failureKind } from "./loyalty-card-link.service.js";
import { LoyaltyCardRepository } from "./loyalty-card.repository.js";

/** The words the person types to confirm a send: the count alone is not a confirmation. */
export const WALLET_REFRESH_CONFIRMATION = "UJRAKULDES";
/** The most one send takes. A larger list is narrowed by the window (`from`), so one confirmation never reaches an unseen crowd. */
export const WALLET_REFRESH_LIMIT = 200;
/**
 * How long a customer's reservation holds before another send may take it over (a failed mail, or a send that died): a send of 200 mails
 * takes minutes, so the claim must outlast one.
 */
export const WALLET_REFRESH_CLAIM_MINUTES = 30;
/** How many customers the preview lists by name: enough to look at, not a customer export. */
const PREVIEW_LIST = 50;

interface Candidate {
  customerId: string;
  email: string;
  sentAt: Date;
  customerNumber: string;
  displayName: string;
}

/**
 * THE CARD MAIL RE-SENT TO THOSE WHO GOT IT BEFORE THE PASS COULD UPDATE (card ec749b25; acrobot 65927). An Apple pass added before the
 * `webServiceURL` is in it never updates, and the customer has to add the card again. This shows how many card mails went out before
 * the update release (`before`) and re-sends the card mail to them, with one more line, on an explicit confirmation. NOBODY presses it
 * by default: the send is Balázs's decision, this only makes it possible.
 *
 * WHAT IT CANNOT KNOW, said here and in the answer: the OS does not store whether a customer opened the Apple link or added the pass (the
 * link builds the pass fresh on every open, so an old mail's link also gives the new pass). The count is therefore an UPPER BOUND: every
 * customer whose first card mail the sender accepted in `[from, before)`, less those who have a device registered (they hold the new
 * pass), those who got a card mail at or after `before`, and those the re-sent mail already reached. The boundary is the time the
 * release was installed, given by the caller; the OS does not know it by itself.
 */
@Injectable()
export class LoyaltyCardRefreshService {
  private readonly logger = new Logger(LoyaltyCardRefreshService.name);

  constructor(
    private readonly repository: LoyaltyCardRepository,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    @Optional()
    @Inject(TICKET_MAIL_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    @Optional()
    @Inject(LoyaltyWalletLinks)
    private readonly wallet: Pick<
      LoyaltyWalletLinks,
      "forCustomer" | "appleReady"
    > | null = null,
    @Optional()
    @Inject(LoyaltyCardTextsService)
    private readonly cardTexts: Pick<
      LoyaltyCardTextsService,
      "resolved"
    > | null = null,
  ) {}

  private ensureOn() {
    if (!loyaltyCardOn(this.environment))
      throw new NotFoundException(LOYALTY_CARD_OFF_MESSAGE);
    // the re-sent mail tells the customer to add the card again through its button: without the Wallet there is no button, so
    // neither the count nor the send is offered (barracuda, #3194)
    if (!this.wallet?.appleReady())
      throw new ConflictException(
        "A Wallet ki van kapcsolva, vagy nincs teljes Apple-beállítás: az újraküldött levélben nem lenne gomb, ezért nem küldünk.",
      );
  }

  private window(fromText: string | undefined, beforeText: string) {
    const before = new Date(beforeText);
    const from = fromText ? new Date(fromText) : null;
    if (
      Number.isNaN(before.getTime()) ||
      (from && Number.isNaN(from.getTime()))
    )
      throw new BadRequestException("Az időpont nem érvényes.");
    if (from && from.getTime() >= before.getTime())
      throw new BadRequestException("A kezdet a határ előtt legyen.");
    return { from, before };
  }

  /** One row per customer (the latest first mail in the window), and the counts that explain who is left out. */
  private async compute(
    from: Date | null,
    before: Date,
  ): Promise<{
    preview: Omit<LoyaltyCardWalletRefreshPreview, "list" | "limit">;
    candidates: Candidate[];
  }> {
    const mails = await this.repository.cardMailsSent(from, before);
    const latest = new Map<string, Candidate>();
    for (const mail of mails) latest.set(mail.customerId, mail);
    const ids = [...latest.keys()];
    const [registered, mailedAfter, refreshed] = await Promise.all([
      this.repository.customersWithRegisteredDevice(ids),
      this.repository.customersMailedAtOrAfter(ids, before, "REQUEST"),
      this.repository.customersRefreshed(ids),
    ]);
    const candidates = [...latest.values()].filter(
      (mail) =>
        !registered.has(mail.customerId) &&
        !mailedAfter.has(mail.customerId) &&
        !refreshed.has(mail.customerId),
    );
    return {
      preview: {
        from: from ? from.toISOString() : null,
        before: before.toISOString(),
        mailsInWindow: mails.length,
        customersInWindow: ids.length,
        withRegisteredDevice: registered.size,
        mailedAfter: mailedAfter.size,
        alreadyResent: refreshed.size,
        candidates: candidates.length,
      },
      candidates,
    };
  }

  /**
   * The counts alone, with no gate and no list: the fleet's health view (`GET /health/wallet`) reads them whether or not the Wallet is on,
   * because "the Wallet is off" is itself the answer it must be able to show. Reads only.
   */
  async counts(from: Date | null, before: Date) {
    const { preview } = await this.compute(from, before);
    return preview;
  }

  async preview(
    fromText: string | undefined,
    beforeText: string,
  ): Promise<LoyaltyCardWalletRefreshPreview> {
    this.ensureOn();
    const { from, before } = this.window(fromText, beforeText);
    const { preview, candidates } = await this.compute(from, before);
    return {
      ...preview,
      list: candidates.slice(0, PREVIEW_LIST).map((candidate) => ({
        customerId: candidate.customerId,
        customerNumber: candidate.customerNumber,
        displayName: candidate.displayName,
        sentAt: candidate.sentAt.toISOString(),
      })),
      limit: WALLET_REFRESH_LIMIT,
    };
  }

  /**
   * The re-send. It refuses unless the typed words are right AND the count equals the current list (a list that changed since the
   * person looked is not sent) AND the list is within the limit. Each customer is recorded, mailed and marked on its own: one failure
   * does not stop the rest and leaves its row without `sentAt`, so a later run tries that customer again.
   */
  async send(
    input: {
      from?: string;
      before: string;
      expectedCount: number;
      confirm: string;
    },
    userId: string,
  ): Promise<LoyaltyCardWalletRefreshResult> {
    this.ensureOn();
    if (input.confirm !== WALLET_REFRESH_CONFIRMATION)
      throw new BadRequestException(
        `A küldéshez írd be a megerősítést: ${WALLET_REFRESH_CONFIRMATION}.`,
      );
    const { from, before } = this.window(input.from, input.before);
    const { candidates } = await this.compute(from, before);
    if (candidates.length !== input.expectedCount)
      throw new ConflictException(
        "A lista közben megváltozott: nézd meg újra, és erősítsd meg az új számot.",
      );
    if (candidates.length > WALLET_REFRESH_LIMIT)
      throw new UnprocessableEntityException(
        `Egy küldés legfeljebb ${WALLET_REFRESH_LIMIT} vevőnek megy: szűkítsd az időablakot.`,
      );

    const texts = this.cardTexts ? await this.cardTexts.resolved() : undefined;
    const sender = loyaltyCardMailFrom(this.environment);
    const failed: LoyaltyCardWalletRefreshResult["failed"] = [];
    let sent = 0;
    let skipped = 0;
    const staleBefore = new Date(
      Date.now() - WALLET_REFRESH_CLAIM_MINUTES * 60_000,
    );
    for (const candidate of candidates) {
      // the customer's reservation: only the send that gets it mails the customer (a send at the same time, or after a time-out, does not)
      const recorded = await this.repository.claimRefresh({
        customerId: candidate.customerId,
        email: candidate.email,
        requestedById: userId,
        staleBefore,
      });
      if (!recorded) {
        skipped += 1;
        continue;
      }
      try {
        const wallet = this.wallet
          ? await this.wallet
              .forCustomer(candidate.customerId)
              .catch(() => null)
          : null;
        await this.mail.send(
          loyaltyCardMail({
            email: candidate.email,
            customerNumber: candidate.customerNumber,
            qrPng: await loyaltyCardQrPng(candidate.customerNumber),
            from: sender,
            wallet,
            refresh: true,
            ...(texts ? { texts } : {}),
          }),
        );
        await this.repository.markRequestSent(recorded.id);
        sent += 1;
      } catch (error) {
        const kind = failureKind(error);
        // the kind only: the sender's text can carry the recipient's address
        this.logger.error(
          `Card re-send for customer ${candidate.customerId} (request ${recorded.id}) failed (${kind})`,
        );
        failed.push({ customerNumber: candidate.customerNumber, kind });
      }
    }
    return { requested: candidates.length, sent, skipped, failed };
  }
}
