import type { WebshopLoyaltyTakeBack } from "@acropora/types";

import type { MedusaLoyaltyEntry } from "../../integrations/medusa/medusa-admin.client.js";

/** The shop's own key of the row an order earned (commerce `accrueReference`). */
const accrualReference = (orderId: string) => `accrue:${orderId}`;

export const takeBackPrefix = (orderId: string) =>
  `os:accrual-back:${orderId}:`;

/**
 * WHAT IS STILL TO BE TAKEN BACK OF AN ORDER'S EARNED POINTS. The shop credits them when the order is closed and has no
 * way back; this only says what a colleague may take.
 *
 * Cancelled: all of it. Money refunded to the card: the refunded share of what was captured. A withdrawal declaration
 * without a card refund: all of it, for the colleague to judge (a partial one goes through the manual debit).
 */
export function takeBackOf(input: {
  orderId: string;
  entries: MedusaLoyaltyEntry[];
  balance: number;
  cancelled: boolean;
  captured: number;
  refunded: number;
  withdrawal: boolean;
}): WebshopLoyaltyTakeBack | null {
  const earned = input.entries.find(
    (row) => row.reference === accrualReference(input.orderId),
  )?.points;
  if (!earned || earned < 1) return null;
  if (!input.cancelled && !(input.refunded > 0) && !input.withdrawal)
    return null;
  const taken = -input.entries
    .filter((row) => row.reference?.startsWith(takeBackPrefix(input.orderId)))
    .reduce((sum, row) => sum + row.points, 0);
  const share =
    input.cancelled || !(input.refunded > 0) || !(input.captured > 0)
      ? 1
      : Math.min(1, input.refunded / input.captured);
  const outstanding = Math.round(earned * share) - taken;
  if (outstanding < 1) return null;
  return {
    earned,
    taken,
    due: Math.max(0, Math.min(outstanding, input.balance)),
    cancelled: input.cancelled,
    refunded: input.refunded,
    withdrawal: input.withdrawal,
  };
}
