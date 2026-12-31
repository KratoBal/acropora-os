import type {
  WebshopOrderSignalKind,
  WebshopPickupUnpaid,
  WebshopPlacementLetterMissing,
  WebshopSignalRef,
  WebshopSignalSettlement,
} from "@acropora/types";

/** One settling, or the taking back of one, as the journal keeps it; newest first in a list. */
export type SignalSettlementRow = WebshopSignalSettlement &
  WebshopSignalRef & {
    orderId: string;
    /** The settling was taken back: the signal stands again. */
    reopened?: true;
  };

/**
 * WHAT A SETTLING OF THIS SIGNAL IS ABOUT, that is, WHAT BRINGS THE SIGNAL BACK (card 95d0169f).
 *
 *   placement_letter  nothing does: whoever got the terms by hand has them
 *   pickup_unpaid     why the money is missing: "the transfer has not come" settled says nothing of "only the advance came"
 *   invoice           the last cancelled invoice: a new one made and cancelled later is a new question
 */
export function signalsOf(facts: {
  placementLetterMissing: WebshopPlacementLetterMissing | null;
  /** Of a closed pickup. */
  unpaid: WebshopPickupUnpaid | null;
  /** Of a closed order: no invoice stands for it, and no cash register receipt either. */
  invoiceMissing: boolean;
  lastCancelledInvoiceId: string | null;
}): WebshopSignalRef[] {
  return [
    ...(facts.placementLetterMissing
      ? [{ signal: "placement_letter" as const, basis: "unsent" }]
      : []),
    ...(facts.unpaid
      ? [{ signal: "pickup_unpaid" as const, basis: facts.unpaid }]
      : []),
    ...(facts.invoiceMissing
      ? [invoiceSignal(facts.lastCancelledInvoiceId)]
      : []),
  ];
}

export const invoiceSignal = (
  lastCancelledInvoiceId: string | null | undefined,
) => ({ signal: "invoice" as const, basis: lastCancelledInvoiceId ?? "none" });

/** The settling that covers this signal as it stands now, unless it was taken back since; `basis` null: how it stands is unknown, any settling of it counts. */
export function settlementOf(
  signal: { signal: WebshopOrderSignalKind; basis: string | null },
  rows: readonly SignalSettlementRow[],
): WebshopSignalSettlement | undefined {
  const row = rows.find(
    (one) =>
      one.signal === signal.signal &&
      (signal.basis === null || one.basis === signal.basis),
  );
  return row && !row.reopened
    ? { by: row.by, at: row.at, reason: row.reason }
    : undefined;
}
