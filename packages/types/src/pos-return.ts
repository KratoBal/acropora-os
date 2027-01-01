import { formatMoney } from "./number-format.js";
import { POS_REQUEST_KEY_PATTERN, type PosPaymentMethod } from "./pos.js";

/**
 * THE TILL RETURN (card 0beddccf). Lines of a recorded till sale, or a part of them, come back: the goods to the stock, the price
 * that was paid to the customer. The sale itself does not change; the return is its own record on its own day. An exchange is a
 * return and a new sale. The cash register's and the card terminal's own steps are done on those machines.
 */

export const POS_RETURN_NOTE_MAX = 500;

/** The key of one request at the till; the same key again gives the same return. */
export const POS_RETURN_KEY_PATTERN = POS_REQUEST_KEY_PATTERN;

export interface CreatePosReturnLineInput {
  /** `PosSaleLineDetail.id` */
  lineId: string;
  quantity: number;
  /** `false`: cannot be sold again, it does not go back to the stock; the note has to say why. */
  restock: boolean;
}

export interface CreatePosReturnInput {
  key: string;
  /** How the money went back; it may differ from how the sale was paid. */
  refundMethod: PosPaymentMethod;
  note?: string;
  lines: CreatePosReturnLineInput[];
  /**
   * What the till's screen said goes back. Required for a sale paid with points, and refused when it is not what the server counts: a
   * page opened before the points existed, or before another till took something back, would hand out the wrong money.
   */
  shown?: PosReturnBack;
}

/** What goes back for a return: money in whole forints, and whole points. */
export interface PosReturnBack {
  money: number;
  points: number;
}

export interface PosReturnLineView {
  lineId: string;
  sku: string;
  productName: string;
  quantity: string;
  unit: string;
  /** What the line is worth, whole forints; of a sale paid with points a part of it goes back in points (`PosReturnView.loyalty`). */
  gross: string;
  restock: boolean;
}

/** `RESOLVED`: a person put it right by hand. */
export type PosReturnLoyaltyState =
  "PENDING" | "DONE" | "DIVERGED" | "RESOLVED";

/** Why the points did not go back and will not by themselves. */
export type PosReturnLoyaltyReason = "NO_CUSTOMER" | "CONFLICT" | "GAVE_UP";

/** The part of a return that goes back in points. */
export interface PosReturnLoyalty {
  points: number;
  /** What the points were worth at the sale, whole forints. */
  gross: string;
  state: PosReturnLoyaltyState;
  reason: PosReturnLoyaltyReason | null;
}

export interface PosReturnView {
  id: string;
  number: string;
  saleId: string;
  orderNumber: string;
  refundMethod: PosPaymentMethod;
  /** What the goods are worth. */
  totalGross: string;
  /** The money given back: `totalGross` less what went back in points. */
  refundGross: string;
  /** `null`: nothing goes back in points. */
  loyalty: PosReturnLoyalty | null;
  note: string | null;
  performedByName: string | null;
  occurredAt: string;
  lines: PosReturnLineView[];
}

/** What went back to the customer, in words: "667 Ft", "667 Ft és 333 pont", "333 pont"; a free line gives "0 Ft". */
export function posReturnBackText({ money, points }: PosReturnBack): string {
  return [
    money > 0 || points === 0 ? formatMoney(String(money), "HUF") : null,
    points > 0 ? `${points} pont` : null,
  ]
    .filter(Boolean)
    .join(" és ");
}

/** One sold line, with what can still come back of it. */
export interface PosSaleReturnableLine {
  lineId: string;
  quantity: string;
  returnedQuantity: string;
  returnableQuantity: string;
  /** What was paid for the whole line, with every discount, whole forints. */
  paidGross: string;
  /** What is given back if all of `returnableQuantity` comes back, whole forints. */
  returnableGross: string;
}

/** The points a sale was partly paid with, as `posReturnBack` counts with them. */
export interface PosSaleReturnLoyalty {
  /** What was paid for the sale's lines together, money and points, whole forints. */
  paidGross: number;
  redeemedPoints: number;
  /** What one point was worth at the sale, whole forints. */
  pointValueHuf: number;
  /** What came back before. */
  returnedGross: number;
  returnedPoints: number;
  /**
   * `true`: the sale can only come back whole, at once. Only where a point was not worth 1 Ft: in parts, rounding would pay points out
   * as money. Nothing to do with the stock (`PosSaleReturns.wholeOnly`): a damaged piece can still be kept off the shelf.
   */
  atOnce: boolean;
}

/** `GET /pos/returns/loyalty-issues`: returns whose points have not got back, for a person to look at. */
export interface PosReturnLoyaltyIssue {
  returnId: string;
  number: string;
  saleId: string;
  orderNumber: string;
  occurredAt: string;
  points: number;
  state: "PENDING" | "DIVERGED";
  reason: PosReturnLoyaltyReason | null;
}

/** `GET /pos/sales/:id/returns` */
export interface PosSaleReturns {
  /** Why nothing can be returned from this sale; `null`: it can. */
  refusal: string | null;
  /**
   * `true`: the stock of this older sale cannot be split between its lines (a bundle whose make-up changed, or several bundles). Only
   * everything that is left can come back, at once, and every piece of it to the stock.
   */
  wholeOnly: boolean;
  /** `null`: the sale was paid with money only. */
  loyalty: PosSaleReturnLoyalty | null;
  lines: PosSaleReturnableLine[];
  /** Oldest first. */
  returns: PosReturnView[];
}

/** `GET /pos/returns`, newest first. */
export interface PosReturnListResponse {
  items: PosReturnView[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

/**
 * THE MONEY FOR `quantity` MORE PIECES OF ONE LINE, in whole forints. Counted together with what came back before, so the parts of a
 * line add up to exactly what was paid for it and the last part takes the rounding. The till's screen shows it, the server decides it.
 */
export function posReturnLineGross(line: {
  /** What was paid for the whole line (`posSalePaidLineGross`). */
  paidGross: number;
  soldQuantity: number;
  returnedQuantity: number;
  returnedGross: number;
  quantity: number;
}): number {
  const back = line.returnedQuantity + line.quantity;
  const due =
    back >= line.soldQuantity
      ? line.paidGross
      : Math.round((line.paidGross * back) / line.soldQuantity);
  return Math.max(0, due - line.returnedGross);
}

/**
 * WHAT OF A RETURN GOES BACK IN POINTS, AND WHAT IN MONEY (card 3b24c63d). The points' share of the goods' worth is the share they paid
 * of the sale, rounded down to whole points and counted together with the earlier returns: money and points together are always what
 * the goods are worth, and when everything is back, so is every point that was used.
 */
export function posReturnBack(
  loyalty: PosSaleReturnLoyalty | null,
  gross: number,
): PosReturnBack {
  if (!loyalty) return { money: gross, points: 0 };
  const due = Math.floor(
    (loyalty.redeemedPoints * (loyalty.returnedGross + gross)) /
      loyalty.paidGross,
  );
  const points = due - loyalty.returnedPoints;
  return { money: gross - points * loyalty.pointValueHuf, points };
}
