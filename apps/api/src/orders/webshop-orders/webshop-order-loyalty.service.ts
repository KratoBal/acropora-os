import {
  BadRequestException,
  ConflictException,
  Injectable,
} from "@nestjs/common";
import {
  isLoyaltyPoints,
  WEBSHOP_LOYALTY_REASON_MAX,
  type AuthenticatedUser,
  type WebshopLoyaltyAdjustmentInput,
  type WebshopLoyaltyAdjustmentResult,
  type WebshopOrderLoyalty,
} from "@acropora/types";

import type { MedusaLoyalty } from "../../integrations/medusa/medusa-admin.client.js";
import { refusalOf } from "./webshop-order-edits.service.js";
import {
  takeBackOf,
  takeBackPrefix,
  withSentBack,
} from "./webshop-order-loyalty.rules.js";
import { sentBackRefundsOf } from "./webshop-order-sent-back.rules.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";

/** How many of the newest ledger rows the order page lists. */
export const LOYALTY_ROWS_ON_PAGE = 20;
/** How far back the order's own row is looked for: the most the shop gives in one read. */
export const LOYALTY_ROWS_SEARCHED = 100;

/** The shop's ledger as the order page reads it: signed whole points, newest first, camel-cased. */
export function loyaltyViewOf(ledger: MedusaLoyalty): WebshopOrderLoyalty {
  return {
    available: true,
    balance: ledger.balance,
    entries: ledger.entries.map((row) => ({
      id: row.id,
      kind: row.kind,
      points: row.points,
      orderId: row.order_id,
      reason: row.reason,
      actor: row.actor,
      createdAt: row.created_at,
    })),
  };
}

/**
 * THE LOYALTY POINTS ON THE WEB SHOP ORDER PAGE (card dfb79916, second slice): the balance and the newest ledger rows of
 * the order's customer, and a manual credit or debit. THE LEDGER IS THE SHOP'S (commerce #808); the OS keeps no copy of the
 * balance, so there is nothing here that could disagree with it.
 *
 * A guest order has no customer, and so no ledger: `{ available: false }` (the page says so, it does not show a zero).
 * Whether a guest's e-mail may one day hold points is an open business question, not decided here.
 */
@Injectable()
export class WebshopOrderLoyaltyService {
  constructor(
    private readonly orders: WebshopOrdersService,
    private readonly repository: WebshopOrdersRepository,
  ) {}

  /** The customer of the order, or `null` for a guest order. 404 comes from `source` for an unknown order. */
  private async customerOf(id: string): Promise<string | null> {
    const { order } = await this.orders.source(id);
    return order.customer_id ?? null;
  }

  async read(id: string): Promise<WebshopOrderLoyalty> {
    const { order } = await this.orders.source(id);
    if (!order.customer_id) return { available: false };
    const client = await this.orders.adminClient();
    let ledger: MedusaLoyalty;
    try {
      ledger = await client.customerLoyalty(
        order.customer_id,
        LOYALTY_ROWS_SEARCHED,
      );
    } catch (error) {
      throw refusalOf(error, "A hűségpont-egyenleg nem olvasható");
    }
    const view = loyaltyViewOf({
      ...ledger,
      entries: ledger.entries.slice(0, LOYALTY_ROWS_ON_PAGE),
    });
    const collections = order.payment_collections ?? [];
    const sum = (key: "captured_amount" | "refunded_amount") =>
      collections.reduce((total, row) => total + Number(row[key] ?? 0), 0);
    const { refunds, repeated } = withSentBack(
      collections.flatMap((row) =>
        (row.payments ?? []).flatMap((payment) => payment.refunds ?? []),
      ),
      sentBackRefundsOf(order.metadata),
    );
    const refunded = sum("refunded_amount") - repeated;
    const facts = {
      orderId: id,
      entries: ledger.entries,
      balance: ledger.balance,
      cancelled: order.status === "canceled",
      total: Number(order.total),
      captured: sum("captured_amount"),
      refunded,
      refunds,
      items: order.items ?? [],
      // the history is read only where a refund has to be placed before or after the closing
      changes:
        refunded > 0 && order.status !== "canceled"
          ? await client.orderChanges(id).catch(() => null)
          : [],
    };
    // the task lookup only where the order earned something at all
    const takeBack = takeBackOf({ ...facts, withdrawal: true })
      ? takeBackOf({
          ...facts,
          withdrawal: await this.repository.hasWithdrawalDeclaration(id),
        })
      : null;
    return takeBack && view.available ? { ...view, takeBack } : view;
  }

  /**
   * Takes back what the signal shows. THE AMOUNT IS COMPUTED HERE: the page repeats it, or names fewer where the signal
   * allows that, and says what it had seen taken; a figure that moved in the meantime is refused. The shop's key names
   * what had been taken when it was decided, so two requests decided on the same state store one row.
   */
  async takeBack(
    id: string,
    points: number,
    taken: number,
    user: AuthenticatedUser,
  ): Promise<WebshopLoyaltyAdjustmentResult> {
    const view = await this.read(id);
    const due = view.available ? view.takeBack : undefined;
    if (
      !due ||
      due.taken !== taken ||
      (due.adjustable ? points > due.due : points !== due.due)
    )
      throw new ConflictException(
        "A levonandó pont közben megváltozott. Frissítsd a lapot.",
      );
    const customerId = (await this.customerOf(id))!;
    const client = await this.orders.adminClient();
    const reason = `A rendelés (${id}) visszatérítése vagy lemondása miatt levont gyűjtött pont`;
    let outcome: Awaited<ReturnType<typeof client.adjustCustomerLoyalty>>;
    try {
      outcome = await client.adjustCustomerLoyalty({
        customer_id: customerId,
        points: -points,
        reason,
        reference: `${takeBackPrefix(id)}${due.taken}`,
      });
    } catch (error) {
      throw refusalOf(error, "A hűségpont nem változott");
    }
    if (outcome.created)
      await this.repository.recordOrderEdit({
        userId: user.id,
        orderId: id,
        action: "loyalty-taken-back",
        before: {
          customerId,
          balance: outcome.adjustment.balance + points,
          points: -points,
          earned: due.earned,
          entryId: outcome.adjustment.entry.id,
        },
      });
    return {
      balance: outcome.adjustment.balance,
      created: outcome.created,
      loyalty: await this.read(id),
    };
  }

  /**
   * One manual credit or debit. THE REQUEST ID IS THE SHOP'S IDEMPOTENCY KEY: the form makes one per opening of its
   * dialog, so a double click or a retry after a timeout stores one row (`created: false` on the second). The shop
   * refuses a debit below zero (409, in its own words) and an unknown customer (404).
   */
  async adjust(
    id: string,
    input: WebshopLoyaltyAdjustmentInput & { requestId: string },
    user: AuthenticatedUser,
  ): Promise<WebshopLoyaltyAdjustmentResult> {
    if (!isLoyaltyPoints(input.points))
      throw new BadRequestException(
        "A pont egész szám legyen, nem nulla, legfeljebb tízmillió.",
      );
    const reason = input.reason.trim();
    if (!reason || reason.length > WEBSHOP_LOYALTY_REASON_MAX)
      throw new BadRequestException(
        `Az indok kötelező, legfeljebb ${WEBSHOP_LOYALTY_REASON_MAX} karakter.`,
      );
    const customerId = await this.customerOf(id);
    if (!customerId)
      throw new ConflictException(
        "Vendég rendeléshez nincs hűségpont-főkönyv: a pont a regisztrált vevőé.",
      );
    const client = await this.orders.adminClient();
    let outcome: Awaited<ReturnType<typeof client.adjustCustomerLoyalty>>;
    try {
      outcome = await client.adjustCustomerLoyalty({
        customer_id: customerId,
        points: input.points,
        reason,
        reference: `os:${input.requestId}`,
      });
    } catch (error) {
      throw refusalOf(error, "A hűségpont nem változott");
    }
    // a retry stores nothing and must not write a second audit row either
    if (outcome.created)
      await this.repository.recordOrderEdit({
        userId: user.id,
        orderId: id,
        action: "loyalty-adjusted",
        before: {
          customerId,
          balance: outcome.adjustment.balance - input.points,
          points: input.points,
          reason,
          entryId: outcome.adjustment.entry.id,
        },
      });
    return {
      balance: outcome.adjustment.balance,
      created: outcome.created,
      loyalty: await this.read(id),
    };
  }
}
