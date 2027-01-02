/**
 * THE WEBSHOP'S CUSTOMER MAILS, RENDERED BY THE OS.
 *
 * Balazs's decision, 2026-10-05 20:11 UTC: the OS renders, the webshop sends.
 * The webshop posts the FACTS it already builds for each mail today (commerce
 * `apps/backend/src/workflows/utils/webshop-mail/*`); this file turns them into
 * the template's values and blocks. The variable names are the OS's own, so
 * the webshop never maps them.
 *
 * WHAT IS A VALUE AND WHAT IS A BLOCK. A value is text the editor places in a
 * sentence (`{{rendeles_szam}}`). A block is a styled, conditional piece that
 * only the system can build right (the item list, the "pay on delivery" box,
 * the carrier box with its logo): its inside is not editable, only its place
 * (`mail-blocks.ts`).
 *
 * A CONDITIONAL SENTENCE IS A VALUE THAT MAY BE EMPTY (the mixed cart's line,
 * the pickup order's line). Standing alone in a paragraph, an empty one
 * leaves no paragraph behind (`renderMailTemplateWithBlocks`).
 *
 * The wording is today's commerce wording, measured at commerce `origin/main`
 * 089a1e2, so the defaults say what customers get today.
 */
import { ACROPORA_COMPANY } from "./company.js";
import type { MailBlock, MailBlocks } from "./mail-blocks.js";
import {
  isWebshopLivestockKind,
  WEBSHOP_ACCLIMATION_TEXTS,
  webshopAcclimationValue,
  type WebshopAcclimationTexts,
  type WebshopLivestockKind,
} from "./webshop-acclimation.js";
import {
  WEBSHOP_USAGE_GUIDE_TEXT,
  webshopDoseLine,
} from "./webshop-usage-guide.js";
import {
  WEBSHOP_ENGLISH_KEY_SUFFIX,
  type MailTemplateValues,
} from "./mail-template.js";

/** BANK_TRANSFER: prepayment by transfer (card bb3a6bd5, commerce #506). */
export type WebshopPaymentRole =
  "ONLINE_CARD" | "COD" | "PAY_AT_STORE" | "BANK_TRANSFER";

export interface WebshopMailLine {
  readonly title: string;
  readonly quantity: number;
  readonly total: number;
  /** The line's price before a coupon; the shop sends it only when a coupon changed it. */
  readonly original_total?: number;
}

/** commerce `LoadedOrder`, without what the mail does not show. */
export interface WebshopMailOrder {
  readonly display_id: number | string;
  readonly items: readonly WebshopMailLine[];
  readonly shipping: readonly {
    readonly name: string;
    readonly amount: number;
    readonly original_amount?: number;
  }[];
  readonly total: number;
  readonly payment: WebshopPaymentRole | null;
  /*
    What stands between the lines and the total, each sent only when there is one: a coupon's gross discount, what a gift
    card paid, what points paid, what was given back. OPTIONAL (`facts_version` stays 1): a shop that does not send them gets the lines as before.
  */
  readonly discount?: number;
  readonly gift_card?: number;
  readonly points_credit?: number;
  /** money given back on an order that stands: the total is already without it */
  readonly refunded?: number;
  /**
   * Gift cards only: they go by e-mail, nothing is packed or sent. OPTIONAL and
   * tolerant, like `livestock_kinds`: without it the mail is what it was.
   */
  readonly digital?: boolean;
  /**
   * The buyer collects this order in the shop (the store pickup delivery): no parcel, no tracking number. OPTIONAL and
   * tolerant: without it the mail is what it was.
   */
  readonly store_pickup?: boolean;
}

/** commerce `MailOrder`: the pickup half of a mixed cart is `pickup: true`. */
export interface WebshopPlacedOrder extends WebshopMailOrder {
  readonly pickup: boolean;
  /**
   * The kinds of live animal among the order's lines (commerce #684, V2.6), for
   * the acclimatisation section (`webshop-acclimation.ts`). OPTIONAL and
   * tolerant: a webshop that does not send it, or sends something else, means
   * no kinds, never a refused mail (`facts_version` stays 1).
   */
  readonly livestock_kinds?: readonly WebshopLivestockKind[];
}

/**
 * One product's usage guide in the shipped mail (V3.3, card 69b5f2ef, korall's spec point 3): the product's name, the
 * "Mire való" part of its approved guide, the manufacturer's dose, and the product page where the whole guide stands. The
 * spec's four cases come from which of them the shop sends:
 *
 *   A  excerpt and dose          the excerpt, the dose line(s), the link
 *   B  excerpt, no dose          the excerpt, the fallback sentence in place of the dose, the link
 *   C  dose, no excerpt          the dose line(s), the link
 *   D  neither                   only a treatment (`fallback_scope`) stays, with the fallback sentence; others are dropped
 */
export interface WebshopUsageGuide {
  readonly title: string;
  /** Empty when the product has no approved guide (cases C and D). */
  readonly excerpt: string;
  /**
   * The manufacturer's dose in the OS canonical form (`5 ml/100 L/day`, `webshopDoseLine`), from a VERIFIED, public fact
   * only; at most `WEBSHOP_USAGE_GUIDE_LIMITS.dosing`. Missing or empty: no dose. OPTIONAL: an older shop does not send it.
   */
  readonly dosing?: readonly string[];
  /**
   * A water treatment, additive or chemical (the Product Knowledge scope, spec point 4): with neither an excerpt nor a dose
   * it still gets the fallback sentence under its name (case D). OPTIONAL, missing is false.
   */
  readonly fallback_scope?: boolean;
  readonly url: string | null;
}

/**
 * A mail is not a manual: at most `shown` products get a section (then one "the rest is on the product page" line), and the
 * reader keeps at most `count`, enough to know there are more; an excerpt at most `excerpt` long, at most `dosing` lines.
 */
export const WEBSHOP_USAGE_GUIDE_LIMITS = {
  count: 10,
  shown: 8,
  excerpt: 400,
  dosing: 2,
} as const;

/** commerce `ShippedMailFacts`. */
export interface WebshopShippedFacts {
  readonly display_id: number | string;
  readonly carrier: "foxpost" | "gls" | "mpl";
  readonly destination_title: string;
  readonly destination_address: string;
  readonly gls_point: boolean;
  readonly tracking_number: string;
  readonly tracking_url: string | null;
  readonly items: readonly {
    readonly title: string;
    readonly quantity: number;
  }[];
  readonly cod_amount: number | null;
  readonly foxpost_logo_url: string | null;
  /**
   * The GLS logo for the parcel's kind (point, locker or home), absolute;
   * `null` or missing: no image. commerce G3 (#490), murena 26590.
   */
  readonly gls_logo_url?: string | null;
  /** A GLS point's kind, `parcel-shop` / `parcel-locker`: the logo's alt text. */
  readonly gls_point_type?: string | null;
  /**
   * MPL (card 0588e52b, commerce #980): the parcel goes to an MPL point (false: home), and the point's kind in the customer's
   * words ("Posta", "MPL Postapont", "MPL csomagautomata"). OPTIONAL, as the GLS fields were added: `facts_version` stays 1.
   */
  readonly mpl_point?: boolean;
  readonly mpl_point_type?: string | null;
  /**
   * The usage guides of the parcel's products that have one (V3.3 S3). OPTIONAL and tolerant, like `livestock_kinds`: a
   * webshop that does not send it, or sends something else, means no guide section, never a refused mail (`facts_version`
   * stays 1), so the OS and the webshop can be deployed in either order.
   */
  readonly usage_guides?: readonly WebshopUsageGuide[];
}

/**
 * THE CUSTOMER'S DATA AS THE ACCOUNT MAILS SHOW IT (card cdb171a9; Balázs's UNAS texts 1 and 2: the contact, the billing and shipping address under the
 * greeting). Every part but the e-mail address may be missing: an account has no phone or address until the customer gives one.
 */
export interface WebshopCustomerAddress {
  readonly name: string | null;
  readonly company: string | null;
  readonly tax_id: string | null;
  readonly line1: string;
  readonly postal_code: string;
  readonly city: string;
  readonly country: string | null;
}
export interface WebshopCustomerData {
  readonly name: string | null;
  readonly email: string;
  readonly phone: string | null;
  readonly billing: WebshopCustomerAddress | null;
  readonly shipping: WebshopCustomerAddress | null;
}

/** commerce `RefundMailFacts`. */
export interface WebshopRefundFacts {
  readonly display_id: number | string;
  readonly amount: number;
  readonly refunded_total: number;
  readonly last4: string | null;
}

/**
 * One part of what the customer of a called-off order gets back (commerce `order-refunds.ts`, card 3d48e648): a means of payment,
 * its amount, and whether it really went back. `card_hold` is an amount held and never charged.
 */
export const WEBSHOP_REFUND_KINDS = [
  "gift_card",
  "card",
  "card_hold",
  "transfer",
  "other",
] as const;
export type WebshopRefundKind = (typeof WEBSHOP_REFUND_KINDS)[number];
export interface WebshopRefundPart {
  readonly kind: WebshopRefundKind;
  readonly amount: number;
  readonly done: boolean;
}

export const WEBSHOP_STATUS_TEMPLATES = [
  "order-status-confirmed",
  "order-status-out_for_delivery",
  "order-status-ready_for_pickup",
  "order-status-closed",
  // card cdb171a9 (nautilus B2, B3; Balázs 2026-12-17: "a vásárlónál is bejelölt esetekben küldünk levelet"): the two statuses that had no mail
  "order-status-stocking",
  "order-status-closed_unsuccessfully",
] as const;

/**
 * Sent with every template (murena 26552): the customer's name from the
 * billing address, family name first, and the order's creation time. No mail
 * uses them by default; an editor may.
 */
export interface WebshopMailCommonFacts {
  readonly customer_name?: string | null;
  readonly order_created_at?: string | null;
  /**
   * The language the customer ordered in (commerce `storefront_locale`).
   * Missing means Hungarian: every order before the English storefront, and a
   * webshop that does not send it yet. It is optional, and `facts_version`
   * stays 1, so the OS and the webshop can be deployed in either order.
   */
  readonly locale?: WebshopMailLocale;
  /**
   * The address of the storefront's guest order page in the mail's language (commerce `order_view_url`), or null.
   * OPTIONAL and tolerant, like `livestock_kinds`: a webshop that does not send it, or sends something that is not a
   * plain https address, means no link, never a refused mail (`facts_version` stays 1).
   */
  readonly order_view_url?: string | null;
}

export const WEBSHOP_MAIL_LOCALES = ["hu", "en"] as const;
export type WebshopMailLocale = (typeof WEBSHOP_MAIL_LOCALES)[number];

/** The two legal pages of the shop the confirmation links to. */
export interface WebshopLegalUrls {
  readonly aszf: string;
  readonly adatkezeles: string;
}

/** The company of a company purchase (commerce `buyer_company`): the billing address's company name and its tax number. */
export interface WebshopBuyerCompany {
  readonly name: string;
  readonly tax_number: string | null;
}

/** The facts of one mail, by the webshop's own template name. */
export type WebshopMailFacts = WebshopMailCommonFacts & WebshopTemplateFacts;

type WebshopTemplateFacts =
  | {
      readonly template: "order-placed";
      readonly orders: readonly WebshopPlacedOrder[];
      /**
       * The version of the legal documents the customer accepted at checkout
       * (commerce `aszf_elfogadas.verzio`), P0 #2: the legal part of the
       * confirmation is that version's (`webshop-legal.ts`). Missing or null:
       * no legal part, as before.
       */
      readonly legal_version?: string | null;
      /**
       * The addresses of the shop's ASZF and privacy-notice pages in the mail's language (commerce `legal_urls`), or
       * null: the shop sends them only behind its Fogyasztóbarát switch. The confirmation carries a sentence with the
       * two links. OPTIONAL and tolerant, like `order_view_url`: anything that is not a plain https address pair means
       * no sentence, never a refused mail (`facts_version` stays 1).
       */
      readonly legal_urls?: WebshopLegalUrls | null;
      /**
       * The company and the tax number of a COMPANY purchase (commerce `buyer_company`, card aba7120c, A15), or absent/null for a
       * private one. The confirmation carries a billing sentence with them. OPTIONAL and tolerant, like `legal_urls`: anything
       * that is not a company name (text) means no sentence, never a refused mail (`facts_version` stays 1).
       */
      readonly buyer_company?: WebshopBuyerCompany | null;
      /**
       * A mixed cart whose pickup (live animal) order could not be made at placement (commerce, card 9bd4da02): the
       * shipped order's confirmation says so, with the whole shared card hold and the shipped part of it (both from the
       * payment, not the order's total) when the card was shared; without amounts if the shop could not read them.
       * OPTIONAL and tolerant: absent or malformed means the usual mail.
       */
      readonly pickup_pending?: {
        readonly held_total: number | null;
        readonly shipped_part: number | null;
      } | null;
      /** The same pickup order's own, later confirmation: paid from the amount already held when the card was shared. */
      readonly pickup_followup?: { readonly shared_card: boolean } | null;
    }
  | {
      readonly template: (typeof WEBSHOP_STATUS_TEMPLATES)[number];
      readonly order: WebshopMailOrder;
      /**
       * Only with `order-status-closed_unsuccessfully`: what goes back to the customer. EMPTY: no money came, the mail says
       * nothing about money. Null or absent (the shop could not read it, or does not send it yet): a sentence that claims
       * nothing about how it goes back. OPTIONAL and tolerant (`facts_version` stays 1).
       */
      readonly refunds?: readonly WebshopRefundPart[] | null;
      /**
       * Only with `order-status-closed_unsuccessfully`: the pickup order of this mixed cart was never made and is not coming
       * (card c550937d). Sent only when true (`facts_version` stays 1).
       */
      readonly pickup_dropped?: boolean;
    }
  | {
      readonly template: "order-shipped";
      readonly shipped: WebshopShippedFacts;
    }
  | {
      readonly template: "order-payment-delayed";
      readonly order: WebshopMailOrder;
      /** The released hold: both orders of a mixed cart. */
      readonly amount: number;
      readonly pickup_display_id: number | string | null;
    }
  | {
      readonly template: "order-payment-link" | "order-payment-reminder";
      readonly order: WebshopMailOrder;
      readonly url: string;
      readonly expires_at: string;
      /** What the link charges: both orders of a mixed cart. */
      readonly amount: number;
      readonly pickup: WebshopMailOrder | null;
    }
  | {
      readonly template: "payment-refunded";
      readonly refund: WebshopRefundFacts;
    }
  | {
      /**
       * The order split in two (card 0a14f739 C/3; murena 26656): `order` is
       * the first part with its reduced lines and total, `split_order` the
       * part that comes later. `payment` is the ORIGINAL order's way of
       * paying: a card split's later part has no payment yet when this goes.
       */
      readonly template: "order-split";
      readonly order: WebshopMailOrder;
      readonly split_order: WebshopMailOrder;
      readonly payment: WebshopSplitPayment;
    }
  | {
      /**
       * The acknowledgement of a problem report the customer filed (V1.2
       * slice 4; the text is acrobot's, Balázs said yes 2026-11-04): the
       * order's number and the case reference the page gave. No promise of a
       * time or an outcome. Sent only through this renderer: the webshop has
       * no built-in text for it (Balázs, 2026-10-05: no fallback mail).
       */
      readonly template: "problem-report-received";
      readonly display_id: number | string;
      readonly report_id: string;
    }
  | {
      /**
       * The acknowledgement of a withdrawal declaration the customer made
       * (commerce V0.3 slice 2; 45/2014. Korm. rendelet 22. §: the
       * acknowledgement goes on a durable medium, without undue delay, and
       * this mail is that medium). The order's number, the declaration's
       * reference, the name it was signed with and the time it came in; the
       * lines it names go as ids, and as titles when the shop could read them
       * (`item_titles`, optional: the acknowledgement is a legal one and must
       * go out without them, so the titles are decoration the parser
       * normalises, never a reason to refuse the mail). The wording is a DRAFT on Balázs's list
       * (Eldöntendő, 3rd point): no deadline, no outcome, no statutory
       * sentence. Sent only through this renderer, behind the shop's switch.
       */
      readonly template: "withdrawal-received";
      readonly display_id: number | string;
      readonly withdrawal_id: string;
      readonly declared_name: string;
      readonly item_ids: readonly string[];
      /** the titles of the lines, as the order shows them; the mail lists them when there are any */
      readonly item_titles?: readonly string[];
      readonly received_at: string;
    }
  | {
      /**
       * The newsletter's confirmation (double opt-in, commerce card
       * d707cf5f): the link that confirms the sign-up (it works once, until
       * `expires_at`), and the link that leaves the list. There is no order
       * behind it: the common `order_created_at` and `order_view_url` are
       * null, `customer_name` is the name typed into the sign-up. The text is
       * a proposal on Balázs's list; the shop sends it only behind its switch.
       */
      readonly template: "newsletter-confirm";
      readonly confirm_url: string;
      readonly unsubscribe_url: string;
      readonly expires_at: string;
    }
  | {
      /**
       * The customer's password-reset link (`auth.password_reset`, commerce
       * card 7bfca4eb): the link to the storefront's new-password page with the
       * token in the query, and how long it lives (Medusa's fixed 15 minutes),
       * so the mail can say it. There is no order behind it: the common
       * `order_created_at` and `order_view_url` are null, `customer_name` is the
       * account's name when it has one. The text is a proposal; the shop sends
       * it only behind ACROPORA_PASSWORD_RESET_MAIL on the test shop.
       */
      readonly template: "password-reset";
      readonly reset_url: string;
      readonly valid_minutes: number;
    }
  | {
      /**
       * THE PAYMENT REACHED US (card cdb171a9; Balázs 2026-12-17, UNAS "Sikeres fizetés"): the money is really there, a card charge (the card is
       * charged when the parcel is made up, not when the order is placed) or a bank transfer that arrived. NOT the order confirmation: that goes
       * when the order is placed. The order's number and the amount paid.
       */
      readonly template: "payment-succeeded";
      readonly display_id: number | string;
      readonly amount: number;
      /** Gift cards only (card 125456f5): the mail then speaks of no parcel. */
      readonly digital?: boolean;
      /** Collected in the shop: no parcel either. */
      readonly store_pickup?: boolean;
    }
  | {
      /**
       * THE CARD PAYMENT FAILED AT THE CHECKOUT (card cdb171a9; Balázs 2026-12-17, UNAS "Sikertelen fizetés"): there is no order behind it (the
       * order is placed after a good payment), so the common `order_created_at` and `order_view_url` are null. `retry_url` is the page the customer
       * pays again from (the cart), `amount` what the cart came to, or null when the shop could not read it.
       */
      readonly template: "payment-failed";
      readonly retry_url: string;
      readonly amount: number | null;
    }
  | {
      /**
       * THE OLD SHOP CLOSES (V1 K6, slice 3; commerce task commerce-vevo-migracio): the mail to a customer moved over from the UNAS
       * who has not signed in to the new shop yet. It carries NO reset token (Medusa's lives a fixed 15 minutes, and this mail is
       * read days later): the link is the storefront's "Elfelejtett jelszó" page, where the customer asks for a fresh one, and the
       * day the old shop closes. No order behind it: `order_created_at` and `order_view_url` are null. The text is a proposal, Balázs
       * approves it; the shop sends it only behind its own switch.
       */
      readonly template: "unas-closing";
      /** the new webshop's address (Balázs 2026-12-15: the mail goes BEFORE the switch, to every registered UNAS customer) */
      readonly new_shop_url: string;
      readonly forgot_password_url: string;
      /** the day the old shop closes, an ISO date or date-time */
      readonly closes_at: string;
    }
  | {
      /**
       * THE PASSWORD SETUP (commerce task commerce-jelszobeallito-level; Balázs 2026-12-13): to a customer moved over from the UNAS
       * who has not signed in by the time the old passwords stop being taken over, before the UNAS is terminated. NO reset token,
       * for the closing mail's reason: the link is the "Elfelejtett jelszó" page. No order behind it. The text is a proposal, Balázs
       * or Luca approves it; the shop sends it only behind its own switch.
       */
      readonly template: "unas-password-setup";
      readonly new_shop_url: string;
      readonly forgot_password_url: string;
    }
  | {
      /**
       * Google sign-in's confirmation link (commerce card 28d69de0, slice 3):
       * a Google address the shop cannot take as proof of a mailbox (anything
       * but gmail) is tied to the existing account only after this link is
       * opened. The link goes to the storefront's confirmation page (the token
       * in the query; the page asks before anything is tied), and lives for
       * `valid_minutes` (the shop's 30). No order: `order_created_at` and
       * `order_view_url` are null, `customer_name` is the account's.
       */
      readonly template: "google-link-confirm";
      readonly confirm_url: string;
      readonly valid_minutes: number;
    }
  | {
      /**
       * THE CUSTOMER REGISTERED (card cdb171a9; Balázs's UNAS text 1): the welcome with the data the account holds, and the loyalty bonus the shop really
       * credited (`loyalty_points`, null when none: the mail promises no points the account does not have). No order behind it.
       */
      readonly template: "customer-registered";
      readonly customer: WebshopCustomerData;
      readonly loyalty_points: number | null;
    }
  | {
      /** THE CUSTOMER'S DATA CHANGED (card cdb171a9; Balázs's UNAS text 2): the data as it stands now. No order behind it. */
      readonly template: "customer-updated";
      readonly customer: WebshopCustomerData;
    }
  | {
      /**
       * THE PASSWORD WAS SET OR CHANGED (card cdb171a9): the notice after the new password stands. `forgot_password_url` is the "Elfelejtett jelszó" page for
       * someone who did not do it themselves. No order behind it.
       */
      readonly template: "password-changed";
      readonly forgot_password_url: string;
    }
  | {
      /**
       * THE CUSTOMER DELETED THEIR ACCOUNT (commerce #1153, #1155; Balázs's UNAS text 4): the notice to the address the account had. The shop
       * reads the name and the address before the deletion; nothing else rides with it. No order behind it.
       */
      readonly template: "customer-deleted";
    }
  | {
      /** THE CUSTOMER LEFT THE NEWSLETTER (card cdb171a9; Balázs's UNAS text 10): the confirmation of the leaving. Nothing to click: it is one click already. */
      readonly template: "newsletter-unsubscribed";
    }
  | {
      /**
       * The confirmation of an account's address (commerce task megerositett-cim): sent when an account is opened, and again when its
       * holder asks for it. Anybody can type anybody's address into a sign-up, so this mail may reach a person who asked for nothing:
       * it carries NOTHING that was typed in. `customer_name` is null whatever the shop sends (`parseWebshopMailFacts`), and there is no
       * order. The link works only for the signed-in holder of the account and lives for `valid_days`.
       */
      readonly template: "address-confirm";
      readonly confirm_url: string;
      readonly valid_days: number;
    }
  | {
      /**
       * The notice that a Google sign-in was tied to the account (commerce
       * card 28d69de0, slice 3). `password_removed`: the account's
       * never-verified password was removed with the tie (someone else may
       * have registered the address with it); then the mail says where a new
       * one is set (`password_url`, the "Elfelejtett jelszó" page).
       */
      readonly template: "google-linked";
      readonly password_removed: boolean;
      readonly password_url: string;
    }
  | {
      /**
       * The stock alert's confirmation ("Szólj, ha jön hasonló", commerce
       * card 0c1265d2, acropora-commerce #701): the newsletter's double
       * opt-in, plus what the address signed up for (`subject_label`, a
       * species "Acropora abrolhosensis" or a product's title). No name was
       * asked: `customer_name`, `order_created_at` and `order_view_url` are
       * null. The text is a proposal; the shop sends it only behind
       * ACROPORA_STOCK_ALERT on the test shop.
       */
      readonly template: "stock-alert-confirm";
      readonly confirm_url: string;
      readonly unsubscribe_url: string;
      readonly expires_at: string;
      readonly subject_label: string;
    }
  | {
      /**
       * The stock alert's arrival (commerce card 0c1265d2): ONE mail to a
       * confirmed sign-up when a piece of what it waits for can be bought.
       * `subject_label` is what was waited for (a species or a product's
       * title), `product_title` and `product_url` the piece that came and its
       * storefront page, `unsubscribe_url` the leaving link. No name, no order:
       * `customer_name`, `order_created_at` and `order_view_url` are null. The
       * text is a proposal; the shop sends it only behind ACROPORA_STOCK_ALERT
       * on the test shop.
       */
      readonly template: "stock-alert-arrival";
      readonly subject_label: string;
      readonly product_title: string;
      readonly product_url: string;
      readonly unsubscribe_url: string;
    };

/** How a split order is paid, from the original order (murena 26656). */
export type WebshopSplitPayment = "card" | "cod" | "store" | "transfer";
export const WEBSHOP_SPLIT_PAYMENTS: readonly WebshopSplitPayment[] = [
  "card",
  "cod",
  "store",
  "transfer",
];

export type WebshopMailTemplate = WebshopMailFacts["template"];

/**
 * The webshop's template name and the OS template key. The webshop's names
 * are canonical (they are in its notification records); the OS key carries
 * the `WEBSHOP_` prefix next to the service keys.
 */
export const WEBSHOP_MAIL_KEYS = {
  "order-placed": "WEBSHOP_ORDER_PLACED",
  "order-status-confirmed": "WEBSHOP_ORDER_CONFIRMED",
  "order-status-out_for_delivery": "WEBSHOP_ORDER_OUT_FOR_DELIVERY",
  "order-status-ready_for_pickup": "WEBSHOP_ORDER_READY_FOR_PICKUP",
  "order-shipped": "WEBSHOP_ORDER_SHIPPED",
  "order-payment-delayed": "WEBSHOP_SHIPPING_DELAYED",
  "order-payment-link": "WEBSHOP_PAYMENT_LINK",
  "order-payment-reminder": "WEBSHOP_PAYMENT_REMINDER",
  "payment-refunded": "WEBSHOP_REFUND",
  "order-status-closed": "WEBSHOP_ORDER_CLOSED",
  "order-status-stocking": "WEBSHOP_ORDER_STOCKING",
  "order-status-closed_unsuccessfully": "WEBSHOP_ORDER_CLOSED_UNSUCCESSFULLY",
  "order-split": "WEBSHOP_ORDER_SPLIT",
  "problem-report-received": "WEBSHOP_PROBLEM_REPORT_RECEIVED",
  "withdrawal-received": "WEBSHOP_WITHDRAWAL_RECEIVED",
  "newsletter-confirm": "WEBSHOP_NEWSLETTER_CONFIRM",
  "password-reset": "WEBSHOP_PASSWORD_RESET",
  "payment-succeeded": "WEBSHOP_PAYMENT_SUCCEEDED",
  "payment-failed": "WEBSHOP_PAYMENT_FAILED",
  "customer-registered": "WEBSHOP_CUSTOMER_REGISTERED",
  "customer-updated": "WEBSHOP_CUSTOMER_UPDATED",
  "password-changed": "WEBSHOP_PASSWORD_CHANGED",
  "newsletter-unsubscribed": "WEBSHOP_NEWSLETTER_UNSUBSCRIBED",
  "customer-deleted": "WEBSHOP_CUSTOMER_DELETED",
  "unas-closing": "WEBSHOP_UNAS_CLOSING",
  "unas-password-setup": "WEBSHOP_UNAS_PASSWORD_SETUP",
  "google-link-confirm": "WEBSHOP_GOOGLE_LINK_CONFIRM",
  "google-linked": "WEBSHOP_GOOGLE_LINKED",
  "address-confirm": "WEBSHOP_ADDRESS_CONFIRM",
  "stock-alert-confirm": "WEBSHOP_STOCK_ALERT_CONFIRM",
  "stock-alert-arrival": "WEBSHOP_STOCK_ALERT_ARRIVAL",
} as const satisfies Record<WebshopMailTemplate, string>;

export const SHOP_NAME = "Acropora tengeri akvarisztika";
export const SHOP_CONTACT = "webshop@acropora.hu";

/**
 * Forint, whole, grouped by three with a no-break space: "14 000 Ft". Written
 * out, as in commerce: hu-HU `Intl` leaves four digits ungrouped ("3500").
 */
export function mailForint(amount: number): string {
  const whole = Math.round(amount);
  const digits = String(Math.abs(whole)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${whole < 0 ? "-" : ""}${digits} Ft`;
}

/** "2026. október 11.", the shop's own calendar day. */
export function hungarianDay(iso: string): string {
  return new Intl.DateTimeFormat("hu-HU", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(iso));
}

/**
 * The shop's own calendar day in a language: "2026. október 11." in
 * Hungarian, "11 October 2026" in English (en-GB, the order day first).
 */
export function mailDay(
  iso: string,
  locale: WebshopMailLocale | undefined,
): string {
  if (locale !== "en") return hungarianDay(iso);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(iso));
}

/** A link's lifetime in days: "7 nap" / "7 days". */
const mailDays = (
  days: number,
  locale: WebshopMailLocale | undefined,
): string =>
  locale === "en" ? `${days} ${days === 1 ? "day" : "days"}` : `${days} nap`;

/**
 * A link's lifetime as the mail says it: "15 perc" / "15 minutes" (whole minutes; one hour or more as whole hours: "1 óra" / "1 hour").
 * The password-reset link lives for minutes, not days, so `mailDay` cannot name it.
 */
export function mailMinutes(
  minutes: number,
  locale: WebshopMailLocale | undefined,
): string {
  const whole = Math.max(1, Math.round(minutes));
  if (whole >= 60 && whole % 60 === 0) {
    const hours = whole / 60;
    return locale === "en"
      ? `${hours} ${hours === 1 ? "hour" : "hours"}`
      : `${hours} óra`;
  }
  return locale === "en"
    ? `${whole} ${whole === 1 ? "minute" : "minutes"}`
    : `${whole} perc`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Only an http(s) address goes into an `href` or `src` the system writes. */
function webAddress(url: string | null, httpsOnly = false): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const allowed = httpsOnly ? ["https:"] : ["http:", "https:"];
    return allowed.includes(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const H2 = 'style="font-size:16px;margin:20px 0 8px;"';
const UL = 'style="padding-left:18px;margin:0;"';
const ORANGE_LABEL =
  'style="margin:0;color:#d97b2f;font-size:11px;font-weight:bold;letter-spacing:0.08em;"';

/**
 * A titled list: an `<h2>` and its `<ul>`, and the same as text. The text
 * title ends in a colon, as in commerce, except the order confirmation's
 * section titles ("Rendelés #38").
 */
function listBlock(
  sections: readonly {
    title: string;
    lines: readonly string[];
    after?: string | null;
  }[],
  textColon = true,
): MailBlock {
  return {
    html: sections
      .map(
        (s) =>
          `<h2 ${H2}>${escapeHtml(s.title)}</h2>` +
          `<ul ${UL}>${s.lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>` +
          (s.after ? `<p>${escapeHtml(s.after)}</p>` : ""),
      )
      .join(""),
    text: sections
      .map((s) =>
        [
          textColon ? `${s.title}:` : s.title,
          ...s.lines.map((l) => `- ${l}`),
          ...(s.after ? [s.after] : []),
        ].join("\n"),
      )
      .join("\n\n"),
  };
}

/**
 * THE USAGE GUIDES IN THE SHIPPED MAIL (V3.3, korall's spec points 2-4): a title and an intro, per product its name, the
 * excerpt, the dose line(s) or the fallback sentence, and the product page's link, then one closing line. `null` when no
 * product has an excerpt or a dose (a parcel of treatments with neither gets no section either: the fallback sentence alone
 * would fill a mail with nothing), so the mail is word for word today's.
 */
function usageGuideBlock(
  guides: readonly WebshopUsageGuide[],
): MailBlock | null {
  const u = WEBSHOP_USAGE_GUIDE_TEXT;
  const drawn = guides
    .map((g) => {
      const doses = (g.dosing ?? [])
        .map(webshopDoseLine)
        .filter((line): line is string => line !== null)
        .slice(0, WEBSHOP_USAGE_GUIDE_LIMITS.dosing)
        .map((line) => `${u.dosePrefix} ${line}`);
      const content = g.excerpt !== "" || doses.length > 0;
      // case D outside the treatments: the product is left out
      if (!content && g.fallback_scope !== true) return null;
      return {
        title: g.title,
        content,
        lines: [
          ...(g.excerpt ? [g.excerpt] : []),
          ...(doses.length > 0 ? doses : [u.fallback]),
        ],
        url: content ? g.url : null,
      };
    })
    .filter((g) => g !== null);
  if (!drawn.some((g) => g.content)) return null;
  const shown = drawn.slice(0, WEBSHOP_USAGE_GUIDE_LIMITS.shown);
  const rest = drawn.length > shown.length;
  return {
    html:
      `<h2 ${H2}>${escapeHtml(u.title)}</h2>` +
      `<p>${escapeHtml(u.intro)}</p>` +
      shown
        .map(
          (g) =>
            `<p style="margin:0 0 12px;"><strong>${escapeHtml(g.title)}</strong>` +
            g.lines.map((l) => `<br />${escapeHtml(l)}`).join("") +
            (g.url
              ? `<br /><a href="${escapeHtml(g.url)}">${escapeHtml(u.link)}</a>`
              : "") +
            "</p>",
        )
        .join("") +
      (rest ? `<p>${escapeHtml(u.rest)}</p>` : "") +
      `<p>${escapeHtml(u.closing)}</p>`,
    text: [
      u.title,
      u.intro,
      ...shown.map((g) =>
        [g.title, ...g.lines, ...(g.url ? [`${u.link}: ${g.url}`] : [])].join(
          "\n",
        ),
      ),
      ...(rest ? [u.rest] : []),
      u.closing,
    ].join("\n\n"),
  };
}

/** What goes back, a line for each part; nothing at all when no money came. The bank's own delay only after a card refund that went out. */
function refundBlock(
  parts: readonly WebshopRefundPart[] | null | undefined,
  t: WebshopMailText,
  pickupDropped = false,
): MailBlock | null {
  if (parts?.length === 0 && !pickupDropped) return null;
  const before = pickupDropped ? t.pickupDropped : null;
  const lines = parts
    ? parts.map((p) => ({
        label: `${t.refundPart[p.kind][p.done ? "done" : "pending"]}:`,
        amount: mailForint(p.amount),
      }))
    : [];
  const after = !parts
    ? t.refundUnknown
    : parts.some((p) => p.kind === "card" && p.done)
      ? t.refundBankNote
      : null;
  return {
    html:
      (before ? `<p>${escapeHtml(before)}</p>` : "") +
      lines
        .map(
          (l) =>
            `<p>${escapeHtml(l.label)} <strong>${escapeHtml(l.amount)}</strong></p>`,
        )
        .join("") +
      (after ? `<p>${escapeHtml(after)}</p>` : ""),
    text: [
      ...(before ? [before] : []),
      ...lines.map((l) => `${l.label} ${l.amount}`),
      ...(after ? [after] : []),
    ].join("\n"),
  };
}

/** The orange box: "ÁTVÉTELKOR FIZETENDŐ / 14 000 Ft". */
function amountBox(label: string, amount: number): MailBlock {
  return {
    html:
      `<div style="margin-top:16px;border:1px solid #d97b2f;background:#fdf3ea;padding:14px 16px;">` +
      `<p ${ORANGE_LABEL}>${escapeHtml(label)}</p>` +
      `<p style="margin:6px 0 0;font-size:20px;font-weight:bold;">${escapeHtml(mailForint(amount))}</p></div>`,
    text: `${label}: ${mailForint(amount)}`,
  };
}

/**
 * THE WORDS THE CODE BUILDS AROUND THE TEMPLATE'S TEXT, PER LANGUAGE (card
 * d5c6befd, second step). Hungarian is exactly what the code said before; the
 * English wording is the drafted one (acrobot 41435). One dictionary per
 * language, same shape: a missing English word is a compile error, not a
 * Hungarian word in an English mail.
 *
 * The amount box has one label per situation (pickup at the store, delivery,
 * a payment link) because English says "at pickup" and "on delivery"
 * differently, where Hungarian has used one word for the first two
 * (acrobot 41435). The Hungarian labels are unchanged.
 */
export interface WebshopMailText {
  readonly and: string;
  readonly total: string;
  readonly finalTotal: string;
  readonly toPay: string;
  readonly payment: string;
  readonly shipping: string;
  readonly discount: string;
  readonly giftCard: string;
  readonly points: string;
  readonly refunded: string;
  readonly paymentLabel: Record<WebshopPaymentRole, string>;
  /** The card sentence names the amount held on the card (card cdb171a9: Balázs 2026-12-17, the hold mail); the others are fixed texts. */
  readonly paymentSentence: Record<
    Exclude<WebshopPaymentRole, "ONLINE_CARD">,
    string
  > & {
    readonly ONLINE_CARD: (heldTotal: string) => string;
  };
  readonly splitPayment: Record<WebshopSplitPayment, string>;
  /** What goes back to the customer of a called-off order: the storefront's own words (`guestOrder.refunds`), so the page and the mail agree. */
  readonly refundPart: Record<
    WebshopRefundKind,
    { readonly done: string; readonly pending: string }
  >;
  readonly refundBankNote: string;
  readonly refundUnknown: string;
  readonly pickupDropped: string;
  /** The confirmation when the pickup order is still to be made, and its own later confirmation (card 9bd4da02). */
  readonly pickupPendingLine: string;
  readonly pickupPendingHold: (
    total: string,
    shipped: string,
    pickup: string,
  ) => string;
  /** The same, when the shop could not say the amounts. */
  readonly pickupPendingHoldUnknown: string;
  readonly pickupFollowupLine: string;
  readonly pickupFollowupPayment: string;
  readonly dueAtPickupBox: string;
  readonly dueOnDeliveryBox: string;
  readonly dueBox: string;
  readonly yourOrder: string;
  readonly inYourParcel: string;
  readonly yourOrderNumbered: (id: number | string) => string;
  readonly yourPickupOrderNumbered: (id: number | string) => string;
  readonly shippingNow: (id: number | string) => string;
  readonly arrivingLater: (id: number | string) => string;
  readonly orderSection: (id: number | string, pickup: boolean) => string;
  readonly mixedOrders: string;
  /** A mixed cart whose both orders are collected in the shop. */
  readonly mixedOrdersAtStore: string;
  /** What comes next when every order is collected in the shop (the "ready for pickup" status mail tells when). */
  readonly nextAtStore: string;
  readonly nextAtStoreTransfer: string;
  readonly mixedOneCardPayment: string;
  readonly nextShipped: string;
  /** Every shipped order is paid by advance bank transfer: it is packed only after the money has arrived (A15). */
  readonly nextShippedTransfer: string;
  /** Added to `nextShipped` when only SOME of the shipped orders are paid by advance bank transfer. */
  readonly nextShippedTransferNote: string;
  readonly nextPickup: string;
  /** Where and when: beside every sentence that sends the buyer to the shop (Luca, 2027-01-01, card 370f702d). */
  readonly pickupPlace: string;
  /** A gift-card order's "what happens next": it goes by e-mail. */
  readonly nextDigital: string;
  /** What the confirmed status mail says comes next: goods are made up, a gift card goes by e-mail. */
  readonly confirmedPacking: string;
  readonly confirmedDigital: string;
  /** The card sentence of a gift-card order: it is charged right after the order, there is nothing to make up or ship. */
  readonly digitalCharge: string;
  /** The order mail's "nothing else to do" sentence; "until then" refers to the packing, which a gift card has none of. */
  readonly waiting: string;
  readonly waitingDigital: string;
  /** What the payment mail says comes next: the parcel on its way, or (no parcel) that e-mail tells the state. */
  readonly afterPayment: string;
  readonly afterPaymentNoParcel: string;
  /** The tail of the confirmation's first paragraph ("... and we will soon pack your products"); not for gift cards. */
  readonly processing: string;
  /** The sentence that carries the guest order page's address (`order_view_url`). */
  readonly orderViewLine: (url: string) => string;
  /** Google sign-in's notice, when the old password was removed: where a new one is set. */
  readonly googlePasswordLine: (url: string) => string;
  /** The sentence that carries the ASZF and privacy-notice pages' addresses (`legal_urls`). */
  readonly legalLinksLine: (aszf: string, adatkezeles: string) => string;
  /** The billing sentence of a company purchase (`buyer_company`): the company, and its tax number when there is one. */
  readonly buyerCompanyLine: (name: string, taxNumber: string | null) => string;
  readonly glsPoint: string;
  readonly glsHome: string;
  readonly mplPoint: string;
  /** The point's kind as the webshop names it (Hungarian), in the mail's language. */
  readonly mplPointKind: (kind: string) => string;
  /** The carrier's line of a Foxpost parcel: the data does not say whether it is a locker or a counter. */
  readonly foxpostPoint: string;
  readonly mplHome: string;
  readonly glsLogoLocker: string;
  readonly glsLogoPoint: string;
  readonly trackingNumber: string;
  readonly trackParcel: string;
  readonly pickupInPaymentLink: (id: number | string) => string;
  readonly delayedPickupReleased: (id: number | string) => string;
  readonly registrationPointsLine: (points: number) => string;
  readonly customerContact: string;
  readonly customerBilling: string;
  readonly customerShipping: string;
  readonly taxNumber: string;
  readonly refundCardLast4: (last4: string) => string;
  readonly refundCardGeneric: string;
  readonly refundedSoFar: (total: string) => string;
}

const HU_TEXT: WebshopMailText = {
  and: "és",
  total: "Összesen",
  finalTotal: "Végösszeg",
  toPay: "Fizetendő",
  payment: "Fizetés",
  shipping: "Szállítás",
  discount: "Kedvezmény",
  giftCard: "Ajándékkártya",
  points: "Hűségpont",
  refunded: "Visszatérítve",
  paymentLabel: {
    ONLINE_CARD: "Bankkártya",
    COD: "Utánvét",
    PAY_AT_STORE: "Fizetés a boltban",
    BANK_TRANSFER: "Előre utalás",
  },
  paymentSentence: {
    ONLINE_CARD: (heldTotal) =>
      `A kártyádon most zároltuk a rendelés végösszegét: ${heldTotal}. Ez még nem terhelés. A tényleges összeget a rendelés összekészítése után vonjuk le; ha valami nincs készleten, csak a ténylegesen szállított termékek árát terheljük, a különbözet pedig felszabadul a kártyádon.`,
    COD: "Az összeget a csomag átvételekor fizeted.",
    PAY_AT_STORE: "Az összeget a boltban, átvételkor fizeted.",
    // bb3a6bd5: the commerce wording (#506), letter for letter
    BANK_TRANSFER:
      "Az összeget előre, banki átutalással fizeted: a díjbekérőt e-mailben küldjük, 8 napos fizetési határidővel. A rendelést a befizetés beérkezése után teljesítjük.",
  },
  splitPayment: {
    card: "A kártyádról az első részért csak annak az összegét vonjuk le, amikor a csomag elindul; a rendeléskor zárolt összeg többi része felszabadul. Hogy ez mikor látszik a számládon, az a bankodon múlik. A második részhez, amikor készen áll a szállításra, e-mailben fizetési linket küldünk.",
    cod: "Mindkét csomagot átvételkor fizeted, mindegyiknek a saját összegét. A második részért külön utánvét kezelési díjat nem számolunk fel.",
    store: "Mindkét részt a boltban fizeted, átvételkor.",
    transfer:
      "Mindkét részt előre, banki átutalással fizeted, mindegyiket a saját összegével. A második részhez külön díjbekérőt küldünk.",
  },
  refundPart: {
    gift_card: {
      done: "Visszaírtuk az ajándékkártyádra",
      pending: "Visszaírjuk az ajándékkártyádra",
    },
    card: {
      done: "Visszatérítettük a bankkártyádra",
      pending: "Visszatérítjük a bankkártyádra",
    },
    card_hold: {
      done: "Feloldottuk a zárolást a bankkártyádon",
      pending: "Feloldódik a zárolás a bankkártyádon",
    },
    transfer: {
      done: "Visszautaltuk a bankszámládra",
      pending: "Visszautaljuk a bankszámládra",
    },
    other: { done: "Visszatérítettük", pending: "Visszatérítjük" },
  },
  refundBankNote:
    "Hogy a bankod mikor írja jóvá a számládon, az a banktól függ.",
  refundUnknown: "Ha a rendelésre már fizettél, a pénzedet visszakapod.",
  // ours, a proposal (Balázs approves): the same words as the shop's own builder
  pickupDropped:
    "A bolti átvételes rész rendelése nem jött létre, ezért az is elmarad.",
  pickupPendingLine:
    "A bolti átvételes (élő állatos) rész rendelése még készül, arról külön visszaigazolást küldünk.",
  pickupPendingHold: (total, shipped, pickup) =>
    `A kártyádon most zároltuk a teljes összeget: ${total}, ebből a kiszállítandó rész ${shipped}, a bolti átvételes rész ${pickup}. Ez még nem terhelés. A tényleges összeget a rendelés összekészítése után vonjuk le; ha valami nincs készleten, csak a ténylegesen szállított termékek árát terheljük, a különbözet pedig felszabadul a kártyádon.`,
  pickupPendingHoldUnknown:
    "A kártyádon most zároltuk a teljes összeget. Ez még nem terhelés. A tényleges összeget a rendelés összekészítése után vonjuk le; ha valami nincs készleten, csak a ténylegesen szállított termékek árát terheljük, a különbözet pedig felszabadul a kártyádon.",
  pickupFollowupLine:
    "Elkészült a bolti átvételes (élő állatos) rész rendelése is.",
  pickupFollowupPayment:
    "Ezt a korábban zárolt összegből fizeted ki, új zárolás nincs.",
  dueAtPickupBox: "ÁTVÉTELKOR FIZETENDŐ",
  dueOnDeliveryBox: "ÁTVÉTELKOR FIZETENDŐ",
  dueBox: "FIZETENDŐ",
  yourOrder: "A rendelésed",
  inYourParcel: "A csomagban",
  yourOrderNumbered: (id) => `A rendelésed (#${id})`,
  yourPickupOrderNumbered: (id) => `Bolti átvételes rendelésed (#${id})`,
  shippingNow: (id) => `Most indul (#${id})`,
  arrivingLater: (id) => `Később érkezik (#${id})`,
  orderSection: (id, pickup) =>
    `Rendelés #${id}${pickup ? " (átvétel a boltban)" : ""}`,
  mixedOrders:
    "Az élő állat miatt két rendelés lett belőle: a kiszállítandó tételeké, és a boltban átvehetőké.",
  mixedOrdersAtStore:
    "Az élő állat miatt két rendelés lett belőle, mindkettőt a boltban veszed át.",
  nextAtStore: "A rendelésedet a boltban veszed át. Szólunk, amikor elkészült.",
  nextAtStoreTransfer:
    "A rendelésedet a befizetés beérkezése után állítjuk össze, és a boltban veszed át. Szólunk, amikor elkészült.",
  mixedOneCardPayment:
    "A kártyás fizetés a kettőre együtt, egy lépésben történt.",
  nextShipped:
    "Összekészítjük a rendelésedet. A csomagszámot a csomag feladása után küldjük.",
  nextShippedTransfer:
    "A rendelésedet a befizetés beérkezése után állítjuk össze. A csomagszámot a csomag feladása után küldjük.",
  nextShippedTransferNote:
    "Az előre utalással fizetett rendelést a befizetés beérkezése után állítjuk össze.",
  nextPickup: "Az élő állatos rendelést a boltban veszed át.",
  pickupPlace: `Az átvétel helye: ${ACROPORA_COMPANY.address}. Nyitvatartás: ${ACROPORA_COMPANY.openingHours.hu}.`,
  nextDigital:
    "Az ajándékkártyát e-mailben küldjük el: azonnal, vagy a választott időpontban.",
  processing: " és hamarosan elkezdjük a termékek összekészítését",
  waiting:
    "Addig pedig nincs más dolgod, mint hátradőlni és gyönyörködni az akváriumodban.",
  waitingDigital:
    "Nincs más dolgod, mint hátradőlni és gyönyörködni az akváriumodban.",
  afterPayment:
    "A kedvenc termékeid hamarosan úton lesznek feléd! Mostantól nincs más dolgod, mint gyönyörködni az akváriumodban, és figyeld az értesítő e-mailt a csomagod érkezéséről.",
  afterPaymentNoParcel: "A rendelésed állapotáról e-mailben értesítünk.",
  confirmedPacking: "Most összekészítjük.",
  confirmedDigital: "Az ajándékkártyát e-mailben küldjük el.",
  digitalCharge:
    "Az ajándékkártya árát a rendelés után azonnal levonjuk a kártyádról.",
  orderViewLine: (url) =>
    `A rendelésed állapotát bármikor megnézheted a rendelésszámmal és az e-mail-címeddel: ${url}`,
  googlePasswordLine: (url) =>
    `A fiókodhoz korábban beállított, meg nem erősített jelszót töröltük, mert nem tudtuk igazolni, hogy te adtad meg. Ha jelszóval is be szeretnél lépni, itt állíthatsz be újat: ${url}`,
  legalLinksLine: (aszf, adatkezeles) =>
    `Az általános szerződési feltételeket (${aszf}) és az adatkezelési tájékoztatót (${adatkezeles}) a webshopunkban olvashatod.`,
  buyerCompanyLine: (name, taxNumber) =>
    taxNumber
      ? `Számlázási adatok: ${name}, adószám: ${taxNumber}.`
      : // a name that ends in a full stop ("Teszt Kft.") needs no second one
        `Számlázási adatok: ${name}${name.endsWith(".") ? "" : "."}`,
  glsPoint: "GLS csomagpont",
  glsHome: "GLS házhozszállítás",
  mplPoint: "MPL átvételi pont",
  mplPointKind: (kind) => kind,
  foxpostPoint: "Foxpost átvételi pont",
  mplHome: "MPL házhozszállítás",
  glsLogoLocker: "GLS automata",
  glsLogoPoint: "GLS csomagpont",
  trackingNumber: "Csomagszám",
  trackParcel: "Csomag követése",
  pickupInPaymentLink: (id) =>
    `A fizetés a bolti átvételes #${id} rendelésedet is tartalmazza, egy összegben.`,
  delayedPickupReleased: (id) =>
    `A bolti átvételes #${id} rendelésed ugyanazzal a kártyás fizetéssel készült, ezért a zárolását is feloldottuk. A fizetési linken a két rendelést egyszerre fizeted ki.`,
  registrationPointsLine: (points) =>
    `A regisztrációdért most ${points} hűségpontot ajándékozunk neked.`,
  customerContact: "Kapcsolattartó",
  customerBilling: "Számlázási cím",
  customerShipping: "Szállítási cím",
  taxNumber: "adószám",
  refundCardLast4: (last4) => `a ${last4} végű kártyádra`,
  refundCardGeneric: "a kártyádra, amellyel fizettél",
  refundedSoFar: (total) =>
    `Ebből a rendelésből eddig visszatérített összeg: ${total}.`,
};

const EN_TEXT: WebshopMailText = {
  and: "and",
  total: "Grand total",
  finalTotal: "Total",
  toPay: "To pay",
  payment: "Payment",
  shipping: "Shipping",
  discount: "Discount",
  giftCard: "Gift card",
  points: "Loyalty points",
  refunded: "Refunded",
  paymentLabel: {
    ONLINE_CARD: "Card payment",
    COD: "Cash on delivery",
    PAY_AT_STORE: "Pay at the store",
    BANK_TRANSFER: "Bank transfer in advance",
  },
  paymentSentence: {
    ONLINE_CARD: (heldTotal) =>
      `We have placed a hold on your card for the order total: ${heldTotal}. This is not a charge yet. We charge the actual amount after your order has been prepared; if something is out of stock, we charge only the products we actually ship, and the difference is released on your card.`,
    COD: "You pay the amount when you receive the parcel.",
    PAY_AT_STORE:
      "You pay the amount at the store, when you pick up your order.",
    BANK_TRANSFER:
      "You pay the amount in advance by bank transfer: we will email you the proforma invoice, with a payment deadline of 8 days. We fulfil the order once the payment has arrived.",
  },
  splitPayment: {
    card: "From your card we charge only the amount of the first part, when its parcel starts; the rest of the amount held when you placed the order is released. When this shows on your statement depends on your bank. For the second part, when it is ready to ship, we will email you a payment link.",
    cod: "You pay each part when you receive its parcel, its own amount. We do not charge a separate cash-on-delivery fee.",
    store: "You pay both parts at the store, when you pick them up.",
    transfer:
      "You pay both parts in advance by bank transfer, each for its own amount. For the second part we will send a separate proforma invoice.",
  },
  refundPart: {
    gift_card: {
      done: "Put back on your gift card",
      pending: "To be put back on your gift card",
    },
    card: {
      done: "Refunded to your bank card",
      pending: "To be refunded to your bank card",
    },
    card_hold: {
      done: "Card hold released",
      pending: "Card hold to be released",
    },
    transfer: {
      done: "Transferred back to your bank account",
      pending: "To be transferred back to your bank account",
    },
    other: { done: "Refunded", pending: "To be refunded" },
  },
  refundBankNote:
    "When your bank credits it to your account depends on your bank.",
  refundUnknown:
    "If you have already paid for the order, you will get your money back.",
  pickupDropped:
    "The order for the pickup-only part was not created, so it is dropped too.",
  pickupPendingLine:
    "Your in-store pickup (live animal) order is still being created; we will send you a separate confirmation for it.",
  pickupPendingHold: (total, shipped, pickup) =>
    `We have placed a hold on your card for the full amount: ${total} (${shipped} for the part we ship, ${pickup} for the in-store pickup part). This is not a charge yet. We charge the actual amount after your order has been prepared; if something is out of stock, we charge only the products we actually ship, and the difference is released on your card.`,
  pickupPendingHoldUnknown:
    "We have placed a hold on your card for the full amount. This is not a charge yet. We charge the actual amount after your order has been prepared; if something is out of stock, we charge only the products we actually ship, and the difference is released on your card.",
  pickupFollowupLine:
    "Your in-store pickup (live animal) order has been created too.",
  pickupFollowupPayment:
    "It is paid from the amount already held on your card; there is no new hold.",
  dueAtPickupBox: "TO PAY AT PICKUP",
  dueOnDeliveryBox: "TO PAY ON DELIVERY",
  dueBox: "TO PAY",
  yourOrder: "Your order",
  inYourParcel: "In your parcel",
  yourOrderNumbered: (id) => `Your order (#${id})`,
  yourPickupOrderNumbered: (id) => `Your pickup order (#${id})`,
  shippingNow: (id) => `Shipping now (#${id})`,
  arrivingLater: (id) => `Arriving later (#${id})`,
  orderSection: (id, pickup) =>
    `Order #${id}${pickup ? " (pickup at the store)" : ""}`,
  mixedOrders:
    "Because of the live animals, this became two orders: the items to be shipped, and the ones you pick up at the store.",
  mixedOrdersAtStore:
    "Because of the live animals, this became two orders; you pick up both at our shop.",
  nextAtStore:
    "You will collect your order in our shop. We will let you know when it is ready.",
  nextAtStoreTransfer:
    "We will prepare your order once the payment has arrived, and you will collect it in our shop. We will let you know when it is ready.",
  mixedOneCardPayment: "The card payment covered both in one step.",
  nextShipped:
    "We are getting your order ready. You will get a tracking number only once the parcel has been shipped.",
  nextShippedTransfer:
    "We will get your order ready once the payment has arrived. You will get a tracking number only once the parcel has been shipped.",
  nextShippedTransferNote:
    "The order paid by bank transfer is made ready once the payment has arrived.",
  nextPickup: "You pick up the live-animal order at the store.",
  pickupPlace: `Collection point: ${ACROPORA_COMPANY.address}. Opening hours: ${ACROPORA_COMPANY.openingHours.en}.`,
  nextDigital:
    "We send the gift card by e-mail: right away, or at the time you chose.",
  processing: ", and we will soon start preparing your products",
  waiting:
    "Until then, all you have to do is sit back and enjoy your aquarium.",
  waitingDigital: "All you have to do is sit back and enjoy your aquarium.",
  afterPayment:
    "Your favourite products will be on their way to you soon. From now on all you have to do is enjoy your aquarium and watch for the e-mail about your parcel.",
  afterPaymentNoParcel: "We will keep you posted about your order by e-mail.",
  confirmedPacking: "We are getting it ready now.",
  confirmedDigital: "We send the gift card by e-mail.",
  digitalCharge:
    "We charge the price of the gift card to your card right after the order.",
  orderViewLine: (url) =>
    `You can check your order at any time with your order number and e-mail address: ${url}`,
  googlePasswordLine: (url) =>
    `We removed the unconfirmed password that had been set for your account, because we could not verify that you set it. If you also want to sign in with a password, you can set a new one here: ${url}`,
  legalLinksLine: (aszf, adatkezeles) =>
    `You can read our terms and conditions (${aszf}) and our privacy notice (${adatkezeles}) in our webshop.`,
  buyerCompanyLine: (name, taxNumber) =>
    taxNumber
      ? `Billing details: ${name}, tax number: ${taxNumber}.`
      : `Billing details: ${name}${name.endsWith(".") ? "" : "."}`,
  glsPoint: "GLS parcel point",
  glsHome: "GLS home delivery",
  mplPoint: "MPL parcel point",
  // the webshop sends the kind in Hungarian in every language (commerce `MPL_POINT_KINDS`); the words are the English checkout's
  mplPointKind: (kind) =>
    kind === "MPL csomagautomata"
      ? "MPL parcel locker"
      : kind === "MPL Postapont"
        ? "MPL Postapont pickup point"
        : kind === "Posta"
          ? "Post office"
          : "MPL parcel point",
  foxpostPoint: "Foxpost pickup point",
  mplHome: "MPL home delivery",
  glsLogoLocker: "GLS Parcel Locker",
  glsLogoPoint: "GLS Parcel Point",
  trackingNumber: "Tracking number",
  trackParcel: "Track your parcel",
  pickupInPaymentLink: (id) =>
    `The payment also covers your pickup order #${id}, in one amount.`,
  delayedPickupReleased: (id) =>
    `Your pickup order #${id} was placed with the same card payment, so we have released its hold too. The payment link pays for both orders.`,
  registrationPointsLine: (points) =>
    `In return for registering, we are giving you ${points} loyalty points.`,
  customerContact: "Contact",
  customerBilling: "Billing address",
  customerShipping: "Shipping address",
  taxNumber: "tax number",
  refundCardLast4: (last4) => `to your card ending in ${last4}`,
  refundCardGeneric: "to the card you paid with",
  refundedSoFar: (total) =>
    `So far we have refunded ${total} in total for this order.`,
};

const MAIL_TEXT: Record<WebshopMailLocale, WebshopMailText> = {
  hu: HU_TEXT,
  en: EN_TEXT,
};

/** The words of a language; a missing language is Hungarian. */
export const webshopMailText = (
  locale: WebshopMailLocale | undefined,
): WebshopMailText => MAIL_TEXT[locale ?? "hu"];

/** The line naming the way of paying. A gift card that paid everything leaves no payment method: it is the way. */
const paidBy = (order: WebshopMailOrder, t: WebshopMailText): string[] => {
  if (order.payment) return [`${t.payment}: ${t.paymentLabel[order.payment]}`];
  // whole forints, as the total is printed: the shop's summed total can be a hair off zero (-6.1e-21, test shop #332)
  return order.gift_card && Math.round(order.total) === 0
    ? [`${t.payment}: ${t.giftCard}`]
    : [];
};

/**
 * The money lines of an order, adding up to its total. Found on the test shop (2026-12-25): a card-paid order's mail said
 * "Fizetendő: 48 500 Ft" under an 87 000 Ft item with nothing between, and a coupon was nowhere. With a discount the lines
 * stand at their price BEFORE it, so that it is not taken off twice.
 */
const priced = (order: WebshopMailOrder, t: WebshopMailText) => {
  const before = !!order.discount;
  const off = (label: string, amount: number | undefined) =>
    amount ? [`${label}: -${mailForint(amount)}`] : [];
  return [
    ...order.items.map(
      (i) =>
        `${i.title} × ${i.quantity}: ${mailForint(before ? (i.original_total ?? i.total) : i.total)}`,
    ),
    ...order.shipping.map(
      (m) =>
        `${t.shipping}: ${m.name}, ${mailForint(before ? (m.original_amount ?? m.amount) : m.amount)}`,
    ),
    ...off(t.discount, order.discount),
    ...off(t.giftCard, order.gift_card),
    ...off(t.points, order.points_credit),
    ...off(t.refunded, order.refunded),
  ];
};

const paymentSentence = (
  role: WebshopPaymentRole | null,
  t: WebshopMailText,
  /** the amount held on the card: the card orders' total, which one hold covers */
  heldTotal: number,
): string | null =>
  role === null
    ? null
    : role === "ONLINE_CARD"
      ? t.paymentSentence.ONLINE_CARD(mailForint(heldTotal))
      : t.paymentSentence[role];

const ordersLabel = (
  id: number | string,
  other: number | string | null,
  t: WebshopMailText,
) => (other === null ? `#${id}` : `#${id} ${t.and} #${other}`);

export interface WebshopMailContent {
  readonly values: MailTemplateValues;
  readonly blocks: MailBlocks;
}

/**
 * The values and blocks of one mail, from its facts. Every template's set is
 * fixed: a name listed for a template here is one its event offers
 * (`MAIL_TEMPLATE_EVENTS`), which a test holds together.
 */
export function webshopMailContent(
  facts: WebshopMailFacts,
  /** The acclimatisation guides; the shipped table unless a test brings its own. */
  acclimationTexts: WebshopAcclimationTexts = WEBSHOP_ACCLIMATION_TEXTS,
): WebshopMailContent {
  const t = webshopMailText(facts.locale);
  const own = templateContent(facts, t, facts.locale, acclimationTexts);
  return {
    values: {
      ...own.values,
      ugyfel_neve: facts.customer_name ?? "",
      rendeles_datum: facts.order_created_at
        ? mailDay(facts.order_created_at, facts.locale)
        : "",
      // empty (and no paragraph in the default mail) without a usable address
      rendeles_megtekintes_mondat: (() => {
        const url = safeOrderViewUrl(facts.order_view_url);
        return url ? t.orderViewLine(url) : "";
      })(),
      // only the confirmation has the variable (the other templates do not declare it); empty (and no paragraph in the
      // default mail) without a usable address pair
      ...(facts.template === "order-placed"
        ? {
            jogi_linkek_mondat: (() => {
              const urls = safeLegalUrls(facts.legal_urls);
              return urls ? t.legalLinksLine(urls.aszf, urls.adatkezeles) : "";
            })(),
          }
        : {}),
      // the greeting of Balázs's texts (card cdb171a9): the customer's name, or a plain one without it; only the templates that greet declare it
      ...(facts.template === "order-placed" ||
      facts.template === "customer-registered" ||
      facts.template === "customer-updated"
        ? {
            koszontes:
              facts.locale === "en"
                ? facts.customer_name
                  ? `Dear ${facts.customer_name},`
                  : "Dear customer,"
                : facts.customer_name
                  ? `Kedves ${facts.customer_name}!`
                  : "Kedves vásárlónk!",
          }
        : {}),
      // Balázs's text 4 addresses formally ("Tisztelt [name]!"); without a name the line still reads whole
      ...(facts.template === "customer-deleted"
        ? {
            tisztelt_koszontes:
              facts.locale === "en"
                ? facts.customer_name
                  ? `Dear ${facts.customer_name},`
                  : "Dear customer,"
                : facts.customer_name
                  ? `Tisztelt ${facts.customer_name}!`
                  : "Tisztelt Vásárlónk!",
          }
        : {}),
    },
    blocks: own.blocks,
  };
}

/** The customer's data under the greeting (Balázs's [cust_contact][cust_billing-shipping]): the contact, then the billing and the shipping address when there are any. */
function customerDataBlock(
  customer: WebshopCustomerData,
  t: WebshopMailText,
): MailBlock {
  const address = (a: WebshopCustomerAddress): string[] => [
    ...(a.name ? [a.name] : []),
    ...(a.company
      ? [a.company + (a.tax_id ? ` (${t.taxNumber}: ${a.tax_id})` : "")]
      : []),
    a.line1,
    `${a.postal_code} ${a.city}`.trim(),
    ...(a.country ? [a.country] : []),
  ];
  const sections: { title: string; lines: string[] }[] = [
    {
      title: t.customerContact,
      lines: [
        ...(customer.name ? [customer.name] : []),
        customer.email,
        ...(customer.phone ? [customer.phone] : []),
      ],
    },
    ...(customer.billing
      ? [{ title: t.customerBilling, lines: address(customer.billing) }]
      : []),
    ...(customer.shipping
      ? [{ title: t.customerShipping, lines: address(customer.shipping) }]
      : []),
  ];
  return listBlock(sections, true);
}

/** Collected in the shop: the live-animal half of a mixed cart, or an order with the store pickup delivery. */
const collectedAtStore = (o: WebshopPlacedOrder): boolean =>
  !o.digital && (o.pickup || o.store_pickup === true);

function templateContent(
  facts: WebshopTemplateFacts,
  t: WebshopMailText,
  locale: WebshopMailLocale | undefined,
  acclimationTexts: WebshopAcclimationTexts,
): WebshopMailContent {
  switch (facts.template) {
    case "order-placed": {
      const orders = facts.orders;
      const first = orders[0];
      if (!first)
        throw new Error("An order confirmation needs at least one order");
      const mixed = orders.length > 1;
      const pending = facts.pickup_pending ?? null;
      const followup = facts.pickup_followup ?? null;
      // the pickup order still to come, or confirmed on its own later, takes the place of the mixed cart's sentence
      const mixedLine = followup
        ? t.pickupFollowupLine
        : pending
          ? t.pickupPendingLine
          : mixed
            ? [
                orders.every(collectedAtStore)
                  ? t.mixedOrdersAtStore
                  : t.mixedOrders,
                ...(orders.every((o) => o.payment === "ONLINE_CARD")
                  ? [t.mixedOneCardPayment]
                  : []),
              ].join(" ")
            : "";
      // ONE card hold covers every card order of the mail (a mixed cart has one card payment): its sentence stands under the FIRST card order only
      const heldTotal = orders
        .filter((o) => o.payment === "ONLINE_CARD")
        .reduce((sum, o) => sum + o.total, 0);
      const firstCard = orders.findIndex((o) => o.payment === "ONLINE_CARD");
      const sections = orders.map((o, index) => ({
        title: t.orderSection(o.display_id, collectedAtStore(o)),
        lines: [
          ...priced(o, t),
          `${t.toPay}: ${mailForint(o.total)}`,
          ...paidBy(o, t),
        ],
        after:
          o.payment === "ONLINE_CARD" && index !== firstCard
            ? null
            : o.payment === "ONLINE_CARD" && followup?.shared_card
              ? t.pickupFollowupPayment
              : o.payment === "ONLINE_CARD" && pending
                ? // the card holds more than this mail names: the pickup part is in it
                  pendingHoldSentence(pending, t)
                : o.payment === "ONLINE_CARD" && o.digital
                  ? t.digitalCharge
                  : paymentSentence(o.payment, t, heldTotal),
      }));
      const items = listBlock(sections, false);
      const total = orders.reduce((sum, o) => sum + o.total, 0);
      // an advance bank transfer is packed only after the money has arrived: "we are getting it ready" would promise it too early
      // a gift-card order is not packed or sent: it has its own line
      const digital = orders.some((o) => o.digital);
      const shipped = orders.filter((o) => !collectedAtStore(o) && !o.digital);
      const transferShipped = shipped.filter(
        (o) => o.payment === "BANK_TRANSFER",
      );
      const nextShipped = !shipped.length
        ? []
        : transferShipped.length === shipped.length
          ? [t.nextShippedTransfer]
          : [
              transferShipped.length
                ? `${t.nextShipped} ${t.nextShippedTransferNote}`
                : t.nextShipped,
            ];
      // with no parcel at all, one sentence says where it is collected
      const nextPickedUp = orders.every(collectedAtStore)
        ? [
            orders.some((o) => o.payment === "BANK_TRANSFER")
              ? t.nextAtStoreTransfer
              : t.nextAtStore,
          ]
        : orders.some((o) => o.pickup)
          ? [t.nextPickup]
          : orders.some(collectedAtStore)
            ? [t.nextAtStore]
            : [];
      const next = [
        ...(digital ? [t.nextDigital] : []),
        ...nextShipped,
        ...nextPickedUp.map((sentence) => `${sentence} ${t.pickupPlace}`),
      ].join("\n");
      return {
        values: {
          rendeles_szam: String(first.display_id),
          rendeles_szamok: orders
            .map((o) => `#${o.display_id}`)
            .join(` ${t.and} `),
          vegyes_kosar_mondat: mixedLine,
          osszesen: mailForint(total),
          kovetkezo_lepes: next,
          feldolgozas_mondat: orders.every((o) => o.digital)
            ? ""
            : t.processing,
          varakozas_mondat: orders.every((o) => o.digital)
            ? t.waitingDigital
            : t.waiting,
          // a company purchase names its company and tax number; empty (and no paragraph) for a private one
          ceg_mondat: (() => {
            // sanitised here too (like `legal_urls`): the content may be asked for facts that did not come through the parser
            const company = safeBuyerCompany(facts.buyer_company);
            return company
              ? t.buyerCompanyLine(company.name, company.tax_number)
              : "";
          })(),
          akklimatizacio: webshopAcclimationValue(
            orders.flatMap((o) => o.livestock_kinds ?? []),
            locale === "en" ? "en" : "hu",
            acclimationTexts,
          ),
        },
        blocks: {
          rendeles_tetelek: mixed
            ? {
                html: `${items.html}<p>${escapeHtml(`${t.total}: ${mailForint(total)}`)}</p>`,
                text: `${items.text}\n\n${t.total}: ${mailForint(total)}`,
              }
            : items,
        },
      };
    }

    case "order-status-confirmed":
    case "order-status-out_for_delivery":
    case "order-status-ready_for_pickup":
    case "order-status-closed":
    case "order-status-stocking":
    case "order-status-closed_unsuccessfully": {
      const o = facts.order;
      const method = o.shipping.map((m) => m.name).filter(Boolean)[0] ?? "";
      const dueOnDelivery =
        facts.template === "order-status-out_for_delivery" &&
        o.payment === "COD";
      const dueAtPickup =
        facts.template === "order-status-ready_for_pickup" &&
        o.payment === "PAY_AT_STORE";
      const due = dueOnDelivery || dueAtPickup ? o.total : null;
      return {
        values: {
          rendeles_szam: String(o.display_id),
          szallitasi_mod: method,
          osszesen: mailForint(o.total),
          ...(facts.template === "order-status-confirmed"
            ? {
                visszaigazolas_mondat: o.digital
                  ? t.confirmedDigital
                  : t.confirmedPacking,
              }
            : {}),
          ...(facts.template === "order-status-ready_for_pickup"
            ? { atvetel_helye_mondat: t.pickupPlace }
            : {}),
        },
        blocks: {
          fizetendo_doboz:
            due === null
              ? null
              : amountBox(
                  dueAtPickup ? t.dueAtPickupBox : t.dueOnDeliveryBox,
                  due,
                ),
          ...(facts.template === "order-status-closed_unsuccessfully"
            ? {
                visszajaro_osszegek: refundBlock(
                  facts.refunds,
                  t,
                  facts.pickup_dropped === true,
                ),
              }
            : {}),
          rendeles_tetelek: listBlock([
            {
              title: t.yourOrder,
              lines: [
                ...priced(o, t),
                `${t.finalTotal}: ${mailForint(o.total)}`,
                ...paidBy(o, t),
              ],
            },
          ]),
        },
      };
    }

    case "order-shipped": {
      const s = facts.shipped;
      const carrier =
        s.carrier === "foxpost"
          ? t.foxpostPoint
          : s.carrier === "mpl"
            ? s.mpl_point
              ? s.mpl_point_type
                ? t.mplPointKind(s.mpl_point_type)
                : t.mplPoint
              : t.mplHome
            : s.gls_point
              ? t.glsPoint
              : t.glsHome;
      const destination = [s.destination_title, s.destination_address]
        .filter((part) => part && part !== carrier)
        .join(" · ");
      const tracking = webAddress(s.tracking_url);
      /*
        THE CARRIER'S LOGO, as the webshop's own mail draws it (commerce G3,
        #490): FOXPOST's at 140, GLS's per parcel kind, 140 at a point and 64
        at home. Only an https address becomes an image (the system writes it
        after the sanitizer has run).
      */
      // MPL has no logo yet (none was designed, commerce #980): no image
      const logoUrl = webAddress(
        s.carrier === "foxpost"
          ? s.foxpost_logo_url
          : s.carrier === "gls"
            ? (s.gls_logo_url ?? null)
            : null,
        true,
      );
      const logoAlt =
        s.carrier === "foxpost"
          ? "Foxpost"
          : !s.gls_point
            ? "GLS"
            : s.gls_point_type === "parcel-locker"
              ? t.glsLogoLocker
              : t.glsLogoPoint;
      const logoWidth = s.carrier === "gls" && !s.gls_point ? 64 : 140;
      const box: MailBlock = {
        html:
          `<div style="border:1px solid #e5e7eb;background:#f4f3ef;padding:16px;">` +
          (logoUrl
            ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(logoAlt)}" width="${logoWidth}" style="display:block;margin-bottom:8px;" />`
            : "") +
          `<p style="margin:0;font-weight:bold;">${escapeHtml(carrier)}</p>` +
          (destination
            ? `<p style="margin:8px 0 0;color:#6b7280;font-size:13px;">${escapeHtml(destination)}</p>`
            : "") +
          `<p style="margin:12px 0 0;color:#6b7280;font-size:11px;">${escapeHtml(t.trackingNumber)}</p>` +
          `<p style="margin:2px 0 0;font-size:18px;font-weight:bold;">${escapeHtml(s.tracking_number)}</p>` +
          (tracking
            ? `<p style="margin:16px 0 0;"><a href="${escapeHtml(tracking)}" style="display:block;background:#0f1720;color:#ffffff;text-align:center;padding:12px 16px;text-decoration:none;font-weight:bold;">${escapeHtml(t.trackParcel)}</a></p>`
            : "") +
          `</div>`,
        text: [
          carrier,
          destination,
          `${t.trackingNumber}: ${s.tracking_number}`,
          ...(tracking ? [`${t.trackParcel}: ${tracking}`] : []),
        ]
          .filter(Boolean)
          .join("\n"),
      };
      return {
        values: {
          rendeles_szam: String(s.display_id),
          szallito: carrier,
          tracking_szam: s.tracking_number,
          tracking_link: tracking ?? "",
        },
        blocks: {
          szallitas_doboz: box,
          fizetendo_doboz:
            s.cod_amount === null
              ? null
              : amountBox(t.dueOnDeliveryBox, s.cod_amount),
          csomag_tartalma: listBlock([
            {
              title: t.inYourParcel,
              lines: s.items.map((i) => `${i.title} × ${i.quantity}`),
            },
          ]),
          // Hungarian only (spec points 1 and 7): an English mail never gets the section
          hasznalati_utmutato:
            locale === "en" ? null : usageGuideBlock(s.usage_guides ?? []),
        },
      };
    }

    case "order-payment-delayed": {
      const o = facts.order;
      return {
        values: {
          rendeles_szam: String(o.display_id),
          rendeles_szamok: ordersLabel(
            o.display_id,
            facts.pickup_display_id,
            t,
          ),
          zarolt_osszeg: mailForint(facts.amount),
          bolti_rendeles_mondat:
            facts.pickup_display_id === null
              ? ""
              : t.delayedPickupReleased(facts.pickup_display_id),
        },
        blocks: {
          rendeles_tetelek: listBlock([
            {
              title: t.yourOrderNumbered(o.display_id),
              lines: [
                ...priced(o, t),
                `${t.finalTotal}: ${mailForint(o.total)}`,
              ],
            },
          ]),
        },
      };
    }

    case "order-payment-link":
    case "order-payment-reminder": {
      const o = facts.order;
      const p = facts.pickup;
      return {
        values: {
          rendeles_szam: String(o.display_id),
          rendeles_szamok: ordersLabel(
            o.display_id,
            p ? p.display_id : null,
            t,
          ),
          fizetesi_link: webAddress(facts.url) ?? "",
          fizetendo: mailForint(facts.amount),
          link_lejarat: mailDay(facts.expires_at, locale),
          bolti_rendeles_mondat: p ? t.pickupInPaymentLink(p.display_id) : "",
        },
        blocks: {
          fizetendo_doboz: amountBox(t.dueBox, facts.amount),
          rendeles_tetelek: listBlock([
            {
              title: t.yourOrderNumbered(o.display_id),
              lines: [
                ...priced(o, t),
                `${t.finalTotal}: ${mailForint(o.total)}`,
              ],
            },
            ...(p
              ? [
                  {
                    title: t.yourPickupOrderNumbered(p.display_id),
                    lines: [
                      ...priced(p, t),
                      `${t.finalTotal}: ${mailForint(p.total)}`,
                    ],
                  },
                ]
              : []),
          ]),
        },
      };
    }

    case "order-split": {
      const a = facts.order;
      const b = facts.split_order;
      return {
        values: {
          rendeles_szam: String(a.display_id),
          rendeles_szamok: ordersLabel(a.display_id, b.display_id, t),
          masodik_resz_szam: `#${b.display_id}`,
          reszek_fizetese_mondat: t.splitPayment[facts.payment],
        },
        blocks: {
          rendeles_tetelek: listBlock([
            {
              title: t.shippingNow(a.display_id),
              lines: [
                ...priced(a, t),
                `${t.finalTotal}: ${mailForint(a.total)}`,
              ],
            },
            {
              title: t.arrivingLater(b.display_id),
              lines: [
                ...priced(b, t),
                `${t.finalTotal}: ${mailForint(b.total)}`,
              ],
            },
          ]),
        },
      };
    }

    case "problem-report-received":
      return {
        values: {
          rendeles_szam: String(facts.display_id),
          ugy_azonosito: facts.report_id,
        },
        blocks: {},
      };

    case "withdrawal-received":
      return {
        values: {
          rendeles_szam: String(facts.display_id),
          nyilatkozat_azonosito: facts.withdrawal_id,
          nyilatkozat_neve: facts.declared_name,
          nyilatkozat_idopont: mailDay(facts.received_at, locale),
        },
        // the lines the declaration names, a plain list (no heading: the words around it are the owner's); no titles, no block
        blocks: {
          nyilatkozat_tetelek: facts.item_titles?.length
            ? {
                html: `<ul ${UL}>${facts.item_titles.map((title) => `<li>${escapeHtml(title)}</li>`).join("")}</ul>`,
                text: facts.item_titles.map((title) => `- ${title}`).join("\n"),
              }
            : null,
        },
      };

    case "newsletter-confirm":
      return {
        values: {
          hirlevel_megerosito_link: facts.confirm_url,
          hirlevel_leiratkozo_link: facts.unsubscribe_url,
          megerosites_lejarat: mailDay(facts.expires_at, locale),
        },
        blocks: {},
      };

    case "password-reset":
      return {
        values: {
          jelszo_visszaallito_link: facts.reset_url,
          jelszo_link_ervenyesseg: mailMinutes(facts.valid_minutes, locale),
        },
        blocks: {},
      };

    case "payment-succeeded":
      return {
        values: {
          rendeles_szam: String(facts.display_id),
          fizetett_osszeg: mailForint(facts.amount),
          // a gift card and a store pickup have no parcel on its way
          fizetes_utan_mondat:
            facts.digital || facts.store_pickup
              ? t.afterPaymentNoParcel
              : t.afterPayment,
        },
        blocks: {},
      };

    case "payment-failed":
      return {
        values: {
          fizetes_ujra_link: facts.retry_url,
          fizetendo_osszeg:
            facts.amount === null ? "" : mailForint(facts.amount),
        },
        blocks: {},
      };

    case "unas-closing":
      return {
        values: {
          uj_bolt_link: facts.new_shop_url,
          elfelejtett_jelszo_link: facts.forgot_password_url,
          regi_bolt_megszunik: mailDay(facts.closes_at, locale),
        },
        blocks: {},
      };

    case "unas-password-setup":
      return {
        values: {
          uj_bolt_link: facts.new_shop_url,
          elfelejtett_jelszo_link: facts.forgot_password_url,
        },
        blocks: {},
      };

    case "google-link-confirm":
      return {
        values: {
          google_megerosito_link: facts.confirm_url,
          google_link_ervenyesseg: mailMinutes(facts.valid_minutes, locale),
        },
        blocks: {},
      };

    case "customer-registered":
      return {
        values: {
          // empty (and no paragraph in the default mail) when the shop credited no bonus: the mail never promises points the account does not have
          regisztracios_pont_mondat:
            facts.loyalty_points && facts.loyalty_points > 0
              ? t.registrationPointsLine(facts.loyalty_points)
              : "",
        },
        blocks: { ugyfel_adatok: customerDataBlock(facts.customer, t) },
      };

    case "customer-updated":
      return {
        values: {},
        blocks: { ugyfel_adatok: customerDataBlock(facts.customer, t) },
      };

    case "password-changed":
      return {
        values: { elfelejtett_jelszo_link: facts.forgot_password_url },
        blocks: {},
      };

    case "newsletter-unsubscribed":
    case "customer-deleted":
      return { values: {}, blocks: {} };

    case "address-confirm":
      return {
        values: {
          cim_megerosito_link: facts.confirm_url,
          cim_link_ervenyesseg: mailDays(facts.valid_days, locale),
        },
        blocks: {},
      };

    case "google-linked":
      return {
        values: {
          // empty (and no paragraph in the default mail) when no password was removed
          google_jelszo_mondat: facts.password_removed
            ? t.googlePasswordLine(facts.password_url)
            : "",
        },
        blocks: {},
      };

    case "stock-alert-confirm":
      return {
        values: {
          ertesites_megerosito_link: facts.confirm_url,
          ertesites_leiratkozo_link: facts.unsubscribe_url,
          megerosites_lejarat: mailDay(facts.expires_at, locale),
          ertesites_targya: facts.subject_label,
        },
        blocks: {},
      };

    case "stock-alert-arrival":
      return {
        values: {
          ertesites_targya: facts.subject_label,
          ertesites_termek_neve: facts.product_title,
          ertesites_termek_link: facts.product_url,
          ertesites_leiratkozo_link: facts.unsubscribe_url,
        },
        blocks: {},
      };

    case "payment-refunded": {
      const r = facts.refund;
      return {
        values: {
          rendeles_szam: String(r.display_id),
          visszaterites_osszege: mailForint(r.amount),
          kartya_megnevezes: r.last4
            ? t.refundCardLast4(r.last4)
            : t.refundCardGeneric,
          eddigi_visszaterites_mondat:
            r.refunded_total > r.amount
              ? t.refundedSoFar(mailForint(r.refunded_total))
              : "",
        },
        blocks: {},
      };
    }
  }
}

const SAMPLE_ORDER: WebshopMailOrder = {
  display_id: 38,
  items: [
    { title: "Hanna HI780-25 pH reagens", quantity: 1, total: 10500 },
    { title: "Aquaforest Reef Salt 22 kg", quantity: 1, total: 28900 },
  ],
  shipping: [{ name: "FOXPOST csomagautomata", amount: 0 }],
  total: 39400,
  payment: "COD",
};

const SAMPLE_CUSTOMER: WebshopCustomerData = {
  name: "Kiss Márta",
  email: "marta@example.hu",
  phone: "+36 20 123 4567",
  billing: {
    name: "Kiss Márta",
    company: null,
    tax_id: null,
    line1: "Minta utca 12.",
    postal_code: "1111",
    city: "Budapest",
    country: "Magyarország",
  },
  shipping: null,
};

const SAMPLE_COMMON = {
  customer_name: "Kiss Márta",
  order_created_at: "2026-10-05T09:21:00.000Z",
  locale: "hu" as const,
  order_view_url: "https://shop.example/hu/rendeles-megtekintese",
};

/**
 * The preview's facts, one per template: sample data, never a real order.
 * They go through the same derivation and renderer as a real mail, so the
 * preview shows what the customer would get.
 */
export const WEBSHOP_MAIL_SAMPLE_FACTS: Readonly<
  Record<WebshopMailTemplate, WebshopMailFacts>
> = {
  "order-placed": {
    ...SAMPLE_COMMON,
    template: "order-placed",
    orders: [{ ...SAMPLE_ORDER, pickup: false }],
    legal_version: "unas-shop-2026-09-29",
    legal_urls: {
      aszf: "https://shop.example/hu/jogi/aszf",
      adatkezeles: "https://shop.example/hu/jogi/adatkezeles",
    },
    buyer_company: { name: "Minta Kft.", tax_number: "12345678-2-13" },
  },
  "order-status-confirmed": {
    ...SAMPLE_COMMON,
    template: "order-status-confirmed",
    order: SAMPLE_ORDER,
  },
  "order-status-out_for_delivery": {
    ...SAMPLE_COMMON,
    template: "order-status-out_for_delivery",
    order: SAMPLE_ORDER,
  },
  "order-status-ready_for_pickup": {
    ...SAMPLE_COMMON,
    template: "order-status-ready_for_pickup",
    order: {
      ...SAMPLE_ORDER,
      shipping: [{ name: "Személyes átvétel a boltban", amount: 0 }],
      payment: "PAY_AT_STORE",
    },
  },
  "order-status-closed": {
    ...SAMPLE_COMMON,
    template: "order-status-closed",
    order: SAMPLE_ORDER,
  },
  "order-status-stocking": {
    ...SAMPLE_COMMON,
    template: "order-status-stocking",
    order: SAMPLE_ORDER,
  },
  "order-status-closed_unsuccessfully": {
    ...SAMPLE_COMMON,
    template: "order-status-closed_unsuccessfully",
    order: SAMPLE_ORDER,
    refunds: [{ kind: "card", amount: SAMPLE_ORDER.total, done: true }],
  },
  "order-shipped": {
    ...SAMPLE_COMMON,
    template: "order-shipped",
    shipped: {
      display_id: 38,
      carrier: "foxpost",
      destination_title: "FOXPOST – Auchan Aquincum automata",
      destination_address: "1033 Budapest, Szentendrei út 115.",
      gls_point: false,
      tracking_number: "CLFOX0000000000",
      tracking_url: null,
      items: SAMPLE_ORDER.items.map(({ title, quantity }) => ({
        title,
        quantity,
      })),
      cod_amount: 39400,
      foxpost_logo_url: null,
      gls_logo_url: null,
      gls_point_type: null,
    },
  },
  "order-payment-delayed": {
    ...SAMPLE_COMMON,
    template: "order-payment-delayed",
    order: { ...SAMPLE_ORDER, payment: "ONLINE_CARD" },
    amount: 39400,
    pickup_display_id: null,
  },
  "order-payment-link": {
    ...SAMPLE_COMMON,
    template: "order-payment-link",
    order: { ...SAMPLE_ORDER, payment: "ONLINE_CARD" },
    url: "https://acropora.hu/fizetes/minta",
    expires_at: "2026-10-11T12:00:00.000Z",
    amount: 39400,
    pickup: null,
  },
  "order-payment-reminder": {
    ...SAMPLE_COMMON,
    template: "order-payment-reminder",
    order: { ...SAMPLE_ORDER, payment: "ONLINE_CARD" },
    url: "https://acropora.hu/fizetes/minta",
    expires_at: "2026-10-11T12:00:00.000Z",
    amount: 39400,
    pickup: null,
  },
  "order-split": {
    ...SAMPLE_COMMON,
    template: "order-split",
    order: {
      ...SAMPLE_ORDER,
      items: SAMPLE_ORDER.items.slice(0, 1),
      total: 10500,
      payment: "ONLINE_CARD",
    },
    split_order: {
      display_id: 39,
      items: SAMPLE_ORDER.items.slice(1),
      shipping: [],
      total: 28900,
      payment: null,
    },
    payment: "card",
  },
  "problem-report-received": {
    ...SAMPLE_COMMON,
    template: "problem-report-received",
    display_id: 38,
    report_id: "ordprb_01SAMPLE",
  },
  "withdrawal-received": {
    ...SAMPLE_COMMON,
    template: "withdrawal-received",
    display_id: 38,
    withdrawal_id: "ordwd_01SAMPLE",
    declared_name: "Minta Vevő",
    item_ids: ["item_01SAMPLE"],
    item_titles: ["Minta termék"],
    received_at: "2026-11-09T12:00:00.000Z",
  },
  "newsletter-confirm": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "newsletter-confirm",
    confirm_url: "https://shop.example/hu/hirlevel/megerosites?token=minta",
    unsubscribe_url: "https://shop.example/hu/hirlevel/leiratkozas?token=minta",
    expires_at: "2026-10-12T09:21:00.000Z",
  },
  "password-reset": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "password-reset",
    reset_url: "https://shop.example/hu/uj-jelszo?token=minta",
    valid_minutes: 15,
  },
  "payment-succeeded": {
    ...SAMPLE_COMMON,
    template: "payment-succeeded",
    display_id: 38,
    amount: 39400,
  },
  "payment-failed": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "payment-failed",
    retry_url: "https://shop.example/hu/cart",
    amount: 39400,
  },
  "customer-registered": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "customer-registered",
    customer: SAMPLE_CUSTOMER,
    loyalty_points: 500,
  },
  "customer-updated": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "customer-updated",
    customer: SAMPLE_CUSTOMER,
  },
  "password-changed": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "password-changed",
    forgot_password_url: "https://shop.example/hu/elfelejtett-jelszo",
  },
  "newsletter-unsubscribed": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "newsletter-unsubscribed",
  },
  "customer-deleted": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "customer-deleted",
  },
  "unas-closing": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "unas-closing",
    new_shop_url: "https://shop.example/hu",
    forgot_password_url: "https://shop.example/hu/elfelejtett-jelszo",
    closes_at: "2027-02-15",
  },
  "unas-password-setup": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "unas-password-setup",
    new_shop_url: "https://shop.example/hu",
    forgot_password_url: "https://shop.example/hu/elfelejtett-jelszo",
  },
  "google-link-confirm": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "google-link-confirm",
    confirm_url: "https://shop.example/hu/auth/google/megerosites?token=minta",
    valid_minutes: 30,
  },
  "address-confirm": {
    ...SAMPLE_COMMON,
    customer_name: null,
    order_created_at: null,
    order_view_url: null,
    template: "address-confirm",
    confirm_url: "https://shop.example/hu/email-megerosites?token=minta",
    valid_days: 7,
  },
  "google-linked": {
    ...SAMPLE_COMMON,
    order_created_at: null,
    order_view_url: null,
    template: "google-linked",
    password_removed: true,
    password_url: "https://shop.example/hu/elfelejtett-jelszo",
  },
  "stock-alert-confirm": {
    ...SAMPLE_COMMON,
    customer_name: null,
    order_created_at: null,
    order_view_url: null,
    template: "stock-alert-confirm",
    confirm_url: "https://shop.example/hu/ertesites/megerosites?token=minta",
    unsubscribe_url:
      "https://shop.example/hu/ertesites/leiratkozas?token=minta",
    expires_at: "2026-10-12T09:21:00.000Z",
    subject_label: "Acropora abrolhosensis",
  },
  "stock-alert-arrival": {
    ...SAMPLE_COMMON,
    customer_name: null,
    order_created_at: null,
    order_view_url: null,
    template: "stock-alert-arrival",
    subject_label: "Acropora abrolhosensis",
    product_title: "Acropora abrolhosensis ULTRA",
    product_url: "https://shop.example/hu/termek/acropora-abrolhosensis-ultra",
    unsubscribe_url:
      "https://shop.example/hu/ertesites/leiratkozas?token=minta",
  },
  "payment-refunded": {
    ...SAMPLE_COMMON,
    template: "payment-refunded",
    refund: {
      display_id: 38,
      amount: 10500,
      refunded_total: 10500,
      last4: "4242",
    },
  },
};

/** The OS key of a mail in a language: the Hungarian key, or its English twin. */
export function webshopMailKey(
  template: WebshopMailTemplate,
  locale: WebshopMailLocale | undefined,
): string {
  const key = WEBSHOP_MAIL_KEYS[template];
  return locale === "en" ? `${key}${WEBSHOP_ENGLISH_KEY_SUFFIX}` : key;
}

/** The language an OS key stands for: `en` for an English twin, `hu` otherwise. */
export function webshopMailLocaleOf(key: string): WebshopMailLocale {
  return key.endsWith(WEBSHOP_ENGLISH_KEY_SUFFIX) ? "en" : "hu";
}

/**
 * The webshop template name of an OS key (an English twin too), or `null` for
 * a service key.
 */
export function webshopMailTemplateOf(key: string): WebshopMailTemplate | null {
  const base = key.endsWith(WEBSHOP_ENGLISH_KEY_SUFFIX)
    ? key.slice(0, -WEBSHOP_ENGLISH_KEY_SUFFIX.length)
    : key;
  const entry = Object.entries(WEBSHOP_MAIL_KEYS).find(([, os]) => os === base);
  return entry ? (entry[0] as WebshopMailTemplate) : null;
}

/**
 * THE WEBSHOP'S FACTS ARE CHECKED, NOT TRUSTED.
 *
 * They arrive over the network, and a missing field would otherwise surface
 * as "undefined" in a customer's mail. Every field is checked for its type;
 * texts and lists have upper bounds, so one request cannot build a mail of
 * any size. The answer names the first wrong field.
 */
export type WebshopFactsParse =
  | { readonly ok: true; readonly facts: WebshopMailFacts }
  | { readonly ok: false; readonly error: string };

const MAX_TEXT = 500;
const MAX_LIST = 200;

class FactsError extends Error {}

type Raw = Record<string, unknown>;

function obj(v: unknown, path: string): Raw {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new FactsError(`${path}: objektum kell`);
  return v as Raw;
}
function str(v: unknown, path: string): string {
  if (typeof v !== "string" || v.length > MAX_TEXT)
    throw new FactsError(
      `${path}: szöveg kell (legfeljebb ${MAX_TEXT} karakter)`,
    );
  return v;
}
/** Text that must say something: an empty reference or name would leave the mail's sentence without its subject. */
function filled(v: unknown, path: string): string {
  const text = str(v, path);
  if (text.trim() === "")
    throw new FactsError(`${path}: nem lehet üres szöveg`);
  return text;
}
function strOrNull(v: unknown, path: string): string | null {
  return v === null || v === undefined ? null : str(v, path);
}
function num(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v))
    throw new FactsError(`${path}: szám kell`);
  return v;
}
/** An optional money fact, tolerant: a positive finite number is kept under its key, anything else is as if not sent. */
function optionalAmount<K extends string>(
  o: Raw,
  key: K,
): Partial<Record<K, number>> {
  const v = o[key];
  return typeof v === "number" && Number.isFinite(v) && v > 0
    ? ({ [key]: v } as Partial<Record<K, number>>)
    : {};
}
function id(v: unknown, path: string): number | string {
  return typeof v === "number" ? num(v, path) : str(v, path);
}
function list<T>(
  v: unknown,
  path: string,
  each: (x: unknown, p: string) => T,
): T[] {
  if (!Array.isArray(v) || v.length > MAX_LIST)
    throw new FactsError(`${path}: lista kell (legfeljebb ${MAX_LIST} elem)`);
  return v.map((x, i) => each(x, `${path}[${i}]`));
}
function customerAddress(
  v: unknown,
  path: string,
): WebshopCustomerAddress | null {
  if (v === null || v === undefined) return null;
  const a = obj(v, path);
  return {
    name: strOrNull(a.name, `${path}.name`),
    company: strOrNull(a.company, `${path}.company`),
    tax_id: strOrNull(a.tax_id, `${path}.tax_id`),
    line1: filled(a.line1, `${path}.line1`),
    postal_code: str(a.postal_code, `${path}.postal_code`),
    city: str(a.city, `${path}.city`),
    country: strOrNull(a.country, `${path}.country`),
  };
}
function customerData(v: unknown, path: string): WebshopCustomerData {
  const c = obj(v, path);
  return {
    name: strOrNull(c.name, `${path}.name`),
    email: filled(c.email, `${path}.email`),
    phone: strOrNull(c.phone, `${path}.phone`),
    billing: customerAddress(c.billing, `${path}.billing`),
    shipping: customerAddress(c.shipping, `${path}.shipping`),
  };
}
function role(v: unknown, path: string): WebshopPaymentRole | null {
  if (v === null || v === undefined) return null;
  if (
    v === "ONLINE_CARD" ||
    v === "COD" ||
    v === "PAY_AT_STORE" ||
    v === "BANK_TRANSFER"
  )
    return v;
  throw new FactsError(
    `${path}: ONLINE_CARD, COD, PAY_AT_STORE, BANK_TRANSFER vagy null`,
  );
}
function order(v: unknown, path: string): WebshopMailOrder {
  const o = obj(v, path);
  return {
    ...(o.digital === true ? { digital: true } : {}),
    ...(o.store_pickup === true ? { store_pickup: true } : {}),
    display_id: id(o.display_id, `${path}.display_id`),
    items: list(o.items, `${path}.items`, (x, p) => {
      const i = obj(x, p);
      return {
        title: str(i.title, `${p}.title`),
        quantity: num(i.quantity, `${p}.quantity`),
        total: num(i.total, `${p}.total`),
        ...optionalAmount(i, "original_total"),
      };
    }),
    shipping: list(o.shipping, `${path}.shipping`, (x, p) => {
      const m = obj(x, p);
      return {
        name: str(m.name, `${p}.name`),
        amount: num(m.amount, `${p}.amount`),
        ...optionalAmount(m, "original_amount"),
      };
    }),
    total: num(o.total, `${path}.total`),
    payment: role(o.payment, `${path}.payment`),
    ...optionalAmount(o, "discount"),
    ...optionalAmount(o, "gift_card"),
    ...optionalAmount(o, "points_credit"),
    ...optionalAmount(o, "refunded"),
  };
}

/** The longest link the password-reset mail may carry (the reset token is a JWT: 405 characters for a normal address, 704 at worst). */
export const PASSWORD_RESET_URL_MAX_LENGTH = 1000;

/**
 * THE GUEST ORDER PAGE'S ADDRESS, if it is one a mail may carry: a plain https address, no credentials, no spaces or
 * control characters, at most 300 characters. Anything else is null (no link): the value goes into a customer's mail
 * as it stands, so only an address that looks like an address is let through. Not a check that the page exists.
 */
export function safeOrderViewUrl(v: unknown, maxLength = 300): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > maxLength)
    return null;
  if (/[\s\u0000-\u001f\u007f<>"']/.test(v)) return null;
  try {
    const url = new URL(v);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href === v || url.href === `${v}/` ? v : null;
  } catch {
    return null;
  }
}

/**
 * THE SHOP'S ASZF AND PRIVACY-NOTICE ADDRESSES, if both are ones a mail may carry (`safeOrderViewUrl`'s rule for each). A
 * missing or half pair is null: the sentence names both pages, so one alone would be a wrong sentence.
 */
export function safeLegalUrls(v: unknown): WebshopLegalUrls | null {
  if (typeof v !== "object" || v === null) return null;
  const { aszf, adatkezeles } = v as Record<string, unknown>;
  const a = safeOrderViewUrl(aszf);
  const b = safeOrderViewUrl(adatkezeles);
  return a && b ? { aszf: a, adatkezeles: b } : null;
}

/** `pickup_pending`, tolerant: anything but an object means no pickup part to come; a bad amount, no amount. */
function safePickupPending(
  v: unknown,
): { held_total: number | null; shipped_part: number | null } | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const amount = (n: unknown) =>
    typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
  const { held_total, shipped_part } = v as Record<string, unknown>;
  return {
    held_total: amount(held_total),
    shipped_part: amount(shipped_part),
  };
}

/** The shared hold of a mail whose pickup order is still to come: both parts, or no amount at all. */
function pendingHoldSentence(
  pending: { held_total: number | null; shipped_part: number | null },
  t: WebshopMailText,
): string {
  const { held_total: total, shipped_part: shipped } = pending;
  return total !== null && shipped !== null && total > shipped
    ? t.pickupPendingHold(
        mailForint(total),
        mailForint(shipped),
        mailForint(total - shipped),
      )
    : t.pickupPendingHoldUnknown;
}

/** `pickup_followup`, tolerant: anything but an object means an ordinary confirmation. */
function safePickupFollowup(v: unknown): { shared_card: boolean } | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  return {
    shared_card: (v as Record<string, unknown>).shared_card === true,
  };
}

function pickupFacts(f: Record<string, unknown>) {
  const pending = safePickupPending(f.pickup_pending);
  const followup = safePickupFollowup(f.pickup_followup);
  return {
    ...(pending ? { pickup_pending: pending } : {}),
    ...(followup ? { pickup_followup: followup } : {}),
  };
}

/**
 * THE COMPANY OF A COMPANY PURCHASE, if the shop sent one a mail may carry: a name that is text (trimmed, not empty, at most 200
 * characters) and a tax number that is text (trimmed, at most 40) or nothing. Anything else is null: the billing sentence is a
 * courtesy, never a reason to refuse the confirmation.
 */
export function safeBuyerCompany(v: unknown): WebshopBuyerCompany | null {
  if (typeof v !== "object" || v === null) return null;
  const { name, tax_number: tax } = v as Record<string, unknown>;
  const n = typeof name === "string" ? name.trim() : "";
  if (!n || n.length > 200) return null;
  const t = typeof tax === "string" ? tax.trim() : "";
  return { name: n, tax_number: t && t.length <= 40 ? t : null };
}

/**
 * What goes back, tolerant: a list whose every part has a positive amount and a yes-or-no state. Anything else is null, the
 * sentence without amounts, because a list with a part missing would tell the customer less money than they get. A kind this OS
 * does not know yet is "other", the words that name no means of payment.
 */
export function safeRefunds(v: unknown): readonly WebshopRefundPart[] | null {
  if (!Array.isArray(v) || v.length > 20) return null;
  const parts: WebshopRefundPart[] = [];
  for (const row of v as unknown[]) {
    if (typeof row !== "object" || row === null) return null;
    const { kind, amount, done } = row as Record<string, unknown>;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0)
      return null;
    if (typeof done !== "boolean") return null;
    parts.push({
      kind: WEBSHOP_REFUND_KINDS.find((k) => k === kind) ?? "other",
      amount,
      done,
    });
  }
  return parts;
}

/** `hu` or `en`; missing is `hu`, anything else is refused (400): a wrong language must not become Hungarian silently. */
function parseLocale(v: unknown): WebshopMailLocale {
  if (v === undefined || v === null) return "hu";
  if (v === "hu" || v === "en") return v;
  throw new FactsError("facts.locale: hu vagy en kell");
}

export function isWebshopMailTemplate(v: unknown): v is WebshopMailTemplate {
  return (
    typeof v === "string" &&
    Object.prototype.hasOwnProperty.call(WEBSHOP_MAIL_KEYS, v)
  );
}

/**
 * THE TITLES OF A WITHDRAWAL'S LINES ARE DECORATION, NEVER A REASON TO REFUSE THE MAIL. The acknowledgement is the durable
 * medium of a legal declaration and has to go out; a shop that sends a bad `item_titles` (not a list, a title that is not
 * text, an empty one) must not turn that into a 422. So the parser keeps the titles that are usable text (trimmed, at
 * most 300 characters, at most 50) and drops the rest; with nothing usable the key is left out and the mail has no list.
 */
function withdrawalTitles(value: unknown): { item_titles?: string[] } {
  if (!Array.isArray(value)) return {};
  const titles = value
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim().slice(0, 300))
    .filter((x) => x !== "")
    .slice(0, 50);
  return titles.length ? { item_titles: titles } : {};
}

export function parseWebshopMailFacts(
  template: unknown,
  raw: unknown,
): WebshopFactsParse {
  try {
    const parsed = parseTemplateFacts(template, raw);
    const f = obj(raw, "facts");
    const created = strOrNull(f.order_created_at, "facts.order_created_at");
    if (created !== null && Number.isNaN(new Date(created).getTime()))
      throw new FactsError("facts.order_created_at: ISO időpont kell");
    return {
      ok: true,
      facts: {
        ...parsed,
        // the address confirmation may reach somebody who asked for nothing: whatever name was typed in stays out of it
        customer_name:
          parsed.template === "address-confirm"
            ? null
            : strOrNull(f.customer_name, "facts.customer_name"),
        order_created_at: created,
        locale: parseLocale(f.locale),
        order_view_url: safeOrderViewUrl(f.order_view_url),
      },
    };
  } catch (error) {
    if (error instanceof FactsError) return { ok: false, error: error.message };
    throw error;
  }
}

function parseTemplateFacts(
  template: unknown,
  raw: unknown,
): WebshopTemplateFacts {
  if (!isWebshopMailTemplate(template))
    throw new FactsError(`template: ismeretlen sablon`);
  const f = obj(raw, "facts");
  switch (template) {
    case "order-placed": {
      const orders = list(f.orders, "facts.orders", (x, p) => {
        const o = obj(x, p);
        if (typeof o.pickup !== "boolean")
          throw new FactsError(`${p}.pickup: igaz/hamis kell`);
        return {
          ...order(x, p),
          pickup: o.pickup,
          // a webshop that sends no list (or something else) leaves the key out, as before
          ...(Array.isArray(o.livestock_kinds)
            ? {
                livestock_kinds: o.livestock_kinds.filter(
                  isWebshopLivestockKind,
                ),
              }
            : {}),
        };
      });
      if (!orders.length)
        throw new FactsError("facts.orders: legalább egy rendelés kell");
      return {
        template,
        orders,
        legal_version: strOrNull(f.legal_version, "facts.legal_version"),
        legal_urls: safeLegalUrls(f.legal_urls),
        buyer_company: safeBuyerCompany(f.buyer_company),
        // only when sent: a webshop without them leaves the facts as before
        ...pickupFacts(f),
      };
    }
    case "order-status-confirmed":
    case "order-status-out_for_delivery":
    case "order-status-ready_for_pickup":
    case "order-status-closed":
    case "order-status-stocking":
      return { template, order: order(f.order, "facts.order") };
    case "order-status-closed_unsuccessfully":
      return {
        template,
        order: order(f.order, "facts.order"),
        refunds: safeRefunds(f.refunds),
        ...(f.pickup_dropped === true ? { pickup_dropped: true } : {}),
      };
    case "order-shipped": {
      const s = obj(f.shipped, "facts.shipped");
      const carrier = s.carrier;
      if (carrier !== "foxpost" && carrier !== "gls" && carrier !== "mpl")
        throw new FactsError("facts.shipped.carrier: foxpost, gls vagy mpl");
      const cod = s.cod_amount;
      return {
        template,
        shipped: {
          display_id: id(s.display_id, "facts.shipped.display_id"),
          carrier,
          destination_title: str(
            s.destination_title,
            "facts.shipped.destination_title",
          ),
          destination_address: str(
            s.destination_address,
            "facts.shipped.destination_address",
          ),
          gls_point: s.gls_point === true,
          tracking_number: str(
            s.tracking_number,
            "facts.shipped.tracking_number",
          ),
          tracking_url: strOrNull(s.tracking_url, "facts.shipped.tracking_url"),
          items: list(s.items, "facts.shipped.items", (x, p) => {
            const i = obj(x, p);
            return {
              title: str(i.title, `${p}.title`),
              quantity: num(i.quantity, `${p}.quantity`),
            };
          }),
          cod_amount:
            cod === null || cod === undefined
              ? null
              : num(cod, "facts.shipped.cod_amount"),
          foxpost_logo_url: strOrNull(
            s.foxpost_logo_url,
            "facts.shipped.foxpost_logo_url",
          ),
          gls_logo_url: strOrNull(s.gls_logo_url, "facts.shipped.gls_logo_url"),
          gls_point_type: strOrNull(
            s.gls_point_type,
            "facts.shipped.gls_point_type",
          ),
          // MPL (commerce #980): only on an MPL parcel, as the webshop sends them
          ...(carrier === "mpl"
            ? {
                mpl_point: s.mpl_point === true,
                mpl_point_type: strOrNull(
                  s.mpl_point_type,
                  "facts.shipped.mpl_point_type",
                ),
              }
            : {}),
          ...(Array.isArray(s.usage_guides)
            ? { usage_guides: usageGuides(s.usage_guides) }
            : {}),
        },
      };
    }
    case "order-payment-delayed":
      return {
        template,
        order: order(f.order, "facts.order"),
        amount: num(f.amount, "facts.amount"),
        pickup_display_id:
          f.pickup_display_id === null || f.pickup_display_id === undefined
            ? null
            : id(f.pickup_display_id, "facts.pickup_display_id"),
      };
    case "order-payment-link":
    case "order-payment-reminder": {
      const expires_at = str(f.expires_at, "facts.expires_at");
      if (Number.isNaN(new Date(expires_at).getTime()))
        throw new FactsError("facts.expires_at: ISO időpont kell");
      return {
        template,
        order: order(f.order, "facts.order"),
        url: str(f.url, "facts.url"),
        expires_at,
        amount: num(f.amount, "facts.amount"),
        pickup:
          f.pickup === null || f.pickup === undefined
            ? null
            : order(f.pickup, "facts.pickup"),
      };
    }
    case "order-split": {
      const payment = f.payment;
      if (
        typeof payment !== "string" ||
        !(WEBSHOP_SPLIT_PAYMENTS as readonly string[]).includes(payment)
      )
        throw new FactsError("facts.payment: card, cod, store vagy transfer");
      return {
        template,
        order: order(f.order, "facts.order"),
        split_order: order(f.split_order, "facts.split_order"),
        payment: payment as WebshopSplitPayment,
      };
    }
    case "problem-report-received":
      return {
        template,
        display_id: id(f.display_id, "facts.display_id"),
        report_id: str(f.report_id, "facts.report_id"),
      };
    case "withdrawal-received": {
      const received_at = str(f.received_at, "facts.received_at");
      if (Number.isNaN(new Date(received_at).getTime()))
        throw new FactsError("facts.received_at: ISO időpont kell");
      if (
        !Array.isArray(f.item_ids) ||
        f.item_ids.length === 0 ||
        f.item_ids.length > 50 ||
        f.item_ids.some((x) => typeof x !== "string" || x === "")
      )
        throw new FactsError("facts.item_ids: 1-50 azonosító kell");
      return {
        template,
        display_id: id(f.display_id, "facts.display_id"),
        withdrawal_id: filled(f.withdrawal_id, "facts.withdrawal_id"),
        declared_name: filled(f.declared_name, "facts.declared_name"),
        item_ids: f.item_ids as string[],
        ...withdrawalTitles(f.item_titles),
        received_at,
      };
    }
    case "newsletter-confirm":
    case "stock-alert-confirm": {
      // the two links go into an href: a clean https address or the mail is refused (422), never sent without them
      const link = (value: unknown, at: string) => {
        const url = safeOrderViewUrl(value);
        if (!url) throw new FactsError(`${at}: tiszta https cím kell`);
        return url;
      };
      const expires_at = str(f.expires_at, "facts.expires_at");
      if (Number.isNaN(new Date(expires_at).getTime()))
        throw new FactsError("facts.expires_at: ISO időpont kell");
      const links = {
        confirm_url: link(f.confirm_url, "facts.confirm_url"),
        unsubscribe_url: link(f.unsubscribe_url, "facts.unsubscribe_url"),
        expires_at,
      };
      if (template === "newsletter-confirm") return { template, ...links };
      // the stock alert names what was signed up for; an empty one would leave the mail's sentence without its subject
      const subject_label = str(f.subject_label, "facts.subject_label").trim();
      if (!subject_label)
        throw new FactsError("facts.subject_label: nem lehet üres");
      return { template, ...links, subject_label };
    }
    case "unas-closing": {
      // the link goes into an href: a clean https address or the mail is refused (422), never sent without it
      const new_shop_url = safeOrderViewUrl(f.new_shop_url);
      if (!new_shop_url)
        throw new FactsError("facts.new_shop_url: tiszta https cím kell");
      const forgot_password_url = safeOrderViewUrl(f.forgot_password_url);
      if (!forgot_password_url)
        throw new FactsError(
          "facts.forgot_password_url: tiszta https cím kell",
        );
      // the day the old shop closes: a real date (the mail names it), not a free text
      const closes_at = str(f.closes_at, "facts.closes_at");
      if (
        !/^\d{4}-\d{2}-\d{2}/.test(closes_at) ||
        Number.isNaN(new Date(closes_at).getTime())
      )
        throw new FactsError("facts.closes_at: ISO dátum kell");
      return { template, new_shop_url, forgot_password_url, closes_at };
    }
    case "unas-password-setup": {
      // both links go into an href: a clean https address or the mail is refused (422), never sent without it
      const new_shop_url = safeOrderViewUrl(f.new_shop_url);
      if (!new_shop_url)
        throw new FactsError("facts.new_shop_url: tiszta https cím kell");
      const forgot_password_url = safeOrderViewUrl(f.forgot_password_url);
      if (!forgot_password_url)
        throw new FactsError(
          "facts.forgot_password_url: tiszta https cím kell",
        );
      return { template, new_shop_url, forgot_password_url };
    }
    case "password-reset": {
      // the link goes into an href: a clean https address or the mail is refused (422), never sent without it
      // LONGER THAN THE OTHER LINKS (measured on the test shop 2026-11-24, the first reset mail the OS refused for good: `permanent`):
      // the link carries Medusa's reset token, a JWT, which is 350 characters for a normal address and the whole link 405, and 704 in the
      // worst case (a 254-character address in the token); the general limit of 300 refused every one. A thousand covers the worst case.
      const reset_url = safeOrderViewUrl(
        f.reset_url,
        PASSWORD_RESET_URL_MAX_LENGTH,
      );
      if (!reset_url)
        throw new FactsError("facts.reset_url: tiszta https cím kell");
      // how long the link lives: a whole number of minutes, one to a day (Medusa's reset token is a fixed 15)
      const valid_minutes = num(f.valid_minutes, "facts.valid_minutes");
      if (
        !Number.isInteger(valid_minutes) ||
        valid_minutes < 1 ||
        valid_minutes > 1440
      )
        throw new FactsError(
          "facts.valid_minutes: 1 és 1440 közötti egész kell",
        );
      return { template, reset_url, valid_minutes };
    }
    case "payment-succeeded": {
      const amount = num(f.amount, "facts.amount");
      if (!Number.isInteger(amount) || amount < 0)
        throw new FactsError("facts.amount: nemnegatív egész forint kell");
      return {
        template,
        display_id: id(f.display_id, "facts.display_id"),
        amount,
        ...(f.digital === true ? { digital: true } : {}),
        ...(f.store_pickup === true ? { store_pickup: true } : {}),
      };
    }
    case "payment-failed": {
      // the link goes into an href: a clean https address or the mail is refused (422), never sent without it
      const retry_url = safeOrderViewUrl(f.retry_url);
      if (!retry_url)
        throw new FactsError("facts.retry_url: tiszta https cím kell");
      // what the cart came to: a whole non-negative amount, or null when the shop could not read it
      let amount: number | null = null;
      if (f.amount !== null && f.amount !== undefined) {
        amount = num(f.amount, "facts.amount");
        if (!Number.isInteger(amount) || amount < 0)
          throw new FactsError(
            "facts.amount: nemnegatív egész forint vagy null kell",
          );
      }
      return { template, retry_url, amount };
    }
    case "google-link-confirm": {
      // the link carries the shop's signed token (the address and two ids in it): as long as the reset link's, so the same limit
      const confirm_url = safeOrderViewUrl(
        f.confirm_url,
        PASSWORD_RESET_URL_MAX_LENGTH,
      );
      if (!confirm_url)
        throw new FactsError("facts.confirm_url: tiszta https cím kell");
      const valid_minutes = num(f.valid_minutes, "facts.valid_minutes");
      if (
        !Number.isInteger(valid_minutes) ||
        valid_minutes < 1 ||
        valid_minutes > 1440
      )
        throw new FactsError(
          "facts.valid_minutes: 1 és 1440 közötti egész kell",
        );
      return { template, confirm_url, valid_minutes };
    }
    case "customer-registered": {
      let loyalty_points: number | null = null;
      if (f.loyalty_points !== null && f.loyalty_points !== undefined) {
        loyalty_points = num(f.loyalty_points, "facts.loyalty_points");
        if (!Number.isInteger(loyalty_points) || loyalty_points < 0)
          throw new FactsError(
            "facts.loyalty_points: nemnegatív egész vagy null kell",
          );
      }
      return {
        template,
        customer: customerData(f.customer, "facts.customer"),
        loyalty_points,
      };
    }
    case "customer-updated":
      return {
        template,
        customer: customerData(f.customer, "facts.customer"),
      };
    case "password-changed": {
      // the page goes into an href: a clean https address or the mail is refused (422)
      const forgot_password_url = safeOrderViewUrl(f.forgot_password_url);
      if (!forgot_password_url)
        throw new FactsError(
          "facts.forgot_password_url: tiszta https cím kell",
        );
      return { template, forgot_password_url };
    }
    case "newsletter-unsubscribed":
    case "customer-deleted":
      return { template };
    case "address-confirm": {
      // the shop's signed token is in the link, as in the Google one, so the same limit
      const confirm_url = safeOrderViewUrl(
        f.confirm_url,
        PASSWORD_RESET_URL_MAX_LENGTH,
      );
      if (!confirm_url)
        throw new FactsError("facts.confirm_url: tiszta https cím kell");
      const valid_days = num(f.valid_days, "facts.valid_days");
      if (!Number.isInteger(valid_days) || valid_days < 1 || valid_days > 30)
        throw new FactsError("facts.valid_days: 1 és 30 közötti egész kell");
      return { template, confirm_url, valid_days };
    }
    case "google-linked": {
      if (typeof f.password_removed !== "boolean")
        throw new FactsError("facts.password_removed: igaz vagy hamis kell");
      // the page goes into the mail's sentence as an address: a clean https one or the mail is refused (422)
      const password_url = safeOrderViewUrl(f.password_url);
      if (!password_url)
        throw new FactsError("facts.password_url: tiszta https cím kell");
      return {
        template,
        password_removed: f.password_removed,
        password_url,
      };
    }
    case "stock-alert-arrival": {
      // the product's page and the leaving link go into an href: a clean https address or the mail is refused (422)
      const link = (value: unknown, at: string) => {
        const url = safeOrderViewUrl(value);
        if (!url) throw new FactsError(`${at}: tiszta https cím kell`);
        return url;
      };
      // the mail's sentence names both: an empty one would leave it without its subject or its piece
      const named = (value: unknown, at: string) => {
        const text = str(value, at).trim();
        if (!text) throw new FactsError(`${at}: nem lehet üres`);
        return text;
      };
      return {
        template,
        subject_label: named(f.subject_label, "facts.subject_label"),
        product_title: named(f.product_title, "facts.product_title"),
        product_url: link(f.product_url, "facts.product_url"),
        unsubscribe_url: link(f.unsubscribe_url, "facts.unsubscribe_url"),
      };
    }
    case "payment-refunded": {
      const r = obj(f.refund, "facts.refund");
      return {
        template,
        refund: {
          display_id: id(r.display_id, "facts.refund.display_id"),
          amount: num(r.amount, "facts.refund.amount"),
          refunded_total: num(r.refunded_total, "facts.refund.refunded_total"),
          last4: strOrNull(r.last4, "facts.refund.last4"),
        },
      };
    }
  }
}

/**
 * A MAIL THE WEBSHOP COULD NOT SEND (commerce W2, murena 26562).
 *
 * `permanent` (the OS answered 400/422) and `config` (401/403, a missing
 * setting) are stuck at once and are not retried; anything else after an
 * hour. `last_error` is the OS render endpoint's own `message`, word for word,
 * or the webshop's Hungarian sentence for a network error.
 */
export interface WebshopStuckMail {
  readonly id: string;
  readonly template: string;
  readonly display_id: string | number | null;
  readonly resource_id: string;
  readonly to: string;
  readonly attempts: number;
  readonly failure_kind: "permanent" | "config" | "transient" | null;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly next_attempt_at: string | null;
  readonly alerted_at: string | null;
}

export interface WebshopStuckMailList {
  readonly items: readonly WebshopStuckMail[];
  /** Every stuck mail, not just this page. */
  readonly count: number;
}

/**
 * THE USAGE GUIDES, TOLERANTLY (V3.3): an entry without a name is dropped, not refused, and so is one with nothing to show
 * (no excerpt, no readable dose, not a treatment); the excerpt is cut at the limit on a word; a dose that is not the OS
 * canonical form is dropped (the guide stays without it); a link that is not a plain https address is dropped (the guide
 * stays without it). At most the limit's count.
 */
function usageGuides(raw: readonly unknown[]): WebshopUsageGuide[] {
  const { count, excerpt: max, dosing: maxDoses } = WEBSHOP_USAGE_GUIDE_LIMITS;
  const guides: WebshopUsageGuide[] = [];
  for (const entry of raw) {
    if (guides.length >= count) break;
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const title = typeof e.title === "string" ? e.title.trim() : "";
    const text =
      typeof e.excerpt === "string"
        ? e.excerpt.replace(/\s+/g, " ").trim()
        : "";
    const dosing = Array.isArray(e.dosing)
      ? e.dosing
          .filter(
            (d): d is string =>
              typeof d === "string" && webshopDoseLine(d) !== null,
          )
          .slice(0, maxDoses)
      : [];
    const fallbackScope = e.fallback_scope === true;
    if (!title || (!text && dosing.length === 0 && !fallbackScope)) continue;
    const excerpt =
      text.length <= max
        ? text
        : `${text.slice(0, max).replace(/\s+\S*$/, "")}…`;
    guides.push({
      title: title.slice(0, 200),
      excerpt,
      ...(dosing.length > 0 ? { dosing } : {}),
      ...(fallbackScope ? { fallback_scope: true } : {}),
      url: safeOrderViewUrl(e.url),
    });
  }
  return guides;
}
