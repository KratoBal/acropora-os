import {
  BadRequestException,
  Controller,
  Get,
  Query,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import type { MedusaUnmatchedPayments } from "../../integrations/medusa/medusa-admin.client.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";

/** The shop's own limits (commerce `AdminGetUnmatchedPaymentsParams`). */
const HOURS_MAX = 168;
const GRACE_MAX = 240;
const ID_PAGE = 100;
/** So many orders are listed at most; more in one window is an error, not a cut list. */
export const ORDER_IDS_MAX = 2000;

const wholeNumber = (
  text: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (text === undefined) return fallback;
  const value = /^\d{1,4}$/.test(text) ? Number(text) : Number.NaN;
  if (!(value >= min && value <= max))
    throw new BadRequestException(
      `A(z) ${name} egész szám ${min} és ${max} között.`,
    );
  return value;
};

const isCount = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0;

/**
 * WHAT THE CHECKS AFTER THE OPENING ASK FROM THE SHOP, WITHOUT A SHOP KEY (acrobot 86741, 86743). The fleet holds no admin key of the
 * shop once it is open, so the OS asks with its own: card money no order carries, and the ids of the shop's orders (what the OS's own
 * list, which reads the shop's order overview, may leave out). Read only, no name, address or card. Behind `orders.view`: the callers
 * read the order list with it already.
 *
 * AN ANSWER THAT IS NOT WHOLE IS AN ERROR, NOT A ZERO: the callers read an empty list as "nothing is wrong". So a refusal, a silent shop
 * or an answer without its own measure of what it could not read (`unread`, `truncated`) is a 503.
 */
@Controller("health")
export class WebshopMoneyHealthController {
  constructor(private readonly orders: WebshopOrdersService) {}

  @Get("webshop-unmatched-payments")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  async unmatchedPayments(
    @Query("hours") hours?: string,
    @Query("grace_minutes") graceMinutes?: string,
  ): Promise<MedusaUnmatchedPayments> {
    const input = {
      hours: wholeNumber(hours, "hours", 24, 1, HOURS_MAX),
      graceMinutes: wholeNumber(
        graceMinutes,
        "grace_minutes",
        30,
        0,
        GRACE_MAX,
      ),
    };
    const answer = await this.ask((client) => client.unmatchedPayments(input));
    if (
      !Array.isArray(answer?.unmatched) ||
      !isCount(answer.unread) ||
      typeof answer.truncated !== "boolean" ||
      // a shop that measured another window did not answer this question
      answer.hours !== input.hours ||
      answer.grace_minutes !== input.graceMinutes
    )
      throw new ServiceUnavailableException(
        "A webshop válaszából nem derül ki, mit mért a rendelés nélküli fizetésekből.",
      );
    // field by field: what the shop's answer may carry one day does not leave the OS by itself
    return {
      hours: answer.hours,
      grace_minutes: answer.grace_minutes,
      intents: answer.intents,
      without_order: answer.without_order,
      unmatched: answer.unmatched.map((payment) => ({
        payment_intent: payment.payment_intent,
        status: payment.status,
        session_created_at: payment.session_created_at,
        currency: payment.currency,
        amount_minor: payment.amount_minor,
        amount: payment.amount,
      })),
      unread: answer.unread,
      truncated: answer.truncated,
    };
  }

  @Get("webshop-order-ids")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  async orderIds(
    @Query("since") since?: string,
  ): Promise<{ since: string; ids: string[] }> {
    // with a zone: a bare local time would mean another moment on the server
    const from = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(
      since ?? "",
    )
      ? new Date(since!)
      : null;
    if (!from || Number.isNaN(from.getTime()))
      throw new BadRequestException(
        "A since egy időpont, időzónával (2026-12-31T08:00:00Z).",
      );
    const ids = await this.ask(async (client) => {
      const found = new Set<string>();
      for (let offset = 0; ; offset += ID_PAGE) {
        const page = await client.orderIdsSince(from, {
          limit: ID_PAGE,
          offset,
        });
        for (const id of page.ids) found.add(id);
        if (offset + page.ids.length >= page.count) return found;
        if (!page.ids.length || found.size >= ORDER_IDS_MAX) return null;
      }
    });
    if (!ids)
      throw new ServiceUnavailableException(
        "A webshop rendeléseinek listája nem olvasható végig.",
      );
    return { since: from.toISOString(), ids: [...ids] };
  }

  private async ask<T>(
    run: (
      client: Awaited<ReturnType<WebshopOrdersService["adminClient"]>>,
    ) => Promise<T>,
  ): Promise<T> {
    const client = await this.orders.adminClient();
    try {
      return await run(client);
    } catch {
      // the shop's own error text may carry anything; the callers need only that it was not measured
      throw new ServiceUnavailableException(
        "A webshop most nem adott választ erre a kérdésre.",
      );
    }
  }
}
