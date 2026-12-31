import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  navigationFeatures,
  quotesMenuOn,
  reefClubLinkingOn,
} from "./navigation-features.js";

describe("the quotes menu switch (#1582 P1, decision 3)", () => {
  it("is off by default and for any unknown value", () => {
    for (const value of [undefined, "", "off", "true", "1", "yes"])
      assert.equal(
        quotesMenuOn({ QUOTES_ENABLED: value }, "u1"),
        false,
        String(value),
      );
  });

  it("pilot: only the listed users; an empty list means nobody", () => {
    assert.equal(
      quotesMenuOn(
        { QUOTES_ENABLED: "pilot", QUOTES_PILOT_USER_IDS: "u2, u1" },
        "u1",
      ),
      true,
    );
    assert.equal(
      quotesMenuOn(
        { QUOTES_ENABLED: "pilot", QUOTES_PILOT_USER_IDS: "u2" },
        "u1",
      ),
      false,
    );
    assert.equal(quotesMenuOn({ QUOTES_ENABLED: "pilot" }, "u1"), false);
  });

  it("on: everyone (the permission still decides the entry)", () => {
    assert.equal(quotesMenuOn({ QUOTES_ENABLED: " ON " }, "anyone"), true);
  });

  it("reaches the served feature set", () => {
    assert.ok(navigationFeatures({ QUOTES_ENABLED: "on" }, "u1").has("quotes"));
    assert.ok(!navigationFeatures({}, "u1").has("quotes"));
  });
});

describe("the production switches before the 40524dac release (acrobot 34365)", () => {
  // MI PIROSÍT: ha a ReefClub-kód kiadása a cím VAGY a kapcsoló nélkül is élne; ha a kezdőlap-
  // szerkesztő a `true`-n kívül bármire bekapcsolna; ha a kapcsolók nem jutnának el a menübe.
  it("reefclub-linking needs the ReefClub address AND the explicit switch", () => {
    const url = "https://reefclub-staging.acropora.hu";
    assert.deepEqual(
      [
        reefClubLinkingOn({}),
        reefClubLinkingOn({ REEFCLUB_LINKING_ENABLED: "true" }),
        reefClubLinkingOn({ REEFCLUB_WEB_URL: url }),
        reefClubLinkingOn({
          REEFCLUB_WEB_URL: "  ",
          REEFCLUB_LINKING_ENABLED: "true",
        }),
        reefClubLinkingOn({
          REEFCLUB_WEB_URL: url,
          REEFCLUB_LINKING_ENABLED: "1",
        }),
        reefClubLinkingOn({
          REEFCLUB_WEB_URL: url,
          REEFCLUB_LINKING_ENABLED: "true",
        }),
      ],
      [false, false, false, false, false, true],
    );
  });

  it("the menu carries both only when they are on; production (no variable) has neither", () => {
    const off = navigationFeatures({}, "u1");
    assert.equal(off.has("homepage-content"), false);
    assert.equal(off.has("reefclub-linking"), false);
    assert.equal(off.has("webshop-coupons"), false);
    assert.equal(off.has("webshop-shipping-settings"), false);
    assert.equal(off.has("webshop-mail-events"), false);
    assert.equal(off.has("webshop-price-rules"), false);
    assert.equal(off.has("webshop-customer-texts"), false);
    assert.equal(off.has("webshop-gift-cards"), false);
    assert.equal(off.has("webshop-account-deletion"), false);
    assert.equal(off.has("ai-glossary"), false);
    assert.equal(off.has("loyalty-card"), false);
    const on = navigationFeatures(
      {
        MEDUSA_PROJECT_HOMEPAGE_CONTENT: "true",
        REEFCLUB_WEB_URL: "https://reefclub-staging.acropora.hu",
        REEFCLUB_LINKING_ENABLED: "true",
        MEDUSA_WEBSHOP_COUPONS: "true",
        MEDUSA_WEBSHOP_SHIPPING_SETTINGS: "true",
        MEDUSA_WEBSHOP_MAIL_EVENTS: "true",
        MEDUSA_WEBSHOP_PRICE_RULES: "true",
        MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "true",
        MEDUSA_WEBSHOP_GIFT_CARDS: "true",
        MEDUSA_ADMIN_URL: "https://shop.example.test",
        AI_GLOSSARY_EDITOR: "true",
        LOYALTY_CARD: "on",
      },
      "u1",
    );
    assert.equal(on.has("homepage-content"), true);
    assert.equal(on.has("reefclub-linking"), true);
    assert.equal(on.has("webshop-coupons"), true);
    assert.equal(on.has("webshop-shipping-settings"), true);
    assert.equal(on.has("webshop-mail-events"), true);
    assert.equal(on.has("webshop-price-rules"), true);
    assert.equal(on.has("webshop-customer-texts"), true);
    assert.equal(on.has("webshop-gift-cards"), true);
    assert.equal(on.has("webshop-account-deletion"), true);
    assert.equal(on.has("ai-glossary"), true);
    assert.equal(on.has("loyalty-card"), true);
    assert.equal(
      navigationFeatures(
        { MEDUSA_PROJECT_HOMEPAGE_CONTENT: "false" },
        "u1",
      ).has("homepage-content"),
      false,
    );
  });
});

// t-20261203-torzskartya-szoveg-eles (acrobot 65406): the Customer texts page holds the loyalty card's texts and images, so where the card
// is on the page exists even though the webshop's own texts (a write into the test shop) stay off.
describe("the Customer texts page's feature", () => {
  it("is on where the webshop texts' switch is, OR where the loyalty card is, and off with neither", () => {
    const has = (env: NodeJS.ProcessEnv) =>
      navigationFeatures(env, "u1").has("webshop-customer-texts");
    assert.equal(has({}), false);
    assert.equal(has({ MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "true" }), true);
    assert.equal(has({ LOYALTY_CARD: "on" }), true);
    assert.equal(has({ LOYALTY_CARD: "off" }), false);
    // only the exact words count (the same rule as each switch alone)
    assert.equal(
      has({ MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "1", LOYALTY_CARD: "true" }),
      false,
    );
  });

  it("the shop part is a feature of its own: on only where the webshop texts' switch is (the Settings tile reads it)", () => {
    const shop = (env: NodeJS.ProcessEnv) =>
      navigationFeatures(env, "u1").has("webshop-customer-texts-shop");
    assert.equal(shop({}), false);
    assert.equal(shop({ LOYALTY_CARD: "on" }), false);
    assert.equal(shop({ MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "true" }), true);
  });
});
