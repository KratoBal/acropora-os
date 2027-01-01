import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import type {
  PosReturnLoyaltyIssue,
  PosReturnLoyaltyReason,
} from "@acropora/types";

import {
  POS_LOYALTY_SHOP,
  PosLoyaltyShopError,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";
import { POS_LOYALTY_MAX_ATTEMPTS } from "./pos-loyalty.service.js";
import {
  PosReturnLoyaltyRepository,
  type ReturnCredit,
} from "./pos-return-loyalty.repository.js";

/** How long the till waits for the webshop; the credit goes on without it. */
export const POS_RETURN_CREDIT_ANSWER_MS = 8_000;
/** The till's own try is over by then, the scheduler does not run beside it. */
export const POS_RETURN_CREDIT_RETRY_AFTER_MS = 60_000;

/** The ledger's key: one return, one credit, however many times it is sent. */
export const posReturnCreditReference = (returnId: string): string =>
  `pos-return:${returnId}`;

/**
 * THE POINTS OF A TILL RETURN GO BACK TO THE CUSTOMER (card 3b24c63d). The return is recorded whether the webshop answers or not; the
 * credit is tried at once and then by the scheduler. NO SWITCH STOPS IT: points that were taken off go back also after the redemption
 * or the loyalty card was turned off. When it cannot go through, the row says why and waits for a person.
 */
@Injectable()
export class PosReturnLoyaltyService {
  private readonly logger = new Logger(PosReturnLoyaltyService.name);
  private answerMs = POS_RETURN_CREDIT_ANSWER_MS;

  constructor(
    private readonly rows: PosReturnLoyaltyRepository,
    @Inject(POS_LOYALTY_SHOP) private readonly shop: PosLoyaltyShop,
  ) {}

  /** The till's try: does not throw, and does not hold the till longer than `answerMs`. */
  async creditNow(returnId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.credit(returnId),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.answerMs);
      }),
    ]);
    clearTimeout(timer);
  }

  /** The scheduler's round; the answer is how many went through now. */
  async retryPending(now: Date = new Date(), limit = 50): Promise<number> {
    let done = 0;
    for (const id of await this.rows.pending(
      new Date(now.getTime() - POS_RETURN_CREDIT_RETRY_AFTER_MS),
      limit,
    ))
      if (await this.credit(id)) done += 1;
    return done;
  }

  issues(now: Date = new Date()): Promise<PosReturnLoyaltyIssue[]> {
    return this.rows.issues(now);
  }

  /** A stopped credit again, from the start: the ledger's key keeps an earlier one that went through from counting twice. */
  async retry(returnId: string, userId: string): Promise<void> {
    await this.known(returnId);
    if (!(await this.rows.decide(returnId, userId, { to: "PENDING" })))
      throw new ConflictException(NOT_STOPPED);
    await this.creditNow(returnId);
  }

  /** A stopped credit a person settled by hand in the webshop. Writes nothing there. */
  async resolve(returnId: string, userId: string, note: string): Promise<void> {
    if (note.trim().length < 10)
      throw new BadRequestException(
        "Írd le röviden, mit ellenőriztél vagy javítottál a webshopban (legalább 10 karakter).",
      );
    await this.known(returnId);
    if (
      !(await this.rows.decide(returnId, userId, {
        to: "RESOLVED",
        note: note.trim(),
      }))
    )
      throw new ConflictException(NOT_STOPPED);
  }

  /** Whether it is stopped is asked where it is changed (`decide`), so two people at once cannot both settle it. */
  private async known(returnId: string): Promise<void> {
    if (!(await this.rows.find(returnId)))
      throw new NotFoundException("Nincs ilyen, pontot visszaadó visszavétel.");
  }

  /** One try; never throws. `true`: the points are back. */
  private async credit(returnId: string): Promise<boolean> {
    try {
      const row = await this.rows.find(returnId);
      if (row?.state !== "PENDING") return false;
      return await this.attempt(row);
    } catch (error) {
      this.logger.warn(
        `POS visszavétel (${returnId}): a pont jóváírása hibázott: ${error instanceof Error ? error.name : "ismeretlen hiba"}`,
      );
      return false;
    }
  }

  private async attempt(row: ReturnCredit): Promise<boolean> {
    const attempts = row.attempts + 1;
    if (!row.medusaCustomerId)
      return this.stop(row, attempts, "NO_CUSTOMER", null);
    try {
      const done = await this.shop.adjust({
        customerId: row.medusaCustomerId,
        points: row.points,
        reason: `Bolti visszavétel ${row.number}`,
        reference: posReturnCreditReference(row.id),
      });
      await this.rows.tried(row.id, {
        loyaltyState: "DONE",
        loyaltyEntryId: done.entryId,
        loyaltyAttempts: attempts,
        loyaltyLastError: null,
      });
      return true;
    } catch (error) {
      const message =
        error instanceof PosLoyaltyShopError
          ? error.message.slice(0, 200)
          : error instanceof Error
            ? error.name
            : "ismeretlen hiba";
      if (error instanceof PosLoyaltyShopError && error.kind === "no_customer")
        return this.stop(row, attempts, "NO_CUSTOMER", message);
      if (error instanceof PosLoyaltyShopError && error.kind === "conflict")
        return this.stop(row, attempts, "CONFLICT", message);
      if (attempts >= POS_LOYALTY_MAX_ATTEMPTS)
        return this.stop(row, attempts, "GAVE_UP", message);
      this.logger.warn(
        `POS visszavétel (${row.id}): a pont jóváírása később megy: ${message}`,
      );
      await this.rows.tried(row.id, {
        loyaltyAttempts: attempts,
        loyaltyLastError: message,
      });
      return false;
    }
  }

  private async stop(
    row: ReturnCredit,
    attempts: number,
    reason: PosReturnLoyaltyReason,
    message: string | null,
  ): Promise<false> {
    this.logger.error(
      `POS visszavétel (${row.id}): a pont nem ment vissza (${reason}), emberi döntésre vár`,
    );
    await this.rows.tried(row.id, {
      loyaltyState: "DIVERGED",
      loyaltyReason: reason,
      loyaltyAttempts: attempts,
      loyaltyLastError: message,
    });
    return false;
  }
}

const NOT_STOPPED =
  "Ennek a visszavételnek a pontja nem vár kézi döntésre. Frissítsd az eladás lapját.";
