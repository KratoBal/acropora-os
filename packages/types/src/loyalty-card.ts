/**
 * THE DIGITAL LOYALTY CARD (card e295215d). The points live in the webshop's ledger, so an OS customer gets a webshop
 * customer: the one already linked, the one with the same e-mail address, or a new one without an account.
 */

/** How the OS customer got its webshop customer. */
export type LoyaltyCardLinkSource =
  "linked" | "registered" | "guest" | "created";

/** `POST /customers/:id/loyalty-card`: the customer asked for the card, recorded and linked. */
export interface LoyaltyCardRequestResult {
  requestId: string;
  requestedAt: string;
  email: string;
  medusaCustomerId: string;
  source: LoyaltyCardLinkSource;
}
