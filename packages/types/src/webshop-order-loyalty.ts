/**
 * THE WEB SHOP CUSTOMER'S LOYALTY POINTS, AS THE ORDER PAGE SHOWS THEM (card dfb79916, second slice).
 *
 * The ledger lives in the shop (Medusa module `loyalty`, commerce #808): the OS reads the balance and the newest rows,
 * and credits or debits by hand through the shop's admin route. The OS keeps nothing of its own: there is no copy of the
 * balance here that could drift from the shop's.
 *
 * `available: false` means there are no points to show: the order was placed without an account (a guest has no
 * ledger), so the page says so instead of a zero that would read as "has no points".
 */
export const WEBSHOP_LOYALTY_REASON_MAX = 500;
export const WEBSHOP_LOYALTY_POINTS_MAX = 10_000_000;

export interface WebshopLoyaltyEntry {
  id: string;
  /** `accrual`, `redemption`, `adjustment` or `reversal` */
  kind: string;
  /** signed whole points: a credit is positive */
  points: number;
  orderId: string | null;
  reason: string;
  actor: string;
  createdAt: string;
}

/**
 * Points an order earned that the customer still holds although the order was cancelled, money went back to their card,
 * or a withdrawal declaration arrived. A signal and one button: nothing is taken without a colleague.
 */
export interface WebshopLoyaltyTakeBack {
  /** what the order earned */
  earned: number;
  /** already taken back through this signal */
  taken: number;
  /** what one click takes now; never more than the balance. `0`: already spent, or no amount can be computed */
  due: number;
  cancelled: boolean;
  /** money given back to the customer that the points do not reflect yet, in the order's currency */
  refunded: number;
  /** of `refunded`, what the bank sent back and nobody has put right yet: the customer does not have it */
  sentBack?: number;
  /** given back before the order was closed: the points were computed without it */
  refundedBeforeClosing: number;
  /** of `refundedBeforeClosing`, what the bank sent back and nobody has put right yet */
  sentBackBeforeClosing?: number;
  withdrawal: boolean;
  /** fewer than `due` may be taken: a withdrawal with no refund to compute a share from */
  adjustable: boolean;
  /** whether the points already reflect the refund cannot be told */
  undated: boolean;
}

export type WebshopOrderLoyalty =
  | { available: false }
  | {
      available: true;
      balance: number;
      entries: WebshopLoyaltyEntry[];
      /** missing: nothing to take back */
      takeBack?: WebshopLoyaltyTakeBack;
    };

/** A manual credit (positive) or debit (negative). The reason is required: a movement nobody can explain gets disputed. */
export interface WebshopLoyaltyAdjustmentInput {
  points: number;
  reason: string;
}

export interface WebshopLoyaltyAdjustmentResult {
  /** the balance after the movement */
  balance: number;
  /** `false`: the same request had already been stored (a retry), nothing was added */
  created: boolean;
  loyalty: WebshopOrderLoyalty;
}

/** `Number.isSafeInteger` and the bound, one definition for the form, the DTO and the service. */
export function isLoyaltyPoints(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value !== 0 &&
    Math.abs(value) <= WEBSHOP_LOYALTY_POINTS_MAX
  );
}
