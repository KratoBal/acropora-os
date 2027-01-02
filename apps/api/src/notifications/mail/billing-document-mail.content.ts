/**
 * A SZÁMLÁZÁSI BIZONYLAT LEVELÉNEK KÉT ALAPSZÖVEGE (Balázs kérése, 2026-09-30,
 * Beállítások / Általános / Levelezés). Sima szöveg: a számla-levél formázás
 * nélkül megy ki, a PDF csatolmányként.
 *
 * A webshop-rendelés SZÁMLÁJA (automatikus és kézi kiküldés) a második szöveggel
 * megy, minden más bizonylat az elsővel (`billing-document-email-draft.service.ts`).
 */
export const BILLING_DOCUMENT_MANUAL = "BILLING_DOCUMENT_MANUAL";
export const BILLING_DOCUMENT_WEBSHOP_ORDER = "BILLING_DOCUMENT_WEBSHOP_ORDER";
/**
 * The manual text's English twin (card d5c6befd, P4): the webshop's proforma goes out on the manual text, and a customer
 * who ordered on the English storefront gets this one. The key is the manual key plus `_EN`, like the webshop mails' twins.
 */
export const BILLING_DOCUMENT_MANUAL_EN = "BILLING_DOCUMENT_MANUAL_EN";
export const BILLING_DOCUMENT_WEBSHOP_ORDER_EN =
  "BILLING_DOCUMENT_WEBSHOP_ORDER_EN";

export const DEFAULT_BILLING_DOCUMENT_MANUAL_TEMPLATE = {
  subject: "Acropora: {{document_number}}",
  body: [
    "Kedves {{customer_name}}!",
    "",
    "Csatoltan küldjük a(z) {{document_number}} számú bizonylatunkat.",
    "",
    "Fizetendő összeg: {{gross_total}}",
    "Fizetési határidő: {{due_date}}",
    "",
    "Köszönjük!",
    "Acropora",
  ].join("\n"),
} as const;

/**
 * The body is Luca's text, approved by Balázs (2027-01-01, card 71ec4c21). NO AMOUNT AND NO DEADLINE: the order is paid, or is paid at the
 * counter or to the courier, and "fizetendő" made the customer think of a second payment.
 */
export const DEFAULT_BILLING_DOCUMENT_WEBSHOP_ORDER_TEMPLATE = {
  subject: "Acropora: a(z) {{order_number}}. számú rendelésed számlája",
  body: [
    "Kedves {{customer_name}}!",
    "",
    "A(z) {{order_number}}. számú rendelésedhez tartozó számlát csatolva küldjük.",
    "",
    "Köszönjük, hogy minket választottál!",
    "",
    "Ha szakmai kérdésed van, fordulj bizalommal a kollégáinkhoz.",
    "",
    "Jó akvarizálást kívánunk!",
    "Az Acropora tengeri akvarisztika csapata",
  ].join("\n"),
} as const;

export const DEFAULT_BILLING_DOCUMENT_WEBSHOP_ORDER_EN_TEMPLATE = {
  subject: "Acropora: the invoice for your order no. {{order_number}}",
  body: [
    "Dear {{customer_name}},",
    "",
    "Please find the invoice for your order no. {{order_number}} attached.",
    "",
    "Thank you for choosing us!",
    "",
    "If you have a question about your aquarium, our colleagues are happy to help.",
    "",
    "Happy reefkeeping!",
    "The Acropora tengeri akvarisztika team",
  ].join("\n"),
} as const;

export const DEFAULT_BILLING_DOCUMENT_MANUAL_EN_TEMPLATE = {
  subject: "Acropora: {{document_number}}",
  body: [
    "Dear {{customer_name}},",
    "",
    "Please find our document no. {{document_number}} attached.",
    "",
    "Amount due: {{gross_total}}",
    "Payment deadline: {{due_date}}",
    "",
    "Thank you!",
    "Acropora",
  ].join("\n"),
} as const;
