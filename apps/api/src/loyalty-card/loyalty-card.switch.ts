/**
 * THE LOYALTY CARD'S SWITCH (acrobot 65143, before the live release). The card, the POS customer field, the store sale's points and
 * their retries all talk to the webshop's ledger, and production's OS points at the TEST webshop and would mail a customer a text
 * that is not approved yet. So the whole card is off unless `LOYALTY_CARD` is exactly `on`; the stage turns it on, production
 * leaves it off. It is the parent of `POS_LOYALTY_REDEMPTION` and `LOYALTY_WALLET`: with the card off, neither has anything to act on.
 */
export const loyaltyCardOn = (env: NodeJS.ProcessEnv): boolean =>
  env.LOYALTY_CARD?.trim() === "on";

/** The environment the loyalty card reads its switch from; tests hand their own, the app gets `process.env`. */
export const LOYALTY_CARD_ENV = Symbol("LOYALTY_CARD_ENV");

/** The one sentence a switched-off card answers with (404, like the other server switches' endpoints). */
export const LOYALTY_CARD_OFF_MESSAGE =
  "A digitális törzskártya ezen a rendszeren ki van kapcsolva.";
