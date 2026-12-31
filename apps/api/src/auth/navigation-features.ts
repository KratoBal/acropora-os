import { accountDeletionAvailable } from "../webshop-account-deletion/webshop-account-deletion.service.js";
import type { NavigationFeature } from "@acropora/types";

import { homepageProjectionAllowed } from "../homepage-content/homepage-content.service.js";
import { couponsAllowed } from "../webshop-coupons/webshop-coupons.service.js";
import { mailEventsAllowed } from "../webshop-mail-events/webshop-mail-events.service.js";
import { shippingSettingsAllowed } from "../webshop-shipping-settings/webshop-shipping-settings.service.js";
import { priceRulesAllowed } from "../webshop-price-rules/webshop-price-rules.service.js";
import { aiGlossaryAllowed } from "../ai-glossary/ai-glossary.service.js";
import { loyaltyCardOn } from "../loyalty-card/loyalty-card.switch.js";
import {
  customerTextsAllowed,
  loyaltyCardTextsAvailable,
} from "../webshop-customer-texts/webshop-customer-texts.service.js";
import { giftCardsAllowed } from "../webshop-gift-cards/webshop-gift-cards.service.js";
import {
  enrichmentAvailabilityFor,
  pilotUserIds,
} from "../products/enrichment/enrichment-availability.js";

export const NAVIGATION_ENV = Symbol("NAVIGATION_ENV");

/**
 * THE SERVER SWITCHES THE MENU WAITS ON, for one user. Read here, on the
 * server only; the client learns the result from the menu it is served.
 *
 *   jev-product-enrichment   the JEV product check is available to this user:
 *                            `JEV_PRODUCT_ENRICHMENT` is not `off`, and in
 *                            `benchmark` / `review` the user is on
 *                            `JEV_PILOT_USER_IDS` (PD-013)
 *   quotes                   the quote module's menu (#1582 P1, decision 3):
 *                            `QUOTES_ENABLED` is `on` (everyone), or `pilot`
 *                            and the user is on `QUOTES_PILOT_USER_IDS` (an
 *                            empty list means nobody); anything else is off.
 *                            It hides the MENU only: the API is guarded by the
 *                            quotes.* permissions, not by this switch.
 *   homepage-content         the web shop home page editor: the environment
 *                            may write the test shop (`MEDUSA_PROJECT_HOMEPAGE_CONTENT=true`).
 *                            The API endpoints follow the same switch (404 off).
 *   reefclub-linking         issuing ReefClub codes: `reefClubLinkingOn`. The
 *                            endpoints follow the same switch (404 off).
 *   webshop-coupons          the web shop's coupons: the environment may write
 *                            the test shop (`MEDUSA_WEBSHOP_COUPONS=true`). The
 *                            endpoints follow the same switch (404 off).
 *   webshop-shipping-settings the web shop's shipping fees and the payment
 *                            methods per shipping method: the environment may
 *                            write the test shop (`MEDUSA_WEBSHOP_SHIPPING_SETTINGS=true`).
 *                            The endpoints follow the same switch (404 off).
 *   webshop-mail-events      the web shop's customer mail switches (one per event):
 *                            the environment may write the test shop
 *                            (`MEDUSA_WEBSHOP_MAIL_EVENTS=true`). The endpoints
 *                            follow the same switch (404 off).
 *   webshop-price-rules      the web shop's loyalty redemption and Omnibus
 *                            threshold: the environment may write the test shop
 *                            (`MEDUSA_WEBSHOP_PRICE_RULES=true`). The endpoints
 *                            follow the same switch (404 off).
 *   webshop-customer-texts   the Customer texts page: the environment may write
 *                            the test shop's overrides
 *                            (`MEDUSA_WEBSHOP_CUSTOMER_TEXTS=true`), OR the
 *                            loyalty card is on (`LOYALTY_CARD=on`: the card's
 *                            texts and images live on the page, in the OS's own
 *                            database). The webshop's texts and their endpoints
 *                            follow the webshop switch alone (404 off).
 *   webshop-customer-texts-shop the webshop's own texts are on that page too
 *                            (`MEDUSA_WEBSHOP_CUSTOMER_TEXTS=true`): the Settings
 *                            tile describes the whole page only then.
 *   webshop-gift-cards       the web shop's gift cards: issuing, the list, the
 *                            ledger, disabling (`MEDUSA_WEBSHOP_GIFT_CARDS=true`).
 *                            The endpoints follow the same switch (404 off).
 *   webshop-account-deletion deleting a webshop account at the customer's request:
 *                            wherever there is a webshop (`MEDUSA_ADMIN_URL`), no
 *                            switch of its own. The endpoints follow it (404 off).
 *   ai-glossary              the AI service's aquarium glossary editor: history,
 *                            one version, save (`AI_GLOSSARY_EDITOR=true`). The
 *                            endpoints follow the same switch (404 off).
 *   loyalty-card             the digital loyalty card: the customer page's panel
 *                            and the POS customer field (`LOYALTY_CARD=on`; off
 *                            until the live release, acrobot 65143). The card
 *                            endpoint and the POS lookup follow it (404 off), and
 *                            a sale earns no points while it is off.
 */
export function navigationFeatures(
  env: NodeJS.ProcessEnv,
  userId: string,
): ReadonlySet<NavigationFeature> {
  const features = new Set<NavigationFeature>();
  if (enrichmentAvailabilityFor(env, userId) !== "off")
    features.add("jev-product-enrichment");
  if (quotesMenuOn(env, userId)) features.add("quotes");
  if (homepageProjectionAllowed(env)) features.add("homepage-content");
  if (reefClubLinkingOn(env)) features.add("reefclub-linking");
  if (couponsAllowed(env)) features.add("webshop-coupons");
  if (shippingSettingsAllowed(env)) features.add("webshop-shipping-settings");
  if (mailEventsAllowed(env)) features.add("webshop-mail-events");
  if (priceRulesAllowed(env)) features.add("webshop-price-rules");
  // the page exists where the webshop texts may be written (test) OR the loyalty card is on (its texts and images live there)
  if (loyaltyCardTextsAvailable(env)) features.add("webshop-customer-texts");
  // the webshop's own texts are on that page too (the test OS): the Settings tile describes the whole page only then
  if (customerTextsAllowed(env)) features.add("webshop-customer-texts-shop");
  if (giftCardsAllowed(env)) features.add("webshop-gift-cards");
  if (accountDeletionAvailable(env)) features.add("webshop-account-deletion");
  if (aiGlossaryAllowed(env)) features.add("ai-glossary");
  if (loyaltyCardOn(env)) features.add("loyalty-card");
  return features;
}

/**
 * ISSUING A REEFCLUB CODE IS ON (acrobot 34365): the ReefClub's web address is set AND the explicit
 * switch says `true`. Production has neither: the code would invite a customer to a service that does
 * not run there, and the e-mail's link would fall back to `http://localhost:3005` (`reefclub-mail.ts`).
 */
export function reefClubLinkingOn(env: NodeJS.ProcessEnv): boolean {
  return (
    Boolean(env.REEFCLUB_WEB_URL?.trim()) &&
    env.REEFCLUB_LINKING_ENABLED === "true"
  );
}

export function quotesMenuOn(env: NodeJS.ProcessEnv, userId: string): boolean {
  const mode = (env.QUOTES_ENABLED ?? "").trim().toLowerCase();
  if (mode === "on") return true;
  if (mode === "pilot")
    return pilotUserIds(env.QUOTES_PILOT_USER_IDS).has(userId);
  return false;
}
