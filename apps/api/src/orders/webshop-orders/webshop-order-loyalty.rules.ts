import type { WebshopLoyaltyTakeBack } from "@acropora/types";

import type {
  MedusaLoyaltyEntry,
  MedusaOrderChangeRow,
} from "../../integrations/medusa/medusa-admin.client.js";

/** The shop's own key of the row an order earned (commerce `accrueReference`). */
const accrualReference = (orderId: string) => `accrue:${orderId}`;

export const takeBackPrefix = (orderId: string) =>
  `os:accrual-back:${orderId}:`;

/** One refund at the payment: Medusa writes it once, so its date is the day the money went back. */
export interface DatedAmount {
  id?: string;
  amount?: number | string | null;
  created_at?: string | null;
  /** the bank sent it back and it has not been put right: the customer does not have it */
  sentBack?: boolean;
}

/**
 * A REFUND THE BANK SENT BACK (card a8daad20) stays a refund row in the shop. Refunded again in the shop, the same money
 * stands in two rows, so the bounced one is left out (`repeated` is its sum). Not put right yet, the row is marked.
 */
export function withSentBack(
  refunds: DatedAmount[],
  notes: readonly {
    refundId: string;
    settled?: { how: string };
    /** settlements of an earlier state of the note; the money sent then stays sent */
    settledBefore?: readonly { how: string }[];
  }[],
): { refunds: DatedAmount[]; repeated: number } {
  const of = (row: DatedAmount) =>
    notes.find((note) => note.refundId === row.id);
  // refunded again in the shop, before or after the note turned: the second row stands for the same money
  const twice = refunds.filter((row) => {
    const note = of(row);
    return [note?.settled, ...(note?.settledBefore ?? [])].some(
      (settled) => settled?.how === "in_shop",
    );
  });
  return {
    refunds: refunds
      .filter((row) => !twice.includes(row))
      .map((row) => {
        const note = of(row);
        return note && !note.settled ? { ...row, sentBack: true } : row;
      }),
    repeated: twice.reduce((total, row) => total + Number(row.amount), 0),
  };
}

interface Money {
  /** the order's total as it stands now: after received returns and credit lines */
  total: number;
  captured: number;
  refunded: number;
  refunds: DatedAmount[];
  items: {
    id: string;
    unit_price: number;
    is_tax_inclusive?: boolean | null;
  }[];
  /** the order's change history; `null` when it could not be read */
  changes: MedusaOrderChangeRow[] | null;
}

/** A return taken in, damaged or not: the shop takes both off the total. */
const RECEIVED = new Set([
  "RECEIVE_RETURN_ITEM",
  "RECEIVE_DAMAGED_RETURN_ITEM",
]);

/**
 * The changes known to leave the total alone. Any other one (items, shipping, promotions, adjustments, or one a later shop
 * version adds) moves it in a way this rule does not reconstruct.
 */
const LEAVES_TOTAL = new Set([
  "FULFILL_ITEM",
  "SHIP_ITEM",
  "DELIVER_ITEM",
  "CANCEL_ITEM_FULFILLMENT",
  "RETURN_ITEM",
  "CANCEL_RETURN_ITEM",
  "WRITE_OFF_ITEM",
  "REINSTATE_ITEM",
  "TRANSFER_CUSTOMER",
  "UPDATE_ORDER_PROPERTIES",
]);

/**
 * How much less the order is worth than at that moment: the credit lines added and the returns received since. Read from
 * the change history, whose dates stay; a credit line itself is written anew, with a new date, at every order version.
 */
function worthGivenUpSince(money: Money, moment: number): number | null {
  if (!money.changes) return null;
  let worth = 0;
  for (const change of money.changes) {
    if (change.status !== "confirmed") continue;
    const at = Date.parse(change.confirmed_at ?? "");
    if (!Number.isFinite(at)) return null;
    if (at <= moment) continue;
    for (const row of change.actions ?? []) {
      if (row.action === "CREDIT_LINE_ADD") worth += Number(row.amount);
      else if (RECEIVED.has(row.action)) {
        const item = money.items.find(
          (line) => line.id === row.details?.reference_id,
        );
        if (!item || item.is_tax_inclusive === false) return null;
        worth += Number(row.details?.quantity) * item.unit_price;
      } else if (!LEAVES_TOTAL.has(row.action)) return null;
    }
  }
  return Number.isFinite(worth) ? worth : null;
}

/**
 * THE REFUNDS THAT THE EARNED POINTS DO NOT YET REFLECT. The shop computes the points when the order is closed, from the
 * order as it stands then: a line removed or money given back before that is already left out. So only what went back
 * after the row counts, less what the customer was already owed at closing, against what the order was worth then.
 * `null`: it cannot be told.
 */
function refundedSinceEarned(
  money: Money,
  earnedAt: string,
): { amount: number; share: number; before: number } | null {
  if (!(money.refunded > 0)) return { amount: 0, share: 0, before: 0 };
  const moment = Date.parse(earnedAt);
  const dated = money.refunds.every(
    (row) =>
      Number.isFinite(Number(row.amount)) &&
      Number.isFinite(Date.parse(row.created_at ?? "")),
  );
  const sum = (rows: DatedAmount[]) =>
    rows.reduce((total, row) => total + Number(row.amount), 0);
  if (
    !Number.isFinite(moment) ||
    !Number.isFinite(money.total) ||
    !dated ||
    Math.abs(sum(money.refunds) - money.refunded) > 0.5
  )
    return null;
  const after = sum(
    money.refunds.filter((row) => Date.parse(row.created_at!) > moment),
  );
  const before = money.refunded - after;
  if (!(after > 0)) return { amount: 0, share: 0, before };
  const givenUp = worthGivenUpSince(money, moment);
  if (givenUp === null) return null;
  const kept = money.captured - before;
  const worth = money.total + givenUp;
  const amount = Math.max(0, after - Math.max(0, kept - worth));
  if (!(amount > 0)) return { amount: 0, share: 0, before };
  const base = Math.min(kept, worth);
  return { amount, share: base > 0 ? Math.min(1, amount / base) : 1, before };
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
    ? { amount: input.refunded, share: 1, before: 0 }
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
  const refunded = since ? since.amount : input.refunded;
  // of the refunds the figure above counts: all of them, or only those after the closing
  const counted = (refund: DatedAmount) =>
    input.cancelled ||
    !since ||
    Date.parse(refund.created_at ?? "") > Date.parse(row.created_at);
  const bounced = input.refunds.filter((refund) => refund.sentBack);
  const sum = (rows: DatedAmount[]) =>
    rows.reduce((total, refund) => total + Number(refund.amount), 0);
  const sentBack = sum(bounced.filter(counted));
  const sentBackBefore = sum(bounced.filter((refund) => !counted(refund)));
  return {
    earned,
    taken,
    due: since ? Math.max(0, Math.min(outstanding, input.balance)) : 0,
    cancelled: input.cancelled,
    refunded,
    ...(sentBack > 0 && { sentBack: Math.min(sentBack, refunded) }),
    refundedBeforeClosing: since?.before ?? 0,
    ...(sentBackBefore > 0 && {
      sentBackBeforeClosing: Math.min(sentBackBefore, since?.before ?? 0),
    }),
    withdrawal: input.withdrawal,
    adjustable: !!since && !input.cancelled && !since.amount,
    undated: !since,
  };
}
