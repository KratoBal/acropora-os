import {
  WEBSHOP_SENT_BACK_HOW,
  type WebshopSentBackHow,
  type WebshopSentBackRef,
  type WebshopSentBackRefund,
  type WebshopSentBackSettlement,
} from "@acropora/types";

/** The shop's note of a card refund the bank sent back (commerce `failed-refunds.ts`, cards 909d3764 and a8daad20). */
export const SENT_BACK_NOTES_KEY = "card_refunds_sent_back";

const text = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

function settlementOf(raw: unknown): WebshopSentBackSettlement | null {
  const one = raw as Record<string, unknown> | null | undefined;
  if (
    !one ||
    !text(one.at) ||
    !WEBSHOP_SENT_BACK_HOW.includes(one.how as WebshopSentBackHow)
  )
    return null;
  return {
    how: one.how as WebshopSentBackHow,
    amount: Number(one.amount) || 0,
    by: text(one.by) ? one.by : "",
    at: one.at,
    reason: text(one.reason) ? one.reason : "",
  };
}

/** The notes on the order, the settled ones too. One that is not whole is left out: half a note could ask for the wrong sum. */
export function sentBackRefundsOf(
  metadata: Record<string, unknown> | null | undefined,
): WebshopSentBackRefund[] {
  const notes = metadata?.[SENT_BACK_NOTES_KEY];
  if (!Array.isArray(notes)) return [];
  return notes.flatMap((note: Record<string, unknown> | null) => {
    const amount = Number(note?.amount);
    if (
      !note ||
      !text(note.refund_id) ||
      !text(note.stripe_id) ||
      !(amount > 0)
    )
      return [];
    const settled = settlementOf(note.settled);
    const before = Array.isArray(note.settled_before)
      ? note.settled_before.flatMap((one) => settlementOf(one) ?? [])
      : [];
    return [
      {
        refundId: note.refund_id,
        stripeId: note.stripe_id,
        amount,
        shared: note.shared === true,
        ...(typeof note.covered === "boolean" && { covered: note.covered }),
        ...(settled && { settled }),
        ...(before.length && { settledBefore: before }),
        ...(settled && text(note.even_at_stripe) && { evenAtStripe: true }),
      },
    ];
  });
}

export const sentBackRefundAt = (
  refunds: readonly WebshopSentBackRefund[] | undefined,
  ref: WebshopSentBackRef,
): WebshopSentBackRefund | undefined =>
  refunds?.find(
    (one) =>
      one.refundId === ref.refundId &&
      one.stripeId === ref.stripeId &&
      one.covered === ref.covered,
  );
