import {
  BadRequestException,
  ConflictException,
  Injectable,
} from "@nestjs/common";
import {
  hasPermission,
  isLoyaltyPoints,
  PERMISSIONS,
  WEBSHOP_LOYALTY_DAILY_CREDIT_LIMIT,
  WEBSHOP_LOYALTY_REASON_MAX,
  type AuthenticatedUser,
  type WebshopLoyaltyAdjustmentInput,
  type WebshopLoyaltyAdjustmentResult,
  type WebshopOrderLoyalty,
} from "@acropora/types";

import { startOfBudapestDay } from "../../dashboard/budapest-day.js";
import {
  MedusaAdminHttpError,
  type MedusaLoyalty,
} from "../../integrations/medusa/medusa-admin.client.js";
import { refusalOf } from "./webshop-order-edits.service.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";

/** How many of the newest ledger rows the order page lists. */
export const LOYALTY_ROWS_ON_PAGE = 20;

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
    const customerId = await this.customerOf(id);
    if (!customerId) return { available: false };
    const client = await this.orders.adminClient();
    try {
      return loyaltyViewOf(
        await client.customerLoyalty(customerId, LOYALTY_ROWS_ON_PAGE),
      );
    } catch (error) {
      throw refusalOf(error, "A hűségpont-egyenleg nem olvasható");
    }
  }

  /** Neither one credit nor the day's net for this customer may pass the limit. */
  private async requireWithinDailyLimit(
    user: AuthenticatedUser,
    input: { points: number; requestId: string },
    customerId: string,
  ): Promise<void> {
    const booked = await this.repository.loyaltyPointsBooked({
      userId: user.id,
      customerId,
      since: startOfBudapestDay(new Date()),
      exceptRequestId: input.requestId,
    });
    const limit = WEBSHOP_LOYALTY_DAILY_CREDIT_LIMIT;
    if (input.points <= limit && booked.total + input.points <= limit) return;
    const number = (value: number) => value.toLocaleString("hu-HU");
    const unsure = booked.unconfirmed
      ? `, ebből bizonytalan: ${number(booked.unconfirmed)}`
      : "";
    // 409 and not 403: the web client replaces the text of every 403
    throw new ConflictException(
      `Egy vevőnek naponta legfeljebb ${number(limit)} pontot írhatsz jóvá (ma eddig: ${number(booked.total)}${unsure}). Efölött beállítás-kezelői jog kell.`,
    );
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
    const booking = { customerId, points: input.points, reason };
    const limited =
      input.points > 0 && !hasPermission(user, PERMISSIONS.SETTINGS_MANAGE);
    const outcome = await this.repository.withLoyaltyBookingLock(
      `loyalty-booking:${user.id}:${customerId}`,
      async () => {
        if (limited)
          await this.requireWithinDailyLimit(user, input, customerId);
        let booked: Awaited<ReturnType<typeof client.adjustCustomerLoyalty>>;
        try {
          booked = await client.adjustCustomerLoyalty({
            customer_id: customerId,
            points: input.points,
            reason,
            reference: `os:${input.requestId}`,
          });
        } catch (error) {
          // a timeout or a server fault may have stored the row: it counts for the day until known otherwise
          if (!(error instanceof MedusaAdminHttpError) || error.status >= 500)
            await this.repository.recordOrderEdit({
              userId: user.id,
              orderId: id,
              action: "loyalty-adjust-unconfirmed",
              before: { ...booking, requestId: input.requestId },
            });
          throw refusalOf(error, "A hűségpont nem változott");
        }
        // a retry stores nothing and must not write a second audit row either; but the row of a credit the first
        // try could not write (stored in the shop, lost here) is written now
        if (
          booked.created ||
          (input.points > 0 &&
            !(await this.repository.hasLoyaltyBooking(
              user.id,
              input.requestId,
            )))
        )
          await this.repository.recordOrderEdit({
            userId: user.id,
            orderId: id,
            action: "loyalty-adjusted",
            before: {
              ...booking,
              balance: booked.adjustment.balance - input.points,
              entryId: booked.adjustment.entry.id,
              requestId: input.requestId,
            },
          });
        return booked;
      },
    );
    return {
      balance: outcome.adjustment.balance,
      created: outcome.created,
      loyalty: await this.read(id),
    };
  }
}
