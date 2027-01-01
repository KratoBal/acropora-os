import { escapeHtml } from "@acropora/rich-text";
import type { BillingEmailMode, BillingEmailStatus } from "@acropora/types";

import { formatMailFrom } from "../notifications/mail/mime.js";
import type { BillingDocumentRow } from "./billing-documents.repository.js";

/**
 * A KIKÜLDÉS TISZTA RÉSZE (szerződés, `POST :id/email`): a változók, a
 * behelyettesítés és a címzettek ellenőrzése. Nincs adatbázis és hálózat.
 *
 * A VÁLTOZÓKAT A SZERVER HELYETTESÍTI BE, a küldés pillanatában (murena 25179):
 * a kiküldő fiókot a felhasználó a kiállítás ELŐTT is kitöltheti, akkor a szám
 * és a hivatkozás még nem ismert. Az alak EGY kapcsos zárójel, ahogy a brief
 * írja; a `mail-template` modul `{{…}}` alakja egy másik levélfajtáé.
 */
export const BILLING_EMAIL_VARIABLES = [
  "customer_name",
  "document_number",
  "invoice_number",
  "gross_total",
  "due_date",
  "document_link",
  "order_number",
] as const;
type BillingEmailVariable = (typeof BILLING_EMAIL_VARIABLES)[number];

/**
 * ÉRTÉK NÉLKÜL IS FELOLDHATÓ változók: üres szöveggé válnak, nem állítják meg
 * a küldést. acrobot döntése (25240): a `{document_link}` a Számlázz.hu vevői
 * fiókjának hivatkozása, és ahol nincs ilyen (például papír alapú bizonylat),
 * a sablon ne álljon meg egy hiányzó, opcionális linken.
 */
const OPTIONAL: ReadonlySet<BillingEmailVariable> = new Set(["document_link"]);

const HUNGARIAN_DATE = new Intl.DateTimeFormat("hu-HU", { timeZone: "UTC" });
/** "12 November 2026": written out, so an English reader cannot take day and month the wrong way round. */
const ENGLISH_DATE = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** A számla, az előleg- és a végszámla: nem díjbekérő, nem sztornó. */
export const isInvoiceType = (documentType: string): boolean =>
  ["INVOICE", "ADVANCE_INVOICE", "FINAL_INVOICE"].includes(documentType);

/** Egy kiállított bizonylat változóinak értéke; `null`, ahol nincs érték. */
export function billingEmailValues(
  row: BillingDocumentRow,
  customerName: string,
  /** The mail's language (d5c6befd): the amount and the date follow it; Hungarian unless said otherwise. */
  language: "hu" | "en" = "hu",
): Record<BillingEmailVariable, string | null> {
  const currency = row.currency.toUpperCase();
  const gross = row.grossAmount
    ? new Intl.NumberFormat(language === "en" ? "en-GB" : "hu-HU", {
        style: "currency",
        currency,
        maximumFractionDigits: currency === "HUF" ? 0 : 2,
        minimumFractionDigits: currency === "HUF" ? 0 : 2,
      }).format(Number(row.grossAmount))
    : null;
  return {
    customer_name: customerName,
    document_number: row.invoiceNumber,
    // csak számlánál és előlegszámlánál (szerződés): díjbekérőn nincs számlaszám
    invoice_number: isInvoiceType(row.documentType) ? row.invoiceNumber : null,
    gross_total: gross,
    due_date: row.dueDate
      ? (language === "en" ? ENGLISH_DATE : HUNGARIAN_DATE).format(row.dueDate)
      : null,
    document_link: row.externalUrl,
    // "Webshop rendelés #38" on the document, "38" in the sentence
    order_number:
      row.reference?.trim().replace(/^Webshop rendelés #(?=\d+$)/, "") || null,
  };
}

export type RenderResult =
  | { ok: true; text: string }
  | { ok: false; unknown: string[]; missing: string[] };

/**
 * A NYERS SZÖVEG BEHELYETTESÍTVE. Ha egy változó ismeretlen, vagy kötelező és
 * nincs értéke, NEM ad szöveget: nyers `{…}` alak és csendben kimaradt szó sem
 * mehet ki egy vevőnek.
 */
export function renderBillingEmail(
  text: string,
  values: Record<BillingEmailVariable, string | null>,
  /** HTML-törzsnél az érték escape-elve kerül be (egy vevőnév `<` jele nem tag). */
  escape: (value: string) => string = (value) => value,
): RenderResult {
  const unknown = new Set<string>();
  const missing = new Set<string>();
  // A kanonikus alak a Levelezés sablonjaié, `{{név}}` (acrobot, 2026-09-30);
  // a régi, egy kapcsos zárójeles `{név}` is feloldódik, hogy a már megírt
  // szövegek ne törjenek el. A dupla alak áll elöl, különben a belső
  // `{név}`-et venné, és a külső zárójelek a levélben maradnának.
  const pattern = /\{\{\s*([a-z_]+)\s*\}\}|\{([a-z_]+)\}/g;
  const rendered = text.replace(
    pattern,
    (whole, double?: string, single?: string) => {
      const name = (double ?? single)!;
      if (!(BILLING_EMAIL_VARIABLES as readonly string[]).includes(name)) {
        unknown.add(name);
        return whole;
      }
      const value = values[name as BillingEmailVariable];
      if (value !== null) return escape(value);
      if (OPTIONAL.has(name as BillingEmailVariable)) return "";
      missing.add(name);
      return whole;
    },
  );
  if (unknown.size > 0 || missing.size > 0)
    return { ok: false, unknown: [...unknown], missing: [...missing] };
  return { ok: true, text: rendered };
}

/** A formázott törzs behelyettesítése: ugyanaz a szabály, escape-elt értékekkel. */
export const renderBillingEmailHtml = (
  html: string,
  values: Record<BillingEmailVariable, string | null>,
) => renderBillingEmail(html, values, escapeHtml);

/** Egy cím: szóköz, vessző, pontosvessző és szögletes zárójel nélkül. */
const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export type RecipientsResult =
  | { ok: true; to: string[]; cc: string[]; bcc: string[] }
  | { ok: false; invalid: string[] };

/** A címzettek levágva; üres elem kimarad, egy hibás cím megállít. */
export function billingEmailRecipients(input: {
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
}): RecipientsResult {
  const clean = (list: readonly string[]) =>
    list.map((address) => address.trim()).filter(Boolean);
  const to = clean(input.to);
  const cc = clean(input.cc);
  const bcc = clean(input.bcc);
  const invalid = [...to, ...cc, ...bcc].filter(
    (address) => !ADDRESS.test(address),
  );
  if (invalid.length > 0 || to.length === 0) return { ok: false, invalid };
  return { ok: true, to, cc, bcc };
}

interface Source {
  sourceType?: string | null;
  sourceId?: string | null;
}
type WebshopBound = Source & { proformaInvoice?: Source | null };

/** The webshop order behind a document, its own or its proforma's; null for every other document. */
export const webshopSourceOf = (row: WebshopBound): Source | null =>
  [row, row.proformaInvoice].find(
    (source) => source?.sourceType === "WEBSHOP_ORDER",
  ) ?? null;

/**
 * A BIZONYLAT-LEVÉL FELADÓJA (acrobot 75812, Balázs 08:08 UTC képe): a levél a közös `ticket@` küldőn megy, és saját feladó nélkül
 * a hibajegy-kezelő nevét kapta ("Acropora Hibajegy kezelő", az 1827-es döntés a ticketre szól). A név: a webshop-rendeléshez kötött
 * bizonylaté (a forrása vagy a díjbekérőjéé `WEBSHOP_ORDER`) a webshop leveleivel egyező "Acropora tengeri akvarisztika" (2079/2080),
 * a többié "Acropora Kft."; mindkettő felülírható. A CÍM a küldő fiókja (`GMAIL_TICKET_USER`), amíg nincs más beállítva: a Gmail csak
 * a fiókja vagy egy beállított küldő-alias nevében küld, a név viszont szabad.
 */
export const BILLING_MAIL_FROM_NAME = "Acropora Kft.";
export const BILLING_WEBSHOP_MAIL_FROM_NAME = "Acropora tengeri akvarisztika";

export function billingDocumentMailFrom(
  row: WebshopBound,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const name = webshopSourceOf(row)
    ? env.BILLING_DOCUMENT_WEBSHOP_MAIL_FROM_NAME?.trim() ||
      BILLING_WEBSHOP_MAIL_FROM_NAME
    : env.BILLING_DOCUMENT_MAIL_FROM_NAME?.trim() || BILLING_MAIL_FROM_NAME;
  const address =
    env.BILLING_DOCUMENT_MAIL_FROM?.trim() ||
    env.GMAIL_TICKET_USER?.trim() ||
    "ticket@acropora.hu";
  return formatMailFrom(name, address);
}

/** Melyik e-mail állapotból indulhat az adott mód (a foglalás feltétele). */
export const MODE_FROM: Record<
  BillingEmailMode,
  readonly (BillingEmailStatus | null)[]
> = {
  SEND: [null, "NOT_REQUIRED", "PENDING"],
  RETRY: ["FAILED"],
  RESEND: ["SENT"],
};

/** Az auditnapló eseménye módonként (szerződés). */
export const AUDIT_ACTION: Record<BillingEmailMode, string> = {
  SEND: "billing.document.email-sent",
  RETRY: "billing.document.email-retried",
  RESEND: "billing.document.email-resent",
};

export const MODE_LABEL: Record<BillingEmailMode, string> = {
  SEND: "kiküldés",
  RETRY: "újrapróbálás",
  RESEND: "újraküldés",
};
