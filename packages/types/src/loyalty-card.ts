/**
 * THE DIGITAL LOYALTY CARD (card e295215d). The points live in the webshop's ledger, so an OS customer gets a webshop
 * customer: the one already linked, the one with the same e-mail address, or a new one without an account.
 */

/** How the OS customer got its webshop customer. */
export type LoyaltyCardLinkSource =
  "linked" | "registered" | "guest" | "created";

/** `POST /customers/:id/loyalty-card`: the customer asked for the card, recorded, linked, and the card mailed. */
export interface LoyaltyCardRequestResult {
  requestId: string;
  requestedAt: string;
  /** When the card mail was accepted by the sender. */
  sentAt: string;
  email: string;
  /** The number the card carries, as text and as the QR's payload. */
  customerNumber: string;
  /**
   * The webshop customer the card was linked to; `null` in UNAS mode (`POS_LOYALTY_UNAS`, source `unas`): the points live on the
   * UNAS balance by e-mail address, and the card request does not touch the webshop at all (acrobot 65354).
   */
  medusaCustomerId: string | null;
  source: LoyaltyCardLinkSource | "unas";
}

/**
 * THE CARD MAIL RE-SENT TO THOSE WHO GOT IT BEFORE THE PASS COULD UPDATE (card ec749b25). An Apple pass added before the
 * `webServiceURL` is in it never updates; the customer has to add the card again. `before` is the time the update release went live;
 * the OS does not store whether a customer opened the Apple link or added the pass, so the count is an UPPER BOUND, from the card mails
 * the sender accepted in the window (`from` to `before`), without the customers who have a registered device (they hold the new pass)
 * and those who got a card mail at or after `before` or already the re-sent one.
 */
export interface LoyaltyCardWalletRefreshPreview {
  from: string | null;
  before: string;
  /** Card mails (first requests) the sender accepted in the window. */
  mailsInWindow: number;
  /** The distinct active customers behind them. */
  customersInWindow: number;
  /** Of those: a device of theirs registered with the new pass, so they are not listed. */
  withRegisteredDevice: number;
  /** Of those: they got a card mail at or after `before` (a new request), so they are not listed. */
  mailedAfter: number;
  /** Of those: the re-sent mail already went to them, so they are not listed. */
  alreadyResent: number;
  /** The customers the re-send would reach. */
  candidates: number;
  /** The first of them, for a look before anybody confirms (customer number and name; the address is not shown). */
  list: {
    customerId: string;
    customerNumber: string;
    displayName: string;
    sentAt: string;
  }[];
  /** The most one send takes: a larger count is narrowed by the window first. */
  limit: number;
}

export interface LoyaltyCardWalletRefreshResult {
  requested: number;
  sent: number;
  /** Customers another send already holds (a send running at the same time, or one that has not expired), left for that send: they get exactly one mail. */
  skipped: number;
  /** Customers whose mail did not go out: the customer number and the failure's kind (never its text). */
  failed: { customerNumber: string; kind: string }[];
}
