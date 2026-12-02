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
  medusaCustomerId: string;
  source: LoyaltyCardLinkSource;
}
