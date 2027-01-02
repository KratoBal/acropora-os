import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  WEBSHOP_MAIL_KEYS,
  WEBSHOP_MAIL_SAMPLE_FACTS,
  mailMinutes,
  parseWebshopMailFacts,
  webshopAcclimationValue,
  type WebshopMailFacts,
} from "@acropora/types";

import { webshopDefaultTemplate } from "./webshop-mail.content.js";
import { renderWebshopMail } from "./webshop-mail.render.js";

/*
  THE WHOLE PATH, WITH THE REAL SANITIZER: default template, the webshop's
  facts, values escaped, sanitized, blocks inserted, framed. The prompt's own
  test case (point 27): "Feladtuk a csomagodat", with tracking and a point.
*/
const SHIPPED: WebshopMailFacts = {
  template: "order-shipped",
  shipped: {
    display_id: 38,
    carrier: "foxpost",
    destination_title: "FOXPOST – Auchan Aquincum automata",
    destination_address: "1033 Budapest, Szentendrei út 115.",
    gls_point: false,
    tracking_number: "CLFOX0000000038",
    tracking_url: "https://foxpost.hu/csomagkovetes/?code=CLFOX0000000038",
    items: [
      { title: "Hanna HI780-25 pH reagens", quantity: 1 },
      { title: "Só <script>alert(1)</script>", quantity: 2 },
    ],
    cod_amount: 39400,
    foxpost_logo_url: "https://acropora.hu/images/foxpost-packeta-group.png",
  },
};

const template = (key: string) => {
  const t = webshopDefaultTemplate(key);
  if (!t) throw new Error(`no default for ${key}`);
  return t;
};

describe("renderWebshopMail", () => {
  it("the shipped mail: today's wording, the blocks, the frame, and no script", () => {
    const mail = renderWebshopMail(template("WEBSHOP_ORDER_SHIPPED"), SHIPPED);
    assert.equal(mail.ok, true);
    if (!mail.ok) return;
    assert.equal(mail.subject, "Feladtuk a csomagodat (#38)");
    assert.equal(
      mail.text,
      [
        "CSOMAG FELADVA",
        "Feladtuk a csomagodat",
        "Rendelés: #38",
        "A csomagodat átadtuk a szállítónak. Az alábbi adatokkal tudod követni.",
        [
          "Foxpost átvételi pont",
          "FOXPOST – Auchan Aquincum automata · 1033 Budapest, Szentendrei út 115.",
          "Csomagszám: CLFOX0000000038",
          "Csomag követése: https://foxpost.hu/csomagkovetes/?code=CLFOX0000000038",
        ].join("\n"),
        "ÁTVÉTELKOR FIZETENDŐ: 39 400 Ft",
        "A csomagban:\n- Hanna HI780-25 pH reagens × 1\n- Só <script>alert(1)</script> × 2",
        "Kérdésed van? Írj nekünk: webshop@acropora.hu",
        "Acropora tengeri akvarisztika",
      ].join("\n\n"),
    );
    assert.match(mail.html, /^<!DOCTYPE html>/);
    assert.match(
      mail.html,
      /<img src="https:\/\/acropora\.hu\/images\/foxpost-packeta-group\.png"/,
    );
    assert.match(mail.html, />Csomag követése<\/a>/);
    assert.match(mail.html, /ÁTVÉTELKOR FIZETENDŐ<\/p>/);
    assert.match(mail.html, /Só &lt;script&gt;alert\(1\)&lt;\/script&gt; × 2/);
    assert.doesNotMatch(mail.html, /<script/);
    assert.doesNotMatch(mail.html, /ACROPORABLOCK|\{\{/);
  });

  /*
    WHAT TURNS THIS RED (commerce V0.3, the withdrawal acknowledgement; the wording is a DRAFT on Balázs's list). The mail
    not carrying the order, the declaration's reference, the name it was signed with or the day it came in; the name or
    the reference not escaped (a customer's name is typed text); a deadline, a statutory sentence or an outcome (refund,
    exchange) creeping into the text in either language (those are the owner's and the lawyer's words); the English
    twin missing; the facts parser accepting a declaration with no lines, a bad time or a non-text line id.
  */
  it("the withdrawal acknowledgement: the order, the reference, the name and the day; no deadline, no outcome, no statutory wording", () => {
    const facts: WebshopMailFacts = {
      template: "withdrawal-received",
      display_id: 1042,
      withdrawal_id: "ordwd_01ABC",
      declared_name: "Kiss <b>Anna</b>",
      item_ids: ["item_1"],
      received_at: "2026-11-09T12:00:00.000Z",
    };
    const hu = renderWebshopMail(
      template("WEBSHOP_WITHDRAWAL_RECEIVED"),
      facts,
    );
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(
      hu.subject,
      "Megkaptuk az elállási nyilatkozatodat (ordwd_01ABC)",
    );
    assert.match(hu.text, /a #1042 rendelésről\./);
    assert.match(hu.text, /azonosítója: ordwd_01ABC\./);
    assert.match(hu.text, /Kiss <b>Anna<\/b> nevével/);
    assert.match(hu.html, /Kiss &lt;b&gt;Anna&lt;\/b&gt;/);
    assert.doesNotMatch(hu.html, /<b>Anna/);
    assert.match(hu.text, /2026\. november 9\./);
    const en = renderWebshopMail(template("WEBSHOP_WITHDRAWAL_RECEIVED_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(
      en.subject,
      "We have received your withdrawal declaration (ordwd_01ABC)",
    );
    assert.match(en.text, /about order #1042\./);
    assert.match(en.text, /reference is ordwd_01ABC\./);
    assert.match(en.text, /9 November 2026/);
    // no deadline, no promised outcome, no statutory sentence in either language
    for (const text of [hu.text, en.text])
      assert.doesNotMatch(
        text.toLowerCase(),
        /\d+\s*(nap|óra|munkanap|day|hour)|visszat[ée]r|refund|csere|replace|korm\.|45\/2014|14 nap/,
      );
    assert.equal(
      WEBSHOP_MAIL_KEYS["withdrawal-received"],
      "WEBSHOP_WITHDRAWAL_RECEIVED",
    );
  });

  /*
    THE LINES' TITLES IN THE ACKNOWLEDGEMENT (V0.3, card 3c292c56). WHAT TURNS THIS RED: the titles not rendered as a list in
    both languages; a title's markup passing unescaped; the paragraph left behind (an empty gap) when the shop sends no
    titles; a bad `item_titles` (not a list, a non-text entry, an empty one) refusing the mail instead of being dropped (the
    acknowledgement is a legal one and must go out); the titles not trimmed or not capped.
  */
  it("the withdrawal acknowledgement lists the lines' titles, escaped, in both languages, and leaves no gap without them", () => {
    const facts: WebshopMailFacts = {
      template: "withdrawal-received",
      display_id: 1042,
      withdrawal_id: "ordwd_01ABC",
      declared_name: "Kiss Anna",
      item_ids: ["item_1", "item_2"],
      item_titles: ["Kék <i>korall</i>", "Tengeri só 20 kg"],
      received_at: "2026-11-09T12:00:00.000Z",
    };
    for (const [key, locale] of [
      ["WEBSHOP_WITHDRAWAL_RECEIVED", "hu"],
      ["WEBSHOP_WITHDRAWAL_RECEIVED_EN", "en"],
    ] as const) {
      const mail = renderWebshopMail(template(key), { ...facts, locale });
      assert.equal(mail.ok, true, key);
      if (!mail.ok) return;
      assert.match(mail.html, /<li>Kék &lt;i&gt;korall&lt;\/i&gt;<\/li>/, key);
      assert.doesNotMatch(mail.html, /<i>korall/, key);
      assert.match(mail.html, /<li>Tengeri só 20 kg<\/li>/, key);
      assert.match(mail.text, /- Kék <i>korall<\/i>\n- Tengeri só 20 kg/, key);
      // the list stands between the first sentence and the reference, in its own place
      assert.ok(mail.html.indexOf("<ul") > mail.html.indexOf("#1042"), key);
      assert.ok(
        mail.html.indexOf("<ul") < mail.html.indexOf("ordwd_01ABC"),
        key,
      );
      const { item_titles: _omitted, ...without } = facts;
      const bare = renderWebshopMail(template(key), { ...without, locale });
      assert.equal(bare.ok, true, key);
      if (!bare.ok) return;
      assert.doesNotMatch(bare.html, /<ul|<p>\s*<\/p>/, key);
      assert.doesNotMatch(bare.text, /^- /m, key);
    }
  });

  it("the withdrawal facts: the titles are decoration: bad ones are dropped, the mail is never refused for them", () => {
    const sample = WEBSHOP_MAIL_SAMPLE_FACTS["withdrawal-received"];
    assert.equal(parseWebshopMailFacts("withdrawal-received", sample).ok, true);
    const titles = (value: unknown) => {
      const parsed = parseWebshopMailFacts("withdrawal-received", {
        ...sample,
        item_titles: value,
      });
      assert.equal(parsed.ok, true, JSON.stringify(value));
      return parsed.ok && parsed.facts.template === "withdrawal-received"
        ? parsed.facts.item_titles
        : undefined;
    };
    assert.deepEqual(titles(["  Egy  ", "", 3, null, "Kettő"]), [
      "Egy",
      "Kettő",
    ]);
    assert.equal(titles("nem lista"), undefined);
    assert.equal(titles([]), undefined);
    assert.equal(titles(["", "  "]), undefined);
    assert.equal(titles(["x".repeat(400)])?.[0]?.length, 300);
    assert.equal(
      titles(Array.from({ length: 60 }, (_, i) => `t${i}`))?.length,
      50,
    );
    const missing = parseWebshopMailFacts("withdrawal-received", {
      ...sample,
      item_titles: undefined,
    });
    assert.equal(missing.ok, true);
  });

  it("the withdrawal facts: the sample parses, and a declaration with no lines, a bad time or a non-text line id is refused", () => {
    const sample = WEBSHOP_MAIL_SAMPLE_FACTS["withdrawal-received"];
    assert.equal(parseWebshopMailFacts("withdrawal-received", sample).ok, true);
    const bad = (over: Record<string, unknown>) =>
      parseWebshopMailFacts("withdrawal-received", { ...sample, ...over });
    assert.equal(bad({ item_ids: [] }).ok, false);
    assert.equal(bad({ item_ids: [1] }).ok, false);
    assert.equal(bad({ item_ids: [""] }).ok, false);
    assert.equal(bad({ received_at: "nem ido" }).ok, false);
    assert.equal(bad({ declared_name: "" }).ok, false);
    assert.equal(bad({ withdrawal_id: "" }).ok, false);
  });

  it("the problem report acknowledgement: the order, the case reference, a colleague will be in touch, no promise", () => {
    const facts: WebshopMailFacts = {
      template: "problem-report-received",
      display_id: 1042,
      report_id: "ordprb_01ABC",
    };
    const hu = renderWebshopMail(
      template("WEBSHOP_PROBLEM_REPORT_RECEIVED"),
      facts,
    );
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Megkaptuk a bejelentésedet (ordprb_01ABC)");
    assert.match(hu.text, /megkaptuk a bejelentésedet a #1042 rendelésről\./);
    assert.match(hu.text, /Az ügy azonosítója: ordprb_01ABC\./);
    assert.match(hu.text, /Kollégánk hamarosan jelentkezik\./);
    const en = renderWebshopMail(
      template("WEBSHOP_PROBLEM_REPORT_RECEIVED_EN"),
      { ...facts, locale: "en" },
    );
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "We have received your report (ordprb_01ABC)");
    assert.match(en.text, /about order #1042\./);
    assert.match(en.text, /The case reference is ordprb_01ABC\./);
    assert.match(en.text, /A colleague will be in touch shortly\./);
    // no deadline, no guarantee, no outcome in either language
    for (const text of [hu.text, en.text])
      assert.doesNotMatch(
        text.toLowerCase(),
        /\d+\s*(nap|óra|day|hour)|garanci|warrant|refund|visszat[ée]r|replace|csere/,
      );
  });

  it("the newsletter's confirmation: the button confirms, the link's last day, the leaving link, in both languages", () => {
    const facts: WebshopMailFacts = {
      template: "newsletter-confirm",
      customer_name: "Kiss Anna",
      order_created_at: null,
      order_view_url: null,
      confirm_url: "https://shop.example/hu/hirlevel/megerosites?token=AbC_9",
      unsubscribe_url:
        "https://shop.example/hu/hirlevel/leiratkozas?token=XyZ-1",
      expires_at: "2026-11-16T15:00:00.000Z",
    };
    const hu = renderWebshopMail(template("WEBSHOP_NEWSLETTER_CONFIRM"), facts);
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Erősítsd meg a feliratkozásodat a hírlevelünkre");
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/hirlevel\/megerosites\?token=AbC_9"[^>]*>A feliratkozás megerősítéséhez kattints IDE »<\/a>/,
    );
    // Balázs's UNAS text (2026-12-17, text 9), word for word
    assert.match(hu.text, /Most már te is a VIP listánkon vagy!/);
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/hirlevel\/leiratkozas\?token=XyZ-1"[^>]*>IDE kattintva »<\/a>/,
    );
    assert.match(hu.text, /A link 2026\. november 16\. végéig működik\./);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const en = renderWebshopMail(template("WEBSHOP_NEWSLETTER_CONFIRM_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Confirm your subscription to our newsletter");
    assert.match(en.text, /The link works until 16 November 2026\./);
    assert.match(en.html, />Click HERE to confirm your subscription »<\/a>/);
    assert.match(en.html, />clicking HERE »<\/a>/);
  });

  /*
    THE ACCOUNT MAILS (card cdb171a9; Balázs's UNAS texts 1, 2 and 10). WHAT TURNS THIS RED: the registration mail promising loyalty points the account does not have (no bonus: no sentence);
    the customer's data missing from the registration or the change mail (contact, billing, shipping), or an empty address printed as a heading; the greeting without the name; the password notice without
    the forgot-password link; the leaving mail carrying a button nobody needs; an English twin that is not English; any unfilled placeholder.
  */
  const customer = {
    name: "Kiss Márta",
    email: "marta@example.hu",
    phone: "+36 20 123 4567",
    billing: {
      name: "Kiss Márta",
      company: "Minta Kft.",
      tax_id: "12345678-1-42",
      line1: "Minta utca 12.",
      postal_code: "1111",
      city: "Budapest",
      country: "Magyarország",
    },
    shipping: null,
  };
  it("the registration mail greets, lists the data the account holds and the bonus it really got, in both languages", () => {
    const facts: WebshopMailFacts = {
      template: "customer-registered",
      customer_name: "Kiss Márta",
      order_created_at: null,
      order_view_url: null,
      customer,
      loyalty_points: 500,
    };
    const hu = renderWebshopMail(
      template("WEBSHOP_CUSTOMER_REGISTERED"),
      facts,
    );
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.match(hu.text, /Kedves Kiss Márta!/);
    assert.match(hu.text, /marta@example\.hu/);
    assert.match(hu.text, /\+36 20 123 4567/);
    assert.match(hu.text, /Minta Kft\. \(adószám: 12345678-1-42\)/);
    assert.match(hu.text, /1111 Budapest/);
    assert.match(hu.text, /Számlázási cím/);
    assert.doesNotMatch(hu.text, /Szállítási cím/);
    assert.match(hu.text, /500 hűségpontot ajándékozunk/);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const none = renderWebshopMail(template("WEBSHOP_CUSTOMER_REGISTERED"), {
      ...facts,
      loyalty_points: null,
      customer_name: null,
    } as WebshopMailFacts);
    assert.equal(none.ok, true);
    if (!none.ok) return;
    assert.doesNotMatch(none.text, /hűségpont/);
    assert.match(none.text, /Kedves vásárlónk!/);
    const en = renderWebshopMail(template("WEBSHOP_CUSTOMER_REGISTERED_EN"), {
      ...facts,
      locale: "en",
    } as WebshopMailFacts);
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.match(en.text, /Dear Kiss Márta,/);
    assert.match(en.text, /Billing address/);
    assert.match(en.text, /500 loyalty points/);
  });

  it("the data change mail shows the data as it stands; the password and the leaving notices say what they must", () => {
    const changed = renderWebshopMail(template("WEBSHOP_CUSTOMER_UPDATED"), {
      template: "customer-updated",
      customer_name: "Kiss Márta",
      order_created_at: null,
      order_view_url: null,
      customer,
    } as WebshopMailFacts);
    assert.equal(changed.ok, true);
    if (!changed.ok) return;
    assert.match(changed.text, /Az adataid újra csúcsformában vannak/);
    assert.match(changed.text, /Minta utca 12\./);
    const pw = renderWebshopMail(template("WEBSHOP_PASSWORD_CHANGED"), {
      template: "password-changed",
      customer_name: null,
      order_created_at: null,
      order_view_url: null,
      forgot_password_url: "https://shop.example/hu/elfelejtett-jelszo",
    } as WebshopMailFacts);
    assert.equal(pw.ok, true);
    if (!pw.ok) return;
    assert.equal(pw.subject, "Megváltozott a jelszavad");
    assert.match(
      pw.html,
      /href="https:\/\/shop\.example\/hu\/elfelejtett-jelszo"/,
    );
    const left = renderWebshopMail(
      template("WEBSHOP_NEWSLETTER_UNSUBSCRIBED"),
      {
        template: "newsletter-unsubscribed",
        customer_name: null,
        order_created_at: null,
        order_view_url: null,
      } as WebshopMailFacts,
    );
    assert.equal(left.ok, true);
    if (!left.ok) return;
    assert.match(left.text, /Leiratkozott hírlevelünkről\./);
    assert.doesNotMatch(left.html, /<a /);
    const enLeft = renderWebshopMail(
      template("WEBSHOP_NEWSLETTER_UNSUBSCRIBED_EN"),
      {
        template: "newsletter-unsubscribed",
        customer_name: null,
        order_created_at: null,
        order_view_url: null,
        locale: "en",
      } as WebshopMailFacts,
    );
    assert.equal(enLeft.ok, true);
    if (!enLeft.ok) return;
    assert.match(enLeft.text, /unsubscribed from our newsletter/);
  });

  /*
    THE ACCOUNT DELETION MAIL (commerce #1153, #1155; Balázs's UNAS text 4). WHAT TURNS THIS RED: the formal greeting lost ("Tisztelt", not "Kedves"), or a
    nameless account reading "Tisztelt !"; the sentence missing; a link to the account that no longer exists; an English twin that is not English; any
    unfilled placeholder.
  */
  it("the account deletion mail addresses formally, with or without a name, says the account is gone and links nowhere, in both languages", () => {
    const facts = {
      template: "customer-deleted",
      customer_name: "Kiss Márta",
      order_created_at: null,
      order_view_url: null,
    } as WebshopMailFacts;
    const hu = renderWebshopMail(template("WEBSHOP_CUSTOMER_DELETED"), facts);
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Töröltük a vásárlói fiókodat");
    assert.match(hu.text, /Tisztelt Kiss Márta!/);
    assert.match(
      hu.text,
      /Töröltük felhasználói fiókját az Acropora áruházból\./,
    );
    assert.doesNotMatch(hu.html, /<a /);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const nameless = renderWebshopMail(template("WEBSHOP_CUSTOMER_DELETED"), {
      ...facts,
      customer_name: null,
    } as WebshopMailFacts);
    assert.equal(nameless.ok, true);
    if (!nameless.ok) return;
    assert.match(nameless.text, /Tisztelt Vásárlónk!/);
    assert.doesNotMatch(nameless.text, /Tisztelt !/);
    const en = renderWebshopMail(template("WEBSHOP_CUSTOMER_DELETED_EN"), {
      ...facts,
      locale: "en",
    } as WebshopMailFacts);
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.match(en.text, /Dear Kiss Márta,/);
    assert.match(en.text, /deleted your customer account/);
  });

  /*
    THE TWO STATUSES THAT HAD NO MAIL (card cdb171a9; nautilus B2, B3; Balázs 2026-12-17: "a vásárlónál is bejelölt esetekben küldünk levelet"). WHAT TURNS
    THIS RED: the stocking mail without Balázs's sentence (typo included: it is on his list, nobody fixes it silently); the unsuccessful close saying
    "one step closer" (untrue for a closed order); either without the order's items; an English twin that is not English.
  */
  it("the stocking and the unsuccessful close mails carry the order, in both languages", () => {
    const order = {
      display_id: 211,
      items: [
        { title: "Aquaforest Reef Salt 22 kg", quantity: 1, total: 28900 },
      ],
      shipping: [{ name: "GLS házhoz", amount: 1990 }],
      total: 30890,
      payment: "ONLINE_CARD" as const,
    };
    const base = {
      customer_name: "Kiss Anna",
      order_created_at: "2026-12-17T09:00:00.000Z",
      order_view_url: null,
    };
    const stocking = renderWebshopMail(template("WEBSHOP_ORDER_STOCKING"), {
      ...base,
      template: "order-status-stocking",
      order,
    } as WebshopMailFacts);
    assert.equal(stocking.ok, true);
    if (!stocking.ok) return;
    assert.equal(stocking.subject, "Egy lépéssel közelebb a rendelésed (#211)");
    assert.match(stocking.text, /Igen, jól olvastad!/);
    assert.match(stocking.text, /egy lépéssel közelebb közelebb került hozzád/);
    assert.match(stocking.text, /Aquaforest Reef Salt 22 kg/);
    const closed = renderWebshopMail(
      template("WEBSHOP_ORDER_CLOSED_UNSUCCESSFULLY"),
      {
        ...base,
        template: "order-status-closed_unsuccessfully",
        order,
        refunds: [{ kind: "card", amount: 30890, done: true }],
      } as WebshopMailFacts,
    );
    assert.equal(closed.ok, true);
    if (!closed.ok) return;
    assert.equal(
      closed.subject,
      "A rendelésedet nem tudtuk teljesíteni (#211)",
    );
    assert.match(closed.text, /nem tudtuk teljesíteni, ezért lezártuk/);
    // a charged card (card 3d48e648): what goes back, never that a hold is released
    assert.match(
      closed.text,
      /Visszatérítettük a bankkártyádra: 30\s?890 Ft[\s\S]*Hogy a bankod[\s\S]*A rendelésed/,
    );
    assert.doesNotMatch(closed.text, /zárol/);
    assert.doesNotMatch(closed.text, /közelebb/);
    assert.match(closed.text, /Aquaforest Reef Salt 22 kg/);
    for (const html of [stocking.html, closed.html])
      assert.doesNotMatch(html, /ACROPORABLOCK|\{\{/);
    const enStocking = renderWebshopMail(
      template("WEBSHOP_ORDER_STOCKING_EN"),
      {
        ...base,
        locale: "en",
        template: "order-status-stocking",
        order,
      } as WebshopMailFacts,
    );
    assert.equal(enStocking.ok, true);
    if (!enStocking.ok) return;
    assert.equal(enStocking.subject, "Your order is a step closer (#211)");
    assert.match(enStocking.text, /Yes, you read that right!/);
    const enClosed = renderWebshopMail(
      template("WEBSHOP_ORDER_CLOSED_UNSUCCESSFULLY_EN"),
      {
        ...base,
        locale: "en",
        template: "order-status-closed_unsuccessfully",
        order,
        refunds: [{ kind: "card_hold", amount: 30890, done: true }],
      } as WebshopMailFacts,
    );
    assert.equal(enClosed.ok, true);
    if (!enClosed.ok) return;
    assert.equal(enClosed.subject, "We could not fulfil your order (#211)");
    assert.match(enClosed.text, /Card hold released: 30\s?890 Ft/);
    // cash on delivery that was never taken over: no money came, so no word about money
    const unpaid = renderWebshopMail(
      template("WEBSHOP_ORDER_CLOSED_UNSUCCESSFULLY"),
      {
        ...base,
        template: "order-status-closed_unsuccessfully",
        order: { ...order, payment: "COD" },
        refunds: [],
      } as WebshopMailFacts,
    );
    assert.equal(unpaid.ok, true);
    if (!unpaid.ok) return;
    assert.doesNotMatch(unpaid.text, /kártyá|vissza|zárol|fizettél/i);
    assert.doesNotMatch(unpaid.html, /ACROPORABLOCK|\{\{/);
  });

  /*
    THE PAYMENT MAILS (card cdb171a9; Balázs's UNAS texts 7 and 8, 2026-12-17). WHAT TURNS THIS RED: the success mail without the order's number
    and the paid amount, or without Balázs's sentence; the failure mail without the retry link as a button (the customer would not know where to
    pay again), or with a made-up amount; an English twin that is not English; any unfilled placeholder.
  */
  it("the payment succeeded mail says the order number and the amount paid, in both languages", () => {
    const facts: WebshopMailFacts = {
      template: "payment-succeeded",
      customer_name: "Kiss Anna",
      order_created_at: "2026-12-17T09:00:00.000Z",
      order_view_url: "https://shop.example/hu/rendeles-megtekintese",
      display_id: 38,
      amount: 39400,
    };
    const hu = renderWebshopMail(template("WEBSHOP_PAYMENT_SUCCEEDED"), facts);
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Sikeres fizetés (#38)");
    assert.match(hu.text, /Köszönjük, a fizetésed megérkezett!/);
    assert.match(hu.text, /Rendelésszám: #38 · fizetett összeg: 39\s?400 Ft/);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const en = renderWebshopMail(template("WEBSHOP_PAYMENT_SUCCEEDED_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Payment successful (#38)");
    assert.match(en.text, /Your payment is complete!/);
    assert.match(en.text, /Order number: #38 · amount paid: 39\s?400 Ft/);
  });

  it("the payment failed mail carries the retry link as a button, in both languages", () => {
    const facts: WebshopMailFacts = {
      template: "payment-failed",
      customer_name: "Kiss Anna",
      order_created_at: null,
      order_view_url: null,
      retry_url: "https://shop.example/hu/cart",
      amount: 39400,
    };
    const hu = renderWebshopMail(template("WEBSHOP_PAYMENT_FAILED"), facts);
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Nem sikerült a fizetés, próbáld újra");
    assert.match(hu.text, /Ne aggódj, a világ nem dől össze/);
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/cart"[^>]*>Fizetés újrapróbálása<\/a>/,
    );
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const en = renderWebshopMail(template("WEBSHOP_PAYMENT_FAILED_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(
      en.subject,
      "The payment did not go through, please try again",
    );
    assert.match(en.html, />Try the payment again<\/a>/);
  });

  it("the payment mails' facts are checked: a bad amount or a link that is not a clean https address is refused", () => {
    const common = {
      customer_name: null,
      order_created_at: null,
      order_view_url: null,
    };
    for (const amount of [-1, 1.5, "100", null, undefined]) {
      const parsed = parseWebshopMailFacts("payment-succeeded", {
        ...common,
        display_id: 1,
        amount,
      });
      assert.equal(parsed.ok, false, String(amount));
      if (!parsed.ok) assert.match(parsed.error, /facts\.amount/);
    }
    assert.equal(
      parseWebshopMailFacts("payment-succeeded", {
        ...common,
        display_id: 1,
        amount: 0,
      }).ok,
      true,
    );
    for (const retry_url of [
      "http://shop.example/hu/cart",
      "javascript:alert(1)",
      'https://shop.example/x"y',
      "",
    ]) {
      const parsed = parseWebshopMailFacts("payment-failed", {
        ...common,
        retry_url,
        amount: 1000,
      });
      assert.equal(parsed.ok, false, retry_url);
      if (!parsed.ok) assert.match(parsed.error, /facts\.retry_url/);
    }
    // the amount of a failed payment may be unknown (null), never a bad number
    assert.equal(
      parseWebshopMailFacts("payment-failed", {
        ...common,
        retry_url: "https://shop.example/hu/cart",
        amount: null,
      }).ok,
      true,
    );
    assert.equal(
      parseWebshopMailFacts("payment-failed", {
        ...common,
        retry_url: "https://shop.example/hu/cart",
        amount: -3,
      }).ok,
      false,
    );
  });

  it("the password reset: the button sets the new password, the link's lifetime and that it works once are said, in both languages (card 7bfca4eb)", () => {
    const facts: WebshopMailFacts = {
      template: "password-reset",
      customer_name: "Kiss Anna",
      order_created_at: null,
      order_view_url: null,
      reset_url: "https://shop.example/hu/uj-jelszo?token=AbC_9.x-y",
      valid_minutes: 15,
    };
    const hu = renderWebshopMail(template("WEBSHOP_PASSWORD_RESET"), facts);
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Új jelszó beállítása");
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/uj-jelszo\?token=AbC_9\.x-y"[^>]*>Új jelszó beállítása<\/a>/,
    );
    assert.match(
      hu.text,
      /A link egyszer használható, és 15 perc múlva lejár\./,
    );
    assert.match(hu.text, /Ha nem te kérted, nincs teendőd/);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const en = renderWebshopMail(template("WEBSHOP_PASSWORD_RESET_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Set a new password");
    assert.match(en.text, /The link works once and expires after 15 minutes\./);
    assert.match(en.html, />Set a new password<\/a>/);
    // the lifetime is the shop's number, not a fixed word of the text: another value is said as it is
    const hour = renderWebshopMail(template("WEBSHOP_PASSWORD_RESET"), {
      ...facts,
      valid_minutes: 60,
    });
    assert.equal(hour.ok, true);
    if (hour.ok) assert.match(hour.text, /1 óra múlva lejár/);
  });

  it("the old shop's closing: the button leads to the new shop, the old password works at the first sign-in, the forgot-password page is the fallback, the closing day is said, no token anywhere, in both languages (V1 K6, slice 3; Balázs 2026-12-15)", () => {
    const facts: WebshopMailFacts = {
      template: "unas-closing",
      customer_name: "Kiss Anna",
      order_created_at: null,
      order_view_url: null,
      new_shop_url: "https://shop.example/hu",
      forgot_password_url: "https://shop.example/hu/elfelejtett-jelszo",
      closes_at: "2027-02-15",
    };
    const hu = renderWebshopMail(template("WEBSHOP_UNAS_CLOSING"), facts);
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.match(hu.text, /Írj nekünk: webshop@acropora\.hu/);
    assert.equal(hu.subject, "Új helyre költözik az Acropora webáruháza");
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu"[^>]*>Az új webáruház<\/a>/,
    );
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/elfelejtett-jelszo"[^>]*>Elfelejtett jelszó<\/a>/,
    );
    assert.match(
      hu.text,
      /A régi bolt megszűnésének napja: 2027\. február 15\..*A régi webáruház rendelései az újban nem látszanak, a kuponjai és ajándékkártyái ott nem használhatók\./,
    );
    assert.match(hu.text, /a régi jelszavad az új webáruházban is működik/);
    // the lazy transfer (#3522, commerce #1096): the mail must not say the old password was left behind
    assert.doesNotMatch(
      hu.text,
      /jelszavadat viszont|nem hoztuk át|állíts be jelszót/i,
    );
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{|token=/);
    const en = renderWebshopMail(template("WEBSHOP_UNAS_CLOSING_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.match(en.text, /Write to us: webshop@acropora\.hu/);
    assert.equal(en.subject, "The Acropora webshop is moving");
    assert.match(en.text, /the old shop closes on 15 February 2027\./);
    assert.match(
      en.html,
      /<a href="https:\/\/shop\.example\/hu"[^>]*>The new webshop<\/a>/,
    );
    assert.match(en.text, /your old password works in the new webshop too/);
    assert.match(en.html, />Forgot password<\/a>/);
  });

  it("the address confirmation: the link, its lifetime, when the points come, what to do if it was not you, in both languages", () => {
    const facts: WebshopMailFacts = {
      template: "address-confirm",
      customer_name: null,
      order_created_at: null,
      order_view_url: null,
      confirm_url: "https://shop.example/hu/email-megerosites?token=abc.def",
      valid_days: 7,
    };
    const hu = renderWebshopMail(template("WEBSHOP_ADDRESS_CONFIRM"), facts);
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Erősítsd meg az e-mail-címedet");
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/email-megerosites\?token=abc\.def"[^>]*>E-mail-cím megerősítése<\/a>/,
    );
    assert.match(hu.text, /A link 7 nap múlva lejár/);
    assert.match(hu.text, /a megerősítés után írjuk jóvá/);
    assert.match(hu.text, /Ha nem te nyitottad a fiókot, ne kattints a linkre/);
    assert.match(hu.text, /Írj nekünk: webshop@acropora\.hu/);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const en = renderWebshopMail(template("WEBSHOP_ADDRESS_CONFIRM_EN"), {
      ...facts,
      valid_days: 1,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Confirm your e-mail address");
    assert.match(en.html, />Confirm your e-mail address<\/a>/);
    assert.match(en.text, /expires after 1 day and works/);
    assert.match(en.text, /once it is confirmed/);
    assert.match(en.text, /Write to us: webshop@acropora\.hu/);
    assert.doesNotMatch(en.html, /ACROPORABLOCK|\{\{/);
  });

  it("the address confirmation never carries a name that was typed in, not even when an edited template asks for it", () => {
    const parsed = parseWebshopMailFacts("address-confirm", {
      customer_name: "Valaki Szövege",
      order_created_at: null,
      order_view_url: null,
      locale: "hu",
      confirm_url: "https://shop.example/hu/email-megerosites?token=abc",
      valid_days: 7,
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.facts.customer_name, null);
    const shipped = template("WEBSHOP_ADDRESS_CONFIRM");
    const mail = renderWebshopMail(
      {
        ...shipped,
        bodyHtml: `<p>Kedves {{ugyfel_neve}}!</p>${shipped.bodyHtml}`,
      },
      parsed.facts,
    );
    assert.equal(mail.ok, true);
    if (mail.ok) assert.doesNotMatch(mail.html + mail.text, /Valaki/);
  });

  it("the address confirmation is refused without a clean https link or a lifetime of 1 to 30 whole days", () => {
    const base = {
      customer_name: null,
      order_created_at: null,
      order_view_url: null,
      locale: "hu",
      confirm_url: "https://shop.example/hu/email-megerosites?token=abc",
      valid_days: 7,
    };
    const ok = (over: Record<string, unknown>) =>
      parseWebshopMailFacts("address-confirm", { ...base, ...over }).ok;
    assert.equal(ok({}), true);
    // a signed token is long: beyond the general link limit
    assert.equal(ok({ confirm_url: base.confirm_url + "x".repeat(600) }), true);
    assert.equal(ok({ valid_days: 30 }), true);
    for (const bad of [
      { confirm_url: "http://shop.example/hu" },
      { confirm_url: undefined },
      { confirm_url: base.confirm_url + "x".repeat(1000) },
      { valid_days: 0 },
      { valid_days: 31 },
      { valid_days: 1.5 },
      { valid_days: undefined },
    ])
      assert.equal(ok(bad), false, JSON.stringify(bad));
  });

  it("the password setup: says the old password no longer works, leads to the forgot-password page and the new shop, no token, in both languages", () => {
    const facts: WebshopMailFacts = {
      template: "unas-password-setup",
      customer_name: "Kiss Anna",
      order_created_at: null,
      order_view_url: null,
      new_shop_url: "https://shop.example/hu",
      forgot_password_url: "https://shop.example/hu/elfelejtett-jelszo",
    };
    const hu = renderWebshopMail(
      template("WEBSHOP_UNAS_PASSWORD_SETUP"),
      facts,
    );
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Állíts be jelszót az Acropora webáruházában");
    assert.match(hu.text, /a régi jelszavad pedig már nem működik/);
    assert.match(hu.text, /Írj nekünk: webshop@acropora\.hu/);
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/elfelejtett-jelszo"[^>]*>Jelszó beállítása<\/a>/,
    );
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu"[^>]*>Az új webáruház<\/a>/,
    );
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{|token=/);
    const en = renderWebshopMail(template("WEBSHOP_UNAS_PASSWORD_SETUP_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Set your password at the Acropora webshop");
    assert.match(en.text, /your old password no longer works there/);
    assert.match(en.text, /Write to us: webshop@acropora\.hu/);
    assert.match(en.html, />Set your password<\/a>/);
    assert.doesNotMatch(en.html, /ACROPORABLOCK|\{\{|token=/);
  });

  it("the password setup is refused without its two clean https links", () => {
    const base = {
      customer_name: null,
      order_created_at: null,
      order_view_url: null,
      locale: "hu",
      new_shop_url: "https://shop.example/hu",
      forgot_password_url: "https://shop.example/hu/elfelejtett-jelszo",
    };
    assert.equal(parseWebshopMailFacts("unas-password-setup", base).ok, true);
    for (const bad of [
      { new_shop_url: "http://shop.example/hu" },
      { new_shop_url: undefined },
      { forgot_password_url: "javascript:alert(1)" },
      { forgot_password_url: "" },
    ])
      assert.equal(
        parseWebshopMailFacts("unas-password-setup", { ...base, ...bad }).ok,
        false,
      );
  });

  it("the old shop's closing is refused without a clean https link or a real date: a mail without them is never sent", () => {
    const base = {
      customer_name: null,
      order_created_at: null,
      order_view_url: null,
      locale: "hu",
      new_shop_url: "https://shop.example/hu",
      forgot_password_url: "https://shop.example/hu/elfelejtett-jelszo",
      closes_at: "2027-02-15",
    };
    assert.equal(parseWebshopMailFacts("unas-closing", base).ok, true);
    for (const bad of [
      { new_shop_url: "http://shop.example/hu" },
      { new_shop_url: "javascript:alert(1)" },
      { new_shop_url: "" },
      { new_shop_url: undefined },
      { forgot_password_url: "http://shop.example/hu/elfelejtett-jelszo" },
      { forgot_password_url: "javascript:alert(1)" },
      { forgot_password_url: "" },
      { closes_at: "jövő hónapban" },
      { closes_at: "2027-13-45" },
      { closes_at: "" },
    ])
      assert.equal(
        parseWebshopMailFacts("unas-closing", { ...base, ...bad }).ok,
        false,
        JSON.stringify(bad),
      );
  });

  it("Google sign-in's confirmation: the button connects, the link's lifetime and 'do not click if it was not you' are said, in both languages (commerce card 28d69de0, slice 3)", () => {
    const facts: WebshopMailFacts = {
      template: "google-link-confirm",
      customer_name: "Kiss Anna",
      order_created_at: null,
      order_view_url: null,
      confirm_url:
        "https://shop.example/hu/auth/google/megerosites?token=AbC_9.x-y",
      valid_minutes: 30,
    };
    const hu = renderWebshopMail(
      template("WEBSHOP_GOOGLE_LINK_CONFIRM"),
      facts,
    );
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Erősítsd meg a Google-belépést");
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/auth\/google\/megerosites\?token=AbC_9\.x-y"[^>]*>Google-fiók összekapcsolása<\/a>/,
    );
    assert.match(hu.text, /A link 30 perc múlva lejár\./);
    assert.match(hu.text, /Ha nem te próbáltál belépni, ne kattints a linkre/);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const en = renderWebshopMail(template("WEBSHOP_GOOGLE_LINK_CONFIRM_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Confirm your Google sign-in");
    assert.match(en.text, /The link expires after 30 minutes\./);
    assert.match(en.html, />Connect your Google account<\/a>/);
  });

  it("Google sign-in's notice: the password sentence only when a password was removed, with the page's address; no empty paragraph otherwise", () => {
    const facts: WebshopMailFacts = {
      template: "google-linked",
      customer_name: "Kiss Anna",
      order_created_at: null,
      order_view_url: null,
      password_removed: true,
      password_url: "https://shop.example/hu/elfelejtett-jelszo",
    };
    const removed = renderWebshopMail(template("WEBSHOP_GOOGLE_LINKED"), facts);
    assert.equal(removed.ok, true);
    if (!removed.ok) return;
    assert.equal(removed.subject, "Google-belépés kapcsolódott a fiókodhoz");
    assert.match(removed.text, /mostantól Google-fiókkal is beléphetsz/);
    assert.match(
      removed.text,
      /meg nem erősített jelszót töröltük.*itt állíthatsz be újat: https:\/\/shop\.example\/hu\/elfelejtett-jelszo/,
    );
    const kept = renderWebshopMail(template("WEBSHOP_GOOGLE_LINKED"), {
      ...facts,
      password_removed: false,
    });
    assert.equal(kept.ok, true);
    if (!kept.ok) return;
    assert.doesNotMatch(kept.text, /jelszó/);
    assert.doesNotMatch(kept.html, /<p>\s*<\/p>|\{\{|ACROPORABLOCK/);
    const en = renderWebshopMail(template("WEBSHOP_GOOGLE_LINKED_EN"), {
      ...facts,
      locale: "en",
      password_url: "https://shop.example/en-hu/elfelejtett-jelszo",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Google sign-in was connected to your account");
    assert.match(
      en.text,
      /you can set a new one here: https:\/\/shop\.example\/en-hu\/elfelejtett-jelszo/,
    );
  });

  it("Google sign-in's facts are refused without a clean https link, a sane lifetime or a yes/no; the longest real token link passes", () => {
    const confirm = {
      customer_name: null,
      order_created_at: null,
      locale: "hu",
      order_view_url: null,
      confirm_url: "https://shop.example/hu/auth/google/megerosites?token=a",
      valid_minutes: 30,
    };
    for (const confirm_url of [
      "http://shop.example/x?token=a",
      "javascript:alert(1)",
      "",
    ]) {
      const parsed = parseWebshopMailFacts("google-link-confirm", {
        ...confirm,
        confirm_url,
      });
      assert.equal(parsed.ok, false, confirm_url);
      if (!parsed.ok) assert.match(parsed.error, /facts\.confirm_url/);
    }
    for (const valid_minutes of [0, 1.5, 1441, "30", null]) {
      const parsed = parseWebshopMailFacts("google-link-confirm", {
        ...confirm,
        valid_minutes,
      });
      assert.equal(parsed.ok, false, String(valid_minutes));
    }
    assert.equal(
      parseWebshopMailFacts("google-link-confirm", confirm).ok,
      true,
    );
    // the shop's token at its longest (a 254-character address, cuid ids): base64url of the payload and a 43-character signature
    const body = Buffer.from(
      JSON.stringify({
        authIdentityId: "authid_01JZ0000000000000000000000",
        customerId: "cus_01JZ0000000000000000000000",
        email: `${"x".repeat(240)}@example.com`,
        purpose: "google-link",
        exp: 1800000000000,
      }),
    ).toString("base64url");
    const worst = `https://shop-staging.acropora.hu/en-hu/auth/google/megerosites?token=${body}.${"x".repeat(43)}`;
    assert.ok(worst.length > 300 && worst.length <= 1000, String(worst.length));
    assert.equal(
      parseWebshopMailFacts("google-link-confirm", {
        ...confirm,
        confirm_url: worst,
      }).ok,
      true,
    );

    const linked = {
      customer_name: null,
      order_created_at: null,
      locale: "hu",
      order_view_url: null,
      password_removed: false,
      password_url: "https://shop.example/hu/elfelejtett-jelszo",
    };
    for (const password_removed of ["true", 1, null, undefined]) {
      const parsed = parseWebshopMailFacts("google-linked", {
        ...linked,
        password_removed,
      });
      assert.equal(parsed.ok, false, String(password_removed));
      if (!parsed.ok) assert.match(parsed.error, /facts\.password_removed/);
    }
    const badPage = parseWebshopMailFacts("google-linked", {
      ...linked,
      password_url: "http://shop.example/x",
    });
    assert.equal(badPage.ok, false);
    assert.equal(parseWebshopMailFacts("google-linked", linked).ok, true);
  });

  it("the password reset is refused without a clean https link or a sane lifetime: a mail without them is never sent", () => {
    const base = {
      customer_name: null,
      order_created_at: null,
      locale: "hu",
      order_view_url: null,
      reset_url: "https://shop.example/hu/uj-jelszo?token=a",
      valid_minutes: 15,
    };
    for (const reset_url of [
      "http://shop.example/hu/uj-jelszo?token=a",
      "javascript:alert(1)",
      'https://shop.example/x?token=a"onmouseover="x',
      "",
    ]) {
      const parsed = parseWebshopMailFacts("password-reset", {
        ...base,
        reset_url,
      });
      assert.equal(parsed.ok, false, reset_url);
      if (!parsed.ok) assert.match(parsed.error, /facts\.reset_url/);
    }
    for (const valid_minutes of [0, -5, 1.5, 1441, "15", null]) {
      const parsed = parseWebshopMailFacts("password-reset", {
        ...base,
        valid_minutes,
      });
      assert.equal(parsed.ok, false, String(valid_minutes));
      if (!parsed.ok) assert.match(parsed.error, /facts\.valid_minutes/);
    }
    // the control: the same facts pass
    assert.equal(parseWebshopMailFacts("password-reset", base).ok, true);
  });

  it("the password reset accepts a link as long as a REAL Medusa reset token makes it (405 characters; 704 at worst), and refuses past a thousand; the other links keep 300", () => {
    const b64 = (o: unknown) =>
      Buffer.from(JSON.stringify(o)).toString("base64url");
    const token = (email: string) =>
      [
        b64({ alg: "HS256", typ: "JWT" }),
        b64({
          entity_id: email,
          provider: "emailpass",
          actor_type: "customer",
          purpose: "reset",
          iat: 1795533748,
          exp: 1795534648,
          jti: "3f9c1a2e-7b4d-4c1e-9a55-0d6f2b8e41aa",
        }),
        "x".repeat(43),
      ].join(".");
    const base = {
      customer_name: null,
      order_created_at: null,
      locale: "hu",
      order_view_url: null,
      valid_minutes: 15,
    };
    const normal = `https://shop-staging.acropora.hu/hu/uj-jelszo?token=${token("teszt.huseg-bonusz-1795532290580@example.com")}`;
    const worst = `https://shop-staging.acropora.hu/en-hu/uj-jelszo?token=${token(`${"x".repeat(240)}@example.com`)}`;
    assert.ok(normal.length > 300, "a normal reset link is longer than 300");
    assert.ok(worst.length > 600 && worst.length <= 1000, String(worst.length));
    for (const reset_url of [normal, worst]) {
      const parsed = parseWebshopMailFacts("password-reset", {
        ...base,
        reset_url,
      });
      assert.equal(parsed.ok, true, String(reset_url.length));
    }
    const tooLong = `https://shop.example/hu/uj-jelszo?token=${"a".repeat(1000)}`;
    assert.equal(
      parseWebshopMailFacts("password-reset", { ...base, reset_url: tooLong })
        .ok,
      false,
    );
    // the other mails' links keep the general 300: a newsletter link of 405 characters is still refused
    assert.equal(
      parseWebshopMailFacts("newsletter-confirm", {
        customer_name: null,
        order_created_at: null,
        locale: "hu",
        order_view_url: null,
        confirm_url: normal,
        unsubscribe_url: "https://shop.example/hu/hirlevel/leiratkozas?token=b",
        expires_at: "2026-11-16T15:00:00.000Z",
      }).ok,
      false,
    );
  });

  it("mailMinutes says a lifetime in whole minutes, or whole hours when it is one, in both languages", () => {
    assert.equal(mailMinutes(15, "hu"), "15 perc");
    assert.equal(mailMinutes(15, "en"), "15 minutes");
    assert.equal(mailMinutes(1, "en"), "1 minute");
    assert.equal(mailMinutes(60, "hu"), "1 óra");
    assert.equal(mailMinutes(120, "en"), "2 hours");
    assert.equal(mailMinutes(90, "hu"), "90 perc");
    assert.equal(mailMinutes(0, "hu"), "1 perc");
    assert.equal(mailMinutes(15, undefined), "15 perc");
  });

  it("the stock alert's confirmation: what was asked for, the button, the link's last day, the leaving link, in both languages", () => {
    const facts: WebshopMailFacts = {
      template: "stock-alert-confirm",
      customer_name: null,
      order_created_at: null,
      order_view_url: null,
      confirm_url: "https://shop.example/hu/ertesites/megerosites?token=AbC_9",
      unsubscribe_url:
        "https://shop.example/hu/ertesites/leiratkozas?token=XyZ-1",
      expires_at: "2026-11-16T15:00:00.000Z",
      subject_label: "Acropora <b>abrolhosensis</b>",
    };
    const hu = renderWebshopMail(
      template("WEBSHOP_STOCK_ALERT_CONFIRM"),
      facts,
    );
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Erősítsd meg az értesítéskérésedet");
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/ertesites\/megerosites\?token=AbC_9"[^>]*>Értesítéskérés megerősítése<\/a>/,
    );
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/ertesites\/leiratkozas\?token=XyZ-1"[^>]*>Leiratkozás<\/a>/,
    );
    // the subject is the shop's text, escaped like every value: no markup reaches the mail
    assert.match(
      hu.text,
      /ha újra kapható ez: Acropora <b>abrolhosensis<\/b>\./,
    );
    assert.doesNotMatch(hu.html, /<b>abrolhosensis/);
    assert.match(hu.text, /A link 2026\. november 16\. végéig működik\./);
    // the promise the consent sentence makes: one mail after the confirmation, and a one-click leaving without a login
    assert.match(
      hu.text,
      /Megerősítés után egyetlen levelet küldünk, amikor ez újra kapható lesz\./,
    );
    assert.match(hu.text, /\) \(egy kattintás, bejelentkezés nélkül\)\./);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const en = renderWebshopMail(template("WEBSHOP_STOCK_ALERT_CONFIRM_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Confirm your notification request");
    assert.match(en.text, /The link works until 16 November 2026\./);
    assert.match(en.text, /when this is available again: Acropora/);
    assert.match(
      en.text,
      /After you confirm, we send you one mail when it is available\./,
    );
    assert.match(en.text, /\) \(one click, no login\)\./);
    assert.match(en.html, />Confirm the request<\/a>/);
    assert.match(en.html, />Unsubscribe<\/a>/);
  });

  it("the stock alert's confirmation is refused without clean https links or without its subject", () => {
    const facts = {
      customer_name: null,
      order_created_at: null,
      locale: "hu",
      order_view_url: null,
      confirm_url: "https://shop.example/hu/ertesites/megerosites?token=a",
      unsubscribe_url: "https://shop.example/hu/ertesites/leiratkozas?token=b",
      expires_at: "2026-11-16T15:00:00.000Z",
      subject_label: "Acropora abrolhosensis",
    };
    for (const unsubscribe_url of [
      "http://shop.example/hu/ertesites/leiratkozas?token=b",
      "javascript:alert(1)",
      "",
    ]) {
      const parsed = parseWebshopMailFacts("stock-alert-confirm", {
        ...facts,
        unsubscribe_url,
      });
      assert.equal(parsed.ok, false, unsubscribe_url);
      if (!parsed.ok) assert.match(parsed.error, /facts\.unsubscribe_url/);
    }
    for (const subject_label of ["", "   ", undefined]) {
      const parsed = parseWebshopMailFacts("stock-alert-confirm", {
        ...facts,
        subject_label,
      });
      assert.equal(parsed.ok, false, String(subject_label));
      if (!parsed.ok) assert.match(parsed.error, /facts\.subject_label/);
    }
    // the control: the same facts pass, and the newsletter's facts still need no subject
    assert.equal(parseWebshopMailFacts("stock-alert-confirm", facts).ok, true);
    const { subject_label: _s, ...newsletter } = facts;
    assert.equal(
      parseWebshopMailFacts("newsletter-confirm", newsletter).ok,
      true,
    );
  });

  it("the stock alert's arrival: what was waited for, the piece and its page, the leaving link, in both languages", () => {
    const facts: WebshopMailFacts = {
      template: "stock-alert-arrival",
      customer_name: null,
      order_created_at: null,
      order_view_url: null,
      subject_label: "Acropora abrolhosensis",
      product_title: "Acropora abrolhosensis <i>ULTRA</i>",
      product_url:
        "https://shop.example/hu/termek/acropora-abrolhosensis-ultra",
      unsubscribe_url:
        "https://shop.example/hu/ertesites/leiratkozas?token=XyZ-1",
    };
    const hu = renderWebshopMail(
      template("WEBSHOP_STOCK_ALERT_ARRIVAL"),
      facts,
    );
    assert.equal(hu.ok, true);
    if (!hu.ok) return;
    assert.equal(hu.subject, "Újra kapható: Acropora abrolhosensis");
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/termek\/acropora-abrolhosensis-ultra"[^>]*>Megnézem<\/a>/,
    );
    assert.match(
      hu.html,
      /<a href="https:\/\/shop\.example\/hu\/ertesites\/leiratkozas\?token=XyZ-1"[^>]*>Leiratkozás<\/a>/,
    );
    assert.match(
      hu.text,
      /ha újra kapható ez: Acropora abrolhosensis\. Most kapható:/,
    );
    // why the mail came, that it is the only one, and the one-click leaving (the consent sentence's promises)
    assert.match(
      hu.text,
      /Azért kapod ezt a levelet, mert ezen az e-mail-címen értesítést kértél, és megerősítetted\./,
    );
    assert.match(hu.text, /Erről a kérésről többet nem írunk\./);
    assert.match(hu.text, /\) \(egy kattintás, bejelentkezés nélkül\)\./);
    // the piece's name is the shop's text, escaped like every value: no markup reaches the mail
    assert.match(hu.text, /Acropora abrolhosensis <i>ULTRA<\/i>/);
    assert.doesNotMatch(hu.html, /<i>ULTRA/);
    assert.doesNotMatch(hu.html, /ACROPORABLOCK|\{\{/);
    const en = renderWebshopMail(template("WEBSHOP_STOCK_ALERT_ARRIVAL_EN"), {
      ...facts,
      locale: "en",
    });
    assert.equal(en.ok, true);
    if (!en.ok) return;
    assert.equal(en.subject, "Available again: Acropora abrolhosensis");
    assert.match(
      en.text,
      /You get this e-mail because you asked for a notification at this address and confirmed it\./,
    );
    assert.match(en.text, /we will not send more\./);
    assert.match(en.text, /\) \(one click, no login\)\./);
    assert.match(en.html, />Take a look<\/a>/);
    assert.match(en.html, />Unsubscribe<\/a>/);
  });

  it("the stock alert's arrival is refused without clean https links or without what it names", () => {
    const facts = {
      customer_name: null,
      order_created_at: null,
      locale: "hu",
      order_view_url: null,
      subject_label: "Acropora abrolhosensis",
      product_title: "Acropora abrolhosensis ULTRA",
      product_url:
        "https://shop.example/hu/termek/acropora-abrolhosensis-ultra",
      unsubscribe_url: "https://shop.example/hu/ertesites/leiratkozas?token=b",
    };
    for (const key of ["product_url", "unsubscribe_url"] as const)
      for (const value of [
        "http://shop.example/hu/termek/x",
        "javascript:alert(1)",
        "",
      ]) {
        const parsed = parseWebshopMailFacts("stock-alert-arrival", {
          ...facts,
          [key]: value,
        });
        assert.equal(parsed.ok, false, `${key} ${value}`);
        if (!parsed.ok)
          assert.match(parsed.error, new RegExp(`facts\\.${key}`));
      }
    for (const key of ["subject_label", "product_title"] as const)
      for (const value of ["", "   ", undefined]) {
        const parsed = parseWebshopMailFacts("stock-alert-arrival", {
          ...facts,
          [key]: value,
        });
        assert.equal(parsed.ok, false, `${key} ${String(value)}`);
        if (!parsed.ok)
          assert.match(parsed.error, new RegExp(`facts\\.${key}`));
      }
    // the control: the same facts pass
    assert.equal(parseWebshopMailFacts("stock-alert-arrival", facts).ok, true);
  });

  it("the newsletter's confirmation is refused without clean https links: a mail without them is never sent", () => {
    for (const confirm_url of [
      "http://shop.example/hu/hirlevel/megerosites?token=a",
      "javascript:alert(1)",
      'https://shop.example/x?token=a"onmouseover="x',
      "",
    ]) {
      const parsed = parseWebshopMailFacts("newsletter-confirm", {
        customer_name: null,
        order_created_at: null,
        locale: "hu",
        order_view_url: null,
        confirm_url,
        unsubscribe_url: "https://shop.example/hu/hirlevel/leiratkozas?token=b",
        expires_at: "2026-11-16T15:00:00.000Z",
      });
      assert.equal(parsed.ok, false, confirm_url);
      if (!parsed.ok) assert.match(parsed.error, /facts\.confirm_url/);
    }
    // the control: the same facts with a clean link pass
    assert.equal(
      parseWebshopMailFacts("newsletter-confirm", {
        customer_name: null,
        order_created_at: null,
        locale: "hu",
        order_view_url: null,
        confirm_url: "https://shop.example/hu/hirlevel/megerosites?token=a",
        unsubscribe_url: "https://shop.example/hu/hirlevel/leiratkozas?token=b",
        expires_at: "2026-11-16T15:00:00.000Z",
      }).ok,
      true,
    );
  });

  it("every webshop default renders with its sample facts", () => {
    for (const [name, key] of Object.entries(WEBSHOP_MAIL_KEYS)) {
      const mail = renderWebshopMail(
        template(key),
        WEBSHOP_MAIL_SAMPLE_FACTS[name as keyof typeof WEBSHOP_MAIL_KEYS],
      );
      assert.equal(mail.ok, true, `${key}: ${mail.ok ? "" : mail.reason}`);
      if (mail.ok)
        assert.doesNotMatch(mail.html + mail.text, /ACROPORABLOCK|\{\{/, key);
    }
  });

  /*
    THE ENGLISH TWINS (card d5c6befd): every English default renders with its
    sample facts in English, as the same event (same variables), and the
    document says so (`lang="en"`). Only the editable text is English at this
    step: the sentences the code builds around it are the next step, so this
    does not assert them.
  */
  it("every English default renders with its sample facts, in English", () => {
    for (const [name, key] of Object.entries(WEBSHOP_MAIL_KEYS)) {
      const english = webshopDefaultTemplate(`${key}_EN`);
      assert.ok(english, `${key}_EN has no default`);
      const mail = renderWebshopMail(english, {
        ...WEBSHOP_MAIL_SAMPLE_FACTS[name as keyof typeof WEBSHOP_MAIL_KEYS],
        locale: "en",
      });
      assert.equal(mail.ok, true, `${key}_EN: ${mail.ok ? "" : mail.reason}`);
      if (!mail.ok) continue;
      assert.match(mail.html, /<html lang="en">/, key);
      assert.doesNotMatch(mail.html + mail.text, /ACROPORABLOCK|\{\{/, key);
      assert.notEqual(
        mail.subject,
        renderWebshopMail(
          template(key),
          WEBSHOP_MAIL_SAMPLE_FACTS[name as keyof typeof WEBSHOP_MAIL_KEYS],
        ).ok
          ? ""
          : "unreachable",
      );
    }
  });

  /*
    THE WHOLE ENGLISH MAIL, END TO END (card d5c6befd, second step): the
    English default text AND the words the code builds around it. The facts'
    own strings are the webshop's data, so their accents are stripped first;
    no Hungarian letter may be left in the subject, the text or the html.
    The order confirmation's legal part is the renderer's own and stays
    Hungarian (decision, below), so that mail is rendered without a version.
  */
  it("every English mail is English from the subject to the last line", () => {
    const plain = (value: unknown): unknown =>
      typeof value === "string"
        ? value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        : Array.isArray(value)
          ? value.map(plain)
          : value && typeof value === "object"
            ? Object.fromEntries(
                Object.entries(value).map(([k, v]) => [k, plain(v)]),
              )
            : value;
    for (const [name, key] of Object.entries(WEBSHOP_MAIL_KEYS)) {
      const sample = WEBSHOP_MAIL_SAMPLE_FACTS[
        name as keyof typeof WEBSHOP_MAIL_KEYS
      ] as WebshopMailFacts;
      const facts = {
        ...(plain(sample) as WebshopMailFacts),
        locale: "en",
        ...(name === "order-placed" ? { legal_version: undefined } : {}),
      } as WebshopMailFacts;
      const mail = renderWebshopMail(
        webshopDefaultTemplate(`${key}_EN`)!,
        facts,
      );
      assert.equal(mail.ok, true, `${key}_EN: ${mail.ok ? "" : mail.reason}`);
      if (!mail.ok) continue;
      assert.doesNotMatch(
        // the street keeps its name in every language
        `${mail.subject}\n${mail.text}\n${mail.html}`.replaceAll(
          "Pesti Gábor utca",
          "",
        ),
        /[áéíóöőúüűÁÉÍÓÖŐÚÜŰ]/,
        key,
      );
    }
  });

  it("the English subjects and headings are the drafted wording", () => {
    const subject = (name: keyof typeof WEBSHOP_MAIL_KEYS) => {
      const mail = renderWebshopMail(
        webshopDefaultTemplate(`${WEBSHOP_MAIL_KEYS[name]}_EN`)!,
        { ...WEBSHOP_MAIL_SAMPLE_FACTS[name], locale: "en" },
      );
      return mail.ok ? mail.subject : mail.reason;
    };
    assert.equal(subject("order-shipped"), "We have shipped your parcel (#38)");
    assert.equal(
      subject("order-status-ready_for_pickup"),
      "Your order is ready for pickup (#38)",
    );
    assert.equal(subject("payment-refunded"), "Refund for your order #38");
  });

  it("the Hungarian default is untouched by the English twin", () => {
    const hu = webshopDefaultTemplate("WEBSHOP_ORDER_SHIPPED");
    assert.equal(hu?.subject, "Feladtuk a csomagodat (#{{rendeles_szam}})");
    assert.match(hu?.bodyHtml ?? "", /Kérdésed van\? Írj nekünk/);
    assert.doesNotMatch(hu?.bodyHtml ?? "", /Any questions/);
  });

  it("a service key has no English twin", () => {
    assert.equal(webshopDefaultTemplate("QUOTE_SEND_EN"), null);
    assert.equal(webshopDefaultTemplate("WEBSHOP_NINCS_EN"), null);
  });

  /*
    THE LEGAL PART STAYS HUNGARIAN IN THE ENGLISH MAIL, ON PURPOSE: the English
    documents (terms, withdrawal information, company data) do not exist, and
    the storefront records only the Hungarian terms (`language_unsupported`).
    This pins what is, so a change to it is a decision (Balazs, via acrobot
    41439), not a side effect.
  */
  it("the English order confirmation carries the Hungarian legal part, as today", () => {
    const sample = WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"];
    const mail = renderWebshopMail(
      webshopDefaultTemplate("WEBSHOP_ORDER_PLACED_EN")!,
      { ...sample, locale: "en" },
    );
    assert.equal(mail.ok, true);
    if (mail.ok) assert.match(mail.html, /Jogi tájékoztatók/);
  });

  /*
    The payment link is a value that goes into an `href`; it reaches the
    customer through the sanitizer like any other link, as a button.
  */
  it("the payment link becomes the button, and a non-web link does not", () => {
    const facts = WEBSHOP_MAIL_SAMPLE_FACTS["order-payment-link"];
    const ok = renderWebshopMail(template("WEBSHOP_PAYMENT_LINK"), facts);
    assert.match(
      ok.ok ? ok.html : "",
      /<a href="https:\/\/acropora\.hu\/fizetes\/minta" style="display:inline-block/,
    );
    assert.match(
      ok.ok ? ok.text : "",
      /\n\nFizetés: https:\/\/acropora\.hu\/fizetes\/minta\n\n/,
    );
    const bad = renderWebshopMail(template("WEBSHOP_PAYMENT_LINK"), {
      ...facts,
      url: "javascript:alert(1)",
    } as WebshopMailFacts);
    assert.doesNotMatch(bad.ok ? bad.html : "javascript", /javascript/);
  });

  it("an empty conditional sentence leaves no paragraph", () => {
    const facts = WEBSHOP_MAIL_SAMPLE_FACTS["payment-refunded"];
    const mail = renderWebshopMail(template("WEBSHOP_REFUND"), facts);
    assert.equal(
      mail.ok && mail.text,
      "Visszatérítettünk 10 500 Ft összeget a 4242 végű kártyádra a #38 rendelésedről.\n\nA jóváírás ideje a bankodtól függ.\n\nAcropora tengeri akvarisztika",
    );
    assert.match(mail.ok ? mail.html : "", /rendelésedről\.<\/p><p>A jóváírás/);
  });

  it("a template that cannot be rendered says why, in one sentence", () => {
    const facts = WEBSHOP_MAIL_SAMPLE_FACTS["order-status-confirmed"];
    const unknown = renderWebshopMail(
      { subject: "Szia", body: "", bodyHtml: "<p>{{nincs_ilyen}}</p>" },
      facts,
    );
    assert.deepEqual(unknown, {
      ok: false,
      reason:
        "A(z) WEBSHOP_ORDER_CONFIRMED sablonban ismeretlen változó áll: {{nincs_ilyen}}.",
    });
    const misplaced = renderWebshopMail(
      {
        subject: "Szia",
        body: "",
        bodyHtml: "<p>Tételek: {{rendeles_tetelek}}</p>",
      },
      facts,
    );
    assert.deepEqual(misplaced, {
      ok: false,
      reason:
        "A(z) WEBSHOP_ORDER_CONFIRMED sablonban a blokk nem külön bekezdésben áll: {{rendeles_tetelek}}.",
    });
  });

  it("a line break in a value does not reach the subject as a header break", () => {
    const order = {
      display_id: 38,
      items: [],
      shipping: [],
      total: 0,
      payment: null,
    };
    const mail = renderWebshopMail(
      { subject: "{{kovetkezo_lepes}}", body: "", bodyHtml: "<p>x</p>" },
      {
        template: "order-placed",
        orders: [
          { ...order, pickup: false },
          { ...order, display_id: 39, pickup: true },
        ],
      },
    );
    assert.equal(
      mail.ok && mail.subject,
      "Összekészítjük a rendelésedet. A csomagszámot a csomag feladása után küldjük. Az élő állatos rendelést a boltban veszed át. Az átvétel helye: 1106 Budapest, Pesti Gábor utca 35. Nyitvatartás: Kedd-Péntek 10-18, Szombat 10-14, Vasárnap-Hétfő Zárva.",
    );
  });
});

/*
  THE LEGAL PART (P0 #2): the renderer appends it, so a template an editor has
  changed cannot drop it. MI PIROSIT: ha a jogi resz csak az alapertelmezett
  sablonban lenne (egy szerkesztett sablon elvesztene); ha a verzio nelkuli
  rendeles kapna jogi reszt; ha ismeretlen verzioval a level kimenne.
*/
describe("the order confirmation's legal part", () => {
  const placed = (legal_version?: string | null): WebshopMailFacts => {
    const sample = WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"];
    assert.equal(sample.template, "order-placed");
    return { ...sample, legal_version } as WebshopMailFacts;
  };

  it("the accepted version's part follows the body, in html and text, before the shop's name", () => {
    const mail = renderWebshopMail(
      template(WEBSHOP_MAIL_KEYS["order-placed"]),
      placed("unas-shop-2026-09-29"),
    );
    assert.equal(mail.ok, true);
    if (!mail.ok) return;
    assert.match(mail.html, /Jogi tájékoztatók/);
    assert.match(mail.html, /Elállási nyilatkozat \(minta\)/);
    assert.match(mail.html, /\[HELYŐRZŐ\]/);
    assert.match(mail.text, /AZ ELADÓ ADATAI/);
    assert.ok(
      mail.text.indexOf("JOGI TÁJÉKOZTATÓK") <
        mail.text.lastIndexOf("Acropora tengeri akvarisztika"),
    );
    assert.doesNotMatch(mail.html, /<script/);
  });

  it("an edited template cannot drop it", () => {
    const edited = {
      subject: "Rendelés {{rendeles_szam}}",
      body: "Szia {{ugyfel_neve}}, köszönjük.",
      bodyHtml: null,
    };
    const mail = renderWebshopMail(edited, placed("fogyasztobarat-JPNFMVH0"));
    assert.equal(mail.ok, true);
    if (mail.ok) assert.match(mail.html, /Tájékoztató az elállási jogról/);
  });

  it("no version, no legal part (as before the change)", () => {
    for (const version of [null, undefined]) {
      const mail = renderWebshopMail(
        template(WEBSHOP_MAIL_KEYS["order-placed"]),
        placed(version),
      );
      assert.equal(mail.ok, true);
      if (mail.ok) assert.doesNotMatch(mail.html, /Jogi tájékoztatók/);
    }
  });

  it("an unknown version holds the mail, with a reason that names it", () => {
    const mail = renderWebshopMail(
      template(WEBSHOP_MAIL_KEYS["order-placed"]),
      placed("regi-bolt-2020"),
    );
    assert.equal(mail.ok, false);
    if (!mail.ok) assert.match(mail.reason, /regi-bolt-2020/);
  });

  it("the other templates never get one", () => {
    const facts = WEBSHOP_MAIL_SAMPLE_FACTS["order-status-confirmed"];
    const mail = renderWebshopMail(
      template(WEBSHOP_MAIL_KEYS[facts.template]),
      facts,
    );
    assert.equal(mail.ok, true);
    if (mail.ok) assert.doesNotMatch(mail.html, /Jogi tájékoztatók/);
  });
});

/*
  V2.6 (f4e4832b): AZ AKKLIMATIZACIOS SZAKASZ A LEVELBEN. MI PIROSIT: ha az ures ertek ures
  bekezdest hagyna a levelben (a fajtak ma is megerkeznek, a szoveg meg nincs); ha az elo
  allatos rendeles levele barmiben elternek a nem elo allatosetol, amig a tabla ures; ha a
  helyorzo kiszivarogna.
*/
describe("the acclimatisation section in the order confirmation", () => {
  const placed = (kinds: string[]): WebshopMailFacts => {
    const facts = JSON.parse(
      JSON.stringify(WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"]),
    ) as { orders: { livestock_kinds?: string[] }[] };
    facts.orders[0]!.livestock_kinds = kinds;
    return facts as unknown as WebshopMailFacts;
  };
  const render = (facts: WebshopMailFacts, key = "WEBSHOP_ORDER_PLACED") => {
    const mail = renderWebshopMail(template(key), facts);
    assert.equal(mail.ok, true);
    if (!mail.ok) throw new Error("not ok");
    return mail;
  };

  /*
    BALÁZS'S ORDER TEXT (card cdb171a9; UNAS text 5, 2026-12-17). WHAT TURNS THIS RED: the greeting without the name (or "Kedves !" without one); his sentences
    not in the mail; the contract sentence ("nem jelenti a szerződés létrejöttét") missing at the end; the card hold paragraph gone; an English twin that is not English.
  */
  it("the order confirmation greets by name, carries Balázs's sentences and ends with the contract sentence, in both languages", () => {
    const base = JSON.parse(
      JSON.stringify(WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"]),
    ) as { customer_name: string | null; locale?: string };
    base.customer_name = "Kiss Márta";
    const hu = render(base as unknown as WebshopMailFacts);
    assert.match(hu.text, /^Kedves Kiss Márta!/);
    assert.match(
      hu.text,
      /A rendelésed megérkezett\. Ez nem tréfa, hisz hivatalosan is bekerült a rendszerünkbe/,
    );
    assert.match(hu.text, /hátradőlni és gyönyörködni az akváriumodban/);
    assert.match(hu.text, /Köszönjük, hogy nálunk vásároltál!/);
    const contract = hu.text.indexOf(
      "Ez egy automata visszaigazolás a megrendelés leadásáról, nem jelenti a szerződés létrejöttét.",
    );
    assert.ok(
      contract > hu.text.indexOf("Rendelés #"),
      "the contract sentence closes the body, after the items",
    );
    base.customer_name = null;
    assert.match(
      render(base as unknown as WebshopMailFacts).text,
      /^Kedves vásárlónk!/,
    );
    base.customer_name = "Kiss Márta";
    base.locale = "en";
    const en = render(
      base as unknown as WebshopMailFacts,
      "WEBSHOP_ORDER_PLACED_EN",
    );
    assert.match(en.text, /^Dear Kiss Márta,/);
    assert.match(en.text, /We have received your order\./);
    assert.match(
      en.text,
      /it does not mean that the contract has been concluded\./,
    );
  });

  // adaptive: with the shipped table empty the live order reads exactly like a plain one; once a kind's text is in
  // the table, the same order must carry it (and still no placeholder and no empty paragraph)
  // MI PIROSIT: ha a szakasz helye kikerul az alapertelmezett sablonbol (az ures tabla ezt nem latja, a kitoltott igen)
  it("both default order confirmations place the akklimatizacio value, after the next step", () => {
    for (const key of ["WEBSHOP_ORDER_PLACED", "WEBSHOP_ORDER_PLACED_EN"]) {
      const html = template(key).bodyHtml;
      const next = html.indexOf('data-variable="kovetkezo_lepes"');
      const guide = html.indexOf('data-variable="akklimatizacio"');
      assert.ok(next >= 0 && guide > next, key);
    }
  });

  it("an order of live animals reads like a plain one while the table is empty, and carries the kind's text once it is not", () => {
    for (const [key, locale] of [
      ["WEBSHOP_ORDER_PLACED", "hu"],
      ["WEBSHOP_ORDER_PLACED_EN", "en"],
    ] as const) {
      const kinds = ["FISH", "INVERTEBRATE", "CORAL"] as const;
      const plain = render(placed([]), key);
      const live = render(placed([...kinds]), key);
      const value = webshopAcclimationValue(kinds, locale);
      if (value === "") {
        assert.equal(live.html, plain.html);
        assert.equal(live.text, plain.text);
      } else {
        assert.ok(live.text.includes(value.split("\n")[0]!));
      }
      assert.equal(live.subject, plain.subject);
      assert.doesNotMatch(live.html, /\{\{|akklimatizacio|<p>\s*<\/p>/);
    }
  });
});

/*
  A VENDEG RENDELES-LAPJANAK CIME A VISSZAIGAZOLO LEVELBEN (a "Rendelesem" oldal hianylistaja; acrobot 43870). MI
  PIROSIT: a hely kikerul az alapertelmezett sablonbol (magyar vagy angol); a cim nelkuli level kap egy ures
  bekezdest vagy egy helykitolto nyers {{...}} jelet; a cim a MASIK nyelv mondataval jon; egy nem https cim vagy egy
  tag-jel kijut a levelbe.
*/
describe("the guest order page's address in the order confirmation", () => {
  const placed = (extra: Record<string, unknown>): WebshopMailFacts =>
    ({
      ...JSON.parse(JSON.stringify(WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"])),
      ...extra,
    }) as WebshopMailFacts;
  const render = (facts: WebshopMailFacts, key: string) => {
    const mail = renderWebshopMail(template(key), facts);
    assert.equal(mail.ok, true);
    if (!mail.ok) throw new Error("not ok");
    return mail;
  };
  const HU_URL = "https://shop.example/hu/rendeles-megtekintese";
  const EN_URL = "https://shop.example/en-hu/rendeles-megtekintese";

  it("both default order confirmations place the sentence, after the acclimatisation value", () => {
    for (const key of ["WEBSHOP_ORDER_PLACED", "WEBSHOP_ORDER_PLACED_EN"]) {
      const html = template(key).bodyHtml;
      const guide = html.indexOf('data-variable="akklimatizacio"');
      const view = html.indexOf('data-variable="rendeles_megtekintes_mondat"');
      assert.ok(guide >= 0 && view > guide, key);
    }
  });

  it("the Hungarian mail carries the Hungarian sentence and the address, in the html and in the text", () => {
    const mail = render(
      placed({ order_view_url: HU_URL }),
      "WEBSHOP_ORDER_PLACED",
    );
    for (const part of [mail.html, mail.text]) {
      assert.ok(part.includes(HU_URL));
      assert.ok(part.includes("A rendelésed állapotát bármikor megnézheted"));
    }
  });

  it("the English mail carries the English sentence and the address", () => {
    const mail = render(
      placed({ locale: "en", order_view_url: EN_URL }),
      "WEBSHOP_ORDER_PLACED_EN",
    );
    for (const part of [mail.html, mail.text]) {
      assert.ok(part.includes(EN_URL));
      assert.ok(part.includes("You can check your order at any time"));
    }
    assert.doesNotMatch(mail.html, /bármikor megnézheted/);
  });

  it("without an address (none sent, or not a plain https one) the mail has no sentence, no empty paragraph and no placeholder", () => {
    const sima = render(
      placed({ order_view_url: null }),
      "WEBSHOP_ORDER_PLACED",
    );
    for (const rossz of [undefined, "http://shop.example/x", "<b>x</b>"]) {
      const mail = render(
        placed({ order_view_url: rossz }),
        "WEBSHOP_ORDER_PLACED",
      );
      assert.equal(mail.html, sima.html, String(rossz));
      assert.equal(mail.text, sima.text, String(rossz));
    }
    assert.doesNotMatch(
      sima.html,
      /rendeles_megtekintes|megnézheted|<p>\s*<\/p>|\{\{/,
    );
    assert.doesNotMatch(sima.text, /megnézheted|\{\{/);
  });
});

/*
  AZ ASZF ES AZ ADATKEZELESI TAJEKOZTATO CIME A VISSZAIGAZOLO LEVELBEN (acrobot 50140). MI PIROSIT: a hely kikerul az
  alapertelmezett sablonbol (magyar vagy angol); a cimpar nelkuli level kap ures bekezdest vagy nyers {{...}} jelet; csak az egyik
  cim kerul a levelbe; a mondat a MASIK nyelven jon; egy nem https cim vagy egy tag-jel kijut a levelbe.
*/
describe("the legal pages' addresses in the order confirmation", () => {
  const placed = (extra: Record<string, unknown>): WebshopMailFacts =>
    ({
      ...JSON.parse(JSON.stringify(WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"])),
      ...extra,
    }) as WebshopMailFacts;
  const render = (facts: WebshopMailFacts, key: string) => {
    const mail = renderWebshopMail(template(key), facts);
    assert.equal(mail.ok, true);
    if (!mail.ok) throw new Error("not ok");
    return mail;
  };
  const HU = {
    aszf: "https://shop.example/hu/jogi/aszf",
    adatkezeles: "https://shop.example/hu/jogi/adatkezeles",
  };
  const EN = {
    aszf: "https://shop.example/en-hu/jogi/aszf",
    adatkezeles: "https://shop.example/en-hu/jogi/adatkezeles",
  };

  it("both default order confirmations place the sentence after the guest order page's sentence", () => {
    for (const key of ["WEBSHOP_ORDER_PLACED", "WEBSHOP_ORDER_PLACED_EN"]) {
      const html = template(key).bodyHtml;
      const view = html.indexOf('data-variable="rendeles_megtekintes_mondat"');
      const legal = html.indexOf('data-variable="jogi_linkek_mondat"');
      assert.ok(view >= 0 && legal > view, key);
    }
  });

  it("the Hungarian mail carries the Hungarian sentence and both addresses, in the html and in the text", () => {
    const mail = render(placed({ legal_urls: HU }), "WEBSHOP_ORDER_PLACED");
    for (const part of [mail.html, mail.text]) {
      assert.ok(part.includes(HU.aszf));
      assert.ok(part.includes(HU.adatkezeles));
      assert.ok(part.includes("Az általános szerződési feltételeket"));
    }
  });

  it("the English mail carries the English sentence and both addresses", () => {
    const mail = render(
      placed({ locale: "en", legal_urls: EN }),
      "WEBSHOP_ORDER_PLACED_EN",
    );
    for (const part of [mail.html, mail.text]) {
      assert.ok(part.includes(EN.aszf));
      assert.ok(part.includes(EN.adatkezeles));
      assert.ok(part.includes("You can read our terms and conditions"));
    }
    assert.doesNotMatch(mail.html, /általános szerződési feltételeket/);
  });

  it("without the pair (none sent, one only, or a not plain https one) the mail has no sentence, no empty paragraph and no placeholder", () => {
    const sima = render(placed({ legal_urls: null }), "WEBSHOP_ORDER_PLACED");
    for (const rossz of [
      undefined,
      { aszf: HU.aszf },
      { aszf: HU.aszf, adatkezeles: "http://shop.example/x" },
      { aszf: "<b>x</b>", adatkezeles: HU.adatkezeles },
    ]) {
      const mail = render(
        placed({ legal_urls: rossz }),
        "WEBSHOP_ORDER_PLACED",
      );
      assert.equal(mail.html, sima.html, JSON.stringify(rossz));
      assert.equal(mail.text, sima.text, JSON.stringify(rossz));
    }
    assert.doesNotMatch(
      sima.html,
      /jogi_linkek|általános szerződési feltételeket|<p>\s*<\/p>|\{\{/,
    );
    assert.doesNotMatch(sima.text, /általános szerződési feltételeket|\{\{/);
  });
});

/*
  A15 (card aba7120c): A CEGES VASARLAS CEGE ES ADOSZAMA A RENDERELT LEVELBEN. MI PIROSIT: a ceges levelben nincs ott a mondat (html es
  szoveg), vagy nem a level nyelven; a mondat nem a tetelek utan, a kovetkezo lepes elott all; a magan levelben marad ures bekezdes
  vagy helyorzo; a ceg neve escape nelkul jut a html-be; egy hibas ceg-adat mas levelet ad, mint a magan.
*/
describe("the company of a company purchase in the rendered confirmation", () => {
  const placed = (extra: Record<string, unknown>): WebshopMailFacts =>
    ({
      ...JSON.parse(JSON.stringify(WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"])),
      buyer_company: null,
      ...extra,
    }) as WebshopMailFacts;
  const render = (facts: WebshopMailFacts, key: string) => {
    const mail = renderWebshopMail(template(key), facts);
    assert.equal(mail.ok, true);
    if (!mail.ok) throw new Error("not ok");
    return mail;
  };
  const COMPANY = { name: "Teszt Kft.", tax_number: "12345676-2-13" };

  it("both default confirmations place the sentence after the items and before the next step", () => {
    for (const key of ["WEBSHOP_ORDER_PLACED", "WEBSHOP_ORDER_PLACED_EN"]) {
      const html = template(key).bodyHtml;
      const items = html.indexOf('data-variable="rendeles_tetelek"');
      const company = html.indexOf('data-variable="ceg_mondat"');
      const next = html.indexOf('data-variable="kovetkezo_lepes"');
      assert.ok(items >= 0 && company > items && next > company, key);
    }
  });

  it("the Hungarian mail names the company and the tax number, in the html and in the text", () => {
    const mail = render(
      placed({ buyer_company: COMPANY }),
      "WEBSHOP_ORDER_PLACED",
    );
    for (const part of [mail.html, mail.text])
      assert.ok(
        part.includes("Számlázási adatok: Teszt Kft., adószám: 12345676-2-13."),
      );
  });

  it("the English mail has the English sentence", () => {
    const mail = render(
      placed({ locale: "en", buyer_company: COMPANY }),
      "WEBSHOP_ORDER_PLACED_EN",
    );
    for (const part of [mail.html, mail.text])
      assert.ok(
        part.includes(
          "Billing details: Teszt Kft., tax number: 12345676-2-13.",
        ),
      );
    assert.doesNotMatch(mail.html, /Számlázási adatok/);
  });

  it("a private purchase (and a bad company) has no sentence, no empty paragraph and no placeholder", () => {
    const sima = render(
      placed({ buyer_company: null }),
      "WEBSHOP_ORDER_PLACED",
    );
    for (const rossz of [
      undefined,
      {},
      { name: "  " },
      { name: 7 },
      "Teszt Kft.",
    ]) {
      const mail = render(
        placed({ buyer_company: rossz }),
        "WEBSHOP_ORDER_PLACED",
      );
      assert.equal(mail.html, sima.html, JSON.stringify(rossz));
      assert.equal(mail.text, sima.text, JSON.stringify(rossz));
    }
    assert.doesNotMatch(
      sima.html,
      /Számlázási adatok|ceg_mondat|<p>\s*<\/p>|\{\{/,
    );
    assert.doesNotMatch(sima.text, /Számlázási adatok|\{\{/);
  });

  it("the company's name is escaped in the html", () => {
    const mail = render(
      placed({ buyer_company: { name: "A <b>&</b> Kft.", tax_number: null } }),
      "WEBSHOP_ORDER_PLACED",
    );
    assert.ok(mail.html.includes("A &lt;b&gt;&amp;&lt;/b&gt; Kft."));
    assert.ok(!mail.html.includes("<b>&</b>"));
  });
});

/*
  A GIFT-CARD ORDER IS NOT A PARCEL (card 125456f5). WHAT TURNS THIS RED: a gift-card confirmation that still says the products
  are being packed or that a tracking number comes; a goods order whose first paragraph or "what happens next" changed; the
  parser dropping the flag, or taking anything but `true` for it.
*/
describe("the order confirmation of a gift-card order", () => {
  const sample = WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"];
  assert.equal(sample.template, "order-placed");
  const orders = (digital: boolean): WebshopMailFacts => ({
    ...(sample as Extract<WebshopMailFacts, { template: "order-placed" }>),
    orders: [
      {
        display_id: 50,
        items: [{ title: "Ajándékkártya", quantity: 1, total: 10000 }],
        shipping: [],
        total: 10000,
        payment: "ONLINE_CARD",
        pickup: false,
        ...(digital ? { digital: true } : {}),
      },
    ],
  });
  const render = (facts: WebshopMailFacts, key: string) => {
    const mail = renderWebshopMail(template(key), facts);
    assert.equal(mail.ok, true);
    return mail.ok ? mail.text : "";
  };

  for (const [key, locale, parcel, byEmail, next, charge, packing] of [
    [
      "WEBSHOP_ORDER_PLACED",
      "hu",
      "bekerült a rendszerünkbe és hamarosan elkezdjük a termékek összekészítését.",
      "bekerült a rendszerünkbe.",
      "Az ajándékkártyát e-mailben küldjük el: azonnal, vagy a választott időpontban.",
      "Az ajándékkártya árát a rendelés után azonnal levonjuk a kártyádról.",
      /összekészít|Összekészítjük|csomagszám|Csomagszám|kiszállított/,
    ],
    [
      "WEBSHOP_ORDER_PLACED_EN",
      "en",
      "officially in our system, and we will soon start preparing your products.",
      "officially in our system.",
      "We send the gift card by e-mail: right away, or at the time you chose.",
      "We charge the price of the gift card to your card right after the order.",
      /preparing your products|getting your order ready|tracking number|prepared|we actually ship/,
    ],
  ] as const) {
    it(`${locale}: goods keep today's words; a gift card goes by e-mail, nothing is packed`, () => {
      const facts = (digital: boolean): WebshopMailFacts => ({
        ...orders(digital),
        ...(locale === "en" ? { locale: "en" as const } : {}),
      });
      const goods = render(facts(false), key);
      assert.ok(goods.includes(parcel), goods);
      assert.match(goods, packing);
      assert.ok(!goods.includes(next));
      const card = render(facts(true), key);
      assert.ok(card.includes(byEmail), card);
      assert.ok(card.includes(next), card);
      assert.ok(card.includes(charge), card);
      assert.doesNotMatch(card, packing);
      // "until then" points at the packing: only goods have it
      const [goodsWait, cardWait] =
        locale === "en"
          ? [
              "Until then, all you have to do is sit back",
              "All you have to do is sit back",
            ]
          : [
              "Addig pedig nincs más dolgod, mint hátradőlni",
              "Nincs más dolgod, mint hátradőlni",
            ];
      assert.ok(goods.includes(goodsWait!), goods);
      assert.ok(card.includes(cardWait!), card);
      assert.doesNotMatch(card, /Addig pedig|Until then/);
    });
  }

  it("the parser keeps `digital: true` and nothing else under that name", () => {
    const parsed = (digital: unknown) => {
      const facts = orders(false) as unknown as {
        orders: Record<string, unknown>[];
      };
      const out = parseWebshopMailFacts("order-placed", {
        ...facts,
        orders: [{ ...facts.orders[0], digital }],
      });
      assert.equal(out.ok, true);
      assert.ok(out.ok && out.facts.template === "order-placed");
      return out.ok && out.facts.template === "order-placed"
        ? out.facts.orders[0]!
        : null;
    };
    assert.equal(parsed(true)!.digital, true);
    for (const other of ["true", 1, false, null]) {
      assert.ok(!("digital" in parsed(other)!));
    }
  });
});

/*
  THE CONFIRMED STATUS MAIL (card 125456f5). WHAT TURNS THIS RED: a gift-card order told it is being made up; a goods order's
  sentence changing.
*/
describe("the confirmed mail of a gift-card order", () => {
  const sample = WEBSHOP_MAIL_SAMPLE_FACTS["order-status-confirmed"];
  const render = (digital: boolean, locale: "hu" | "en") => {
    // the sample is typed as the whole union: "order" narrows it to the mails that carry one
    assert.ok("order" in sample);
    const mail = renderWebshopMail(
      template(
        locale === "en"
          ? "WEBSHOP_ORDER_CONFIRMED_EN"
          : "WEBSHOP_ORDER_CONFIRMED",
      ),
      {
        ...sample,
        ...(locale === "en" ? { locale: "en" as const } : {}),
        order: { ...sample.order, ...(digital ? { digital: true } : {}) },
      } as WebshopMailFacts,
    );
    assert.equal(mail.ok, true);
    return mail.ok ? mail.text : "";
  };

  it("says the card goes by e-mail; goods keep today's words", () => {
    assert.match(
      render(false, "hu"),
      /visszaigazoltuk\. Most összekészítjük\./,
    );
    assert.match(
      render(true, "hu"),
      /visszaigazoltuk\. Az ajándékkártyát e-mailben küldjük el\./,
    );
    assert.match(
      render(false, "en"),
      /confirmed your order\. We are getting it ready now\./,
    );
    assert.match(
      render(true, "en"),
      /confirmed your order\. We send the gift card by e-mail\./,
    );
  });

  it("the parser keeps the flag of a status mail", () => {
    assert.equal(sample.template, "order-status-confirmed");
    const facts = sample as unknown as { order: Record<string, unknown> };
    const out = parseWebshopMailFacts("order-status-confirmed", {
      ...facts,
      order: { ...facts.order, digital: true },
    });
    assert.ok(out.ok && out.facts.template === "order-status-confirmed");
    assert.equal(
      out.ok && out.facts.template === "order-status-confirmed"
        ? out.facts.order.digital
        : null,
      true,
    );
  });
});

/*
  THE PAYMENT MAIL (card 125456f5). WHAT TURNS THIS RED: a gift-card order told a parcel comes; a goods order's sentences
  changing; the parser dropping the flag, or taking anything but `true` for it.
*/
describe("the payment mail of a gift-card order", () => {
  const sample = WEBSHOP_MAIL_SAMPLE_FACTS["payment-succeeded"];
  assert.equal(sample.template, "payment-succeeded");
  const facts = (digital: unknown, locale: "hu" | "en") => {
    const out = parseWebshopMailFacts("payment-succeeded", {
      ...sample,
      ...(locale === "en" ? { locale } : {}),
      digital,
    });
    assert.ok(out.ok);
    return out.facts;
  };
  const render = (digital: unknown, locale: "hu" | "en") => {
    const mail = renderWebshopMail(
      template(
        locale === "en"
          ? "WEBSHOP_PAYMENT_SUCCEEDED_EN"
          : "WEBSHOP_PAYMENT_SUCCEEDED",
      ),
      facts(digital, locale),
    );
    assert.equal(mail.ok, true);
    return mail.ok ? mail.text : "";
  };

  it("says the card goes by e-mail and speaks of no parcel; goods keep today's words", () => {
    for (const [locale, parcel, byEmail] of [
      [
        "hu",
        "A kedvenc termékeid hamarosan úton lesznek feléd!",
        "megérkezett! A rendelésed állapotáról e-mailben értesítünk. Köszönjük",
      ],
      [
        "en",
        "Your favourite products will be on their way to you soon.",
        "complete! We will keep you posted about your order by e-mail. Thank you",
      ],
    ] as const) {
      const goods = render(undefined, locale);
      assert.ok(goods.includes(parcel), goods);
      const card = render(true, locale);
      assert.ok(card.includes(byEmail), card);
      assert.doesNotMatch(card, /csomag|úton|parcel|on their way/);
    }
  });

  it("takes nothing but `true` under that name", () => {
    for (const other of ["true", 1, false, null])
      assert.ok(!("digital" in facts(other, "hu")));
  });
});

/*
  AN ORDER COLLECTED IN THE SHOP HAS NO PARCEL (dontes-levelek §1.1, measured on the test shop 2026-12-28: two store-pickup
  orders were told of a tracking number and of "the items to be shipped"). WHAT TURNS THIS RED: the parser dropping
  `store_pickup`, or the text promising a parcel nobody sends.
*/
describe("the order mail of a store pickup", () => {
  const sample = WEBSHOP_MAIL_SAMPLE_FACTS["order-placed"];
  assert.equal(sample.template, "order-placed");
  const base = (sample as unknown as { orders: Record<string, unknown>[] })
    .orders[0]!;
  const render = (orders: Record<string, unknown>[]) => {
    const out = parseWebshopMailFacts("order-placed", { ...sample, orders });
    assert.ok(out.ok, out.ok ? "" : JSON.stringify(out));
    const mail = renderWebshopMail(template("WEBSHOP_ORDER_PLACED"), out.facts);
    assert.equal(mail.ok, true);
    return mail.ok ? mail.text : "";
  };
  const order = (over: Record<string, unknown>) => ({
    ...base,
    payment: "PAY_AT_STORE",
    pickup: false,
    ...over,
  });
  const atStore =
    "A rendelésedet a boltban veszed át. Szólunk, amikor elkészült.";
  const PLACE =
    "Az átvétel helye: 1106 Budapest, Pesti Gábor utca 35. Nyitvatartás: Kedd-Péntek 10-18, Szombat 10-14, Vasárnap-Hétfő Zárva.";

  it("every part collected: said once, no tracking number, nothing shipped", () => {
    const mail = render([
      order({ store_pickup: true }),
      order({ display_id: 39, pickup: true, store_pickup: true }),
    ]);
    assert.ok(mail.includes("mindkettőt a boltban veszed át"), mail);
    assert.equal(mail.split(`${atStore} ${PLACE}`).length, 2, mail);
    assert.doesNotMatch(mail, /csomagszám|kiszállítandó|élő állatos rendelést/);
  });

  it("one part shipped, one collected: today's words", () => {
    const mail = render([
      order({}),
      order({ display_id: 39, pickup: true, store_pickup: true }),
    ]);
    assert.ok(mail.includes("a kiszállítandó tételeké"), mail);
    assert.ok(mail.includes("A csomagszámot a csomag feladása után küldjük."));
    assert.ok(
      mail.includes(`Az élő állatos rendelést a boltban veszed át. ${PLACE}`),
      mail,
    );
    assert.ok(!mail.includes(atStore), mail);
  });

  it("every part shipped, or a flag that is not `true`: the parcel's words", () => {
    for (const store_pickup of [undefined, "true", false]) {
      const mail = render([order({ payment: "ONLINE_CARD", store_pickup })]);
      assert.ok(mail.includes("A csomagszámot"), mail);
      assert.doesNotMatch(mail, /boltban veszed át|Nyitvatartás/);
    }
  });

  it("the letter that it can be collected says where and when, in the order's language", () => {
    const text = (english: boolean) => {
      const out = parseWebshopMailFacts("order-status-ready_for_pickup", {
        ...WEBSHOP_MAIL_SAMPLE_FACTS["order-status-ready_for_pickup"],
        ...(english ? { locale: "en" } : {}),
      });
      assert.ok(out.ok);
      const mail = renderWebshopMail(
        template(`WEBSHOP_ORDER_READY_FOR_PICKUP${english ? "_EN" : ""}`),
        out.facts,
      );
      assert.ok(mail.ok);
      return mail.text;
    };
    assert.ok(text(false).includes(PLACE), text(false));
    assert.ok(
      text(true).includes(
        "Collection point: 1106 Budapest, Pesti Gábor utca 35. Opening hours: Tue-Fri 10-18, Sat 10-14, Sun-Mon Closed.",
      ),
      text(true),
    );
  });

  it("a payment of a store pickup says nothing of a parcel", () => {
    const paid = WEBSHOP_MAIL_SAMPLE_FACTS["payment-succeeded"];
    const out = parseWebshopMailFacts("payment-succeeded", {
      ...paid,
      store_pickup: true,
    });
    assert.ok(out.ok);
    const mail = renderWebshopMail(
      template("WEBSHOP_PAYMENT_SUCCEEDED"),
      out.facts,
    );
    assert.equal(mail.ok, true);
    if (!mail.ok) return;
    assert.ok(mail.text.includes("A rendelésed állapotáról e-mailben"));
    assert.doesNotMatch(mail.text, /csomag/);
  });
});
