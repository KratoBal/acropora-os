import {
  WEBSHOP_SENT_BACK_HOW,
  type WebshopSentBackHow,
  type WebshopSentBackRef,
  type WebshopSentBackRefund,
} from "@acropora/types";

/** The shop's note of a card refund the bank sent back (commerce `failed-refunds.ts`, cards 909d3764 and a8daad20). */
export const SENT_BACK_NOTES_KEY = "card_refunds_sent_back";

const text = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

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
    const settled = note.settled as Record<string, unknown> | undefined;
    return [
      {
        refundId: note.refund_id,
        stripeId: note.stripe_id,
        amount,
        shared: note.shared === true,
        ...(typeof note.covered === "boolean" && { covered: note.covered }),
        ...(settled &&
          text(settled.at) &&
          WEBSHOP_SENT_BACK_HOW.includes(settled.how as WebshopSentBackHow) && {
            settled: {
              how: settled.how as WebshopSentBackHow,
              by: text(settled.by) ? settled.by : "",
              at: settled.at,
              reason: text(settled.reason) ? settled.reason : "",
            },
          }),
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
