import type { WebshopLoyaltyTakeBack } from "@acropora/types";

import type { MedusaLoyaltyEntry } from "../../integrations/medusa/medusa-admin.client.js";

/** The shop's own key of the row an order earned (commerce `accrueReference`). */
const accrualReference = (orderId: string) => `accrue:${orderId}`;

export const takeBackPrefix = (orderId: string) =>
  `os:accrual-back:${orderId}:`;

/** A dated amount of the order: a refund at the payment, or a credit line. */
export interface DatedAmount {
  amount?: number | string | null;
  created_at?: string | null;
}

interface Money {
  /** what the order's row was earned from, as the order stands now (`order.total`, after its credit lines) */
  total: number;
  captured: number;
  refunded: number;
  refunds: DatedAmount[];
  creditLines: DatedAmount[];
}

/**
 * THE REFUNDS THAT THE EARNED POINTS DO NOT YET REFLECT. The shop computes the points when the order is closed, from the
 * order as it stands then: a line removed or money given back before that is already left out. So only what went back
 * after the row counts, less what the customer was already owed at closing, against what the order was worth then.
 * `null`: a date is missing, so before and after cannot be told apart.
 */
function refundedSinceEarned(
  money: Money,
  earnedAt: string,
): { amount: number; share: number } | null {
  if (!(money.refunded > 0)) return { amount: 0, share: 0 };
  const moment = Date.parse(earnedAt);
  const dated = (rows: DatedAmount[]) =>
    rows.every(
      (row) =>
        Number.isFinite(Number(row.amount)) &&
        Number.isFinite(Date.parse(row.created_at ?? "")),
    );
  const sum = (rows: DatedAmount[]) =>
    rows.reduce((total, row) => total + Number(row.amount), 0);
  const later = (row: DatedAmount) => Date.parse(row.created_at!) > moment;
  if (
    !Number.isFinite(moment) ||
    !Number.isFinite(money.total) ||
    !dated(money.refunds) ||
    !dated(money.creditLines) ||
    Math.abs(sum(money.refunds) - money.refunded) > 0.5
  )
    return null;
  const after = sum(money.refunds.filter(later));
  const kept = money.captured - (money.refunded - after);
  const worth = money.total + sum(money.creditLines.filter(later));
  const amount = Math.max(0, after - Math.max(0, kept - worth));
  if (!(amount > 0)) return { amount: 0, share: 0 };
  const base = Math.min(kept, worth);
  return { amount, share: base > 0 ? Math.min(1, amount / base) : 1 };
}

/**
 * WHAT IS STILL TO BE TAKEN BACK OF AN ORDER'S EARNED POINTS. The shop credits them when the order is closed and has no
 * way back; this only says what a colleague may take.
 *
 * Cancelled: all of it. Money given back since the closing: its share. A withdrawal declaration with no such refund: all
 * of it, and the colleague may take less (a partial withdrawal). A refund whose date is unknown: the fact, and no amount.
 */
export function takeBackOf(
  input: {
    orderId: string;
    entries: MedusaLoyaltyEntry[];
    balance: number;
    cancelled: boolean;
    withdrawal: boolean;
  } & Money,
): WebshopLoyaltyTakeBack | null {
  const row = input.entries.find(
    (entry) => entry.reference === accrualReference(input.orderId),
  );
  const earned = row?.points;
  if (!row || !earned || earned < 1) return null;
  const since = input.cancelled
    ? { amount: input.refunded, share: 1 }
    : refundedSinceEarned(input, row.created_at);
  if (since && !input.cancelled && !since.amount && !input.withdrawal)
    return null;
  const taken = -input.entries
    .filter((entry) =>
      entry.reference?.startsWith(takeBackPrefix(input.orderId)),
    )
    .reduce((sum, entry) => sum + entry.points, 0);
  const share = !since || input.cancelled || !since.amount ? 1 : since.share;
  const outstanding = Math.round(earned * share) - taken;
  if (outstanding < 1) return null;
  return {
    earned,
    taken,
    due: since ? Math.max(0, Math.min(outstanding, input.balance)) : 0,
    cancelled: input.cancelled,
    refunded: since ? since.amount : input.refunded,
    withdrawal: input.withdrawal,
    adjustable: !!since && !input.cancelled && !since.amount,
    undated: !since,
  };
}
