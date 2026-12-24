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
}

export interface PosReturnLineView {
  lineId: string;
  sku: string;
  productName: string;
  quantity: string;
  unit: string;
  /** The money given back for the line, whole forints. */
  gross: string;
  restock: boolean;
}

export interface PosReturnView {
  id: string;
  number: string;
  saleId: string;
  orderNumber: string;
  refundMethod: PosPaymentMethod;
  totalGross: string;
  note: string | null;
  performedByName: string | null;
  occurredAt: string;
  lines: PosReturnLineView[];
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

/** `GET /pos/sales/:id/returns` */
export interface PosSaleReturns {
  /** Why nothing can be returned from this sale; `null`: it can. */
  refusal: string | null;
  /**
   * `true`: the stock of this older sale cannot be split between its lines (a bundle whose make-up changed, or several bundles). Only
   * everything that is left can come back, at once, and every piece of it to the stock.
   */
  wholeOnly: boolean;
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
