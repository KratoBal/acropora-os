import {
  buyerTaxNumberProblem,
  SzamlazzBuyerTaxNumberError,
} from "./szamlazz-buyer-tax.js";
import { SaxesParser } from "saxes";

/**
 * A Számlázz.hu Agent API XML alakja.
 *
 * ELSŐDLEGES FORRÁS: a hivatalos XSD (letöltve 2026-09-24,
 * https://www.szamlazz.hu/szamla/docs/xsds/agent/xmlszamla.xsd) és a
 * docs.szamlazz.hu/agent/generating_invoice/{request,response,xml} oldalak,
 * lásd exchange/szamlazz-agent-doksi/. NEM kitalált alak -- ahol a séma és a
 * dokumentáció eltér, a séma a mérvadó (acrobot kikötése, 23127).
 *
 * A MEZŐSORREND KÖTÖTT: a docs kifejezetten kimondja, hogy a mezők sorrendje
 * a beküldött XML-ben rögzített, nem cserélhető fel. A builder ezért NEM egy
 * objektum bejárásával épít, hanem a séma sorrendjét követő, egyenkénti
 * összefűzéssel -- ugyanaz a minta, mint a NAV `buildEnvelopeXml`-nél
 * (nav-xml.util.ts).
 */

export function escapeXml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function tag(
  name: string,
  value: string | number | boolean | undefined,
): string {
  if (value === undefined) return "";
  return `<${name}>${typeof value === "string" ? escapeXml(value) : value}</${name}>`;
}

export interface SzamlazzAgentBuyer {
  name: string;
  country?: string;
  zip: string;
  city: string;
  address: string;
  email?: string;
  /**
   * `adoalany` (XSD int): the docs give 7 business outside the EU, 6 business
   * in the EU, 1 Hungarian tax number, 0 unknown, -1 no tax number. We send
   * only 6, for an EU buyer.
   */
  vatSubject?: number;
  taxNumber?: string;
  /**
   * `adoszamEU`, the community tax number (XSD `vevoTipus`). In the sequence
   * it comes after `adoszam` (and `csoportazonosito`, which we never send)
   * and before `telefonszam`.
   */
  euTaxNumber?: string;
  phone?: string;
  comment?: string;
  /**
   * A VEVŐ ADÓSZÁM-KÖTELEZETTSÉGÉHEZ (kártya aaf4f09d): a típusa és hogy partner-tükör-e.
   * KÖTELEZŐ, hogy minden hívónak ki kelljen mondania; az építő ebből dönt
   * (`buyerTaxNumberProblem`), és adószám nélkül nem épít XML-t olyan vevőnek, aki
   * nincs kifejezetten magánszemélynek jelölve. Az XML-be nem kerül.
   */
  taxSubject: { type: string | null; partnerMirror: boolean };
}

export interface SzamlazzAgentItem {
  name: string;
  externalId?: string;
  quantity: number;
  unit: string;
  netUnitPrice: number;
  vatRatePercent: string;
  netAmount: number;
  vatAmount: number;
  grossAmount: number;
  comment?: string;
}

/**
 * A HÍVÓ SZÁNDÉKA, NEM A TELJES XSD.
 *
 * Csak azok a mezők szerepelnek, amiket a karbantartási piszkozat-számla
 * ténylegesen kitölt (ADR-014, 4. szelet). A `fuvarlevel` (szállítólevél) és
 * a fuvarozó-specifikus blokkok (TOF/PPP/Sprinter/MPL) szándékosan nincsenek
 * benne -- a docs is kimondja, hogy ezek nélkül a teljes tag kihagyandó, és
 * karbantartási munkánál soha nem releváns.
 */
export interface SzamlazzAgentInvoiceInput {
  agentKey: string;
  /** `true`: valódi előnézeti PDF, bizonylat NEM készül. `false`/hiányzó: valódi kiállítás. */
  previewOnly?: boolean;
  /** ISO 8601 dátum (yyyy-MM-dd) mind a háromhoz. */
  paymentDueDate: string;
  fulfillmentDate: string;
  /**
   * A SZÁMLA KELTE (`keltDatum`, az XSD `fejlecTipus` ELSŐ, opcionális eleme, dátum). Hiányában a Számlázz.hu a kérés
   * napját adja, ahogy eddig mindig. A kiállítás megerősítő ablaka (kártya 7ba97e0d) ad értéket, ha a kelte javítható.
   */
  issueDate?: string;
  paymentMethod: string;
  currency: string;
  comment?: string;
  /**
   * `fizetve` (XSD `fejlecTipus`: a `szamlaszamElotag` és `fizetendoKorrekcio` UTÁN, az `arresAfa` ELŐTT): a bizonylat már ki van fizetve,
   * a Számlázz.hu a "kiegyenlítése megtörtént, pénzügyi rendezést nem igényel" sort nyomtatja rá. Csak akkor kerül a kérésbe, ha
   * igaz: a hiánya a fizetetlen bizonylat.
   */
  paid?: boolean;
  /** A Számlázz.hu saját külső azonosítója (`rendelesSzam`) -- a teljesítési igazolás száma. */
  orderNumber?: string;
  /**
   * MELYIK BIZONYLAT (Számlázás v0.1). A négy típus UGYANAZ a kérés, csak a
   * `fejlec` egy jelzője más (XSD 114, 119, 120): díjbekérő = `dijbekero`,
   * előlegszámla = `elolegszamla`, szállítólevél = `szallitolevel`, a számla
   * jelző nélkül. Hiányzó érték: számla (a karbantartási számla így hív).
   */
  documentType?: SzamlazzDocumentType;
  /**
   * `eszamla` (XSD 56, KÖTELEZŐ minden kérésben). Hiányzó: `true`, a
   * karbantartási számla eddigi viselkedése. Díjbekérőnél és szállítólevélnél
   * az adapter `false`-t ad: ott a formátum nem értelmezett (brief 32. pont).
   */
  electronic?: boolean;
  /** A díjbekérő száma, amelyből a számla vagy az előleg készül (`dijbekeroSzamlaszam`). */
  proformaNumber?: string;
  /**
   * Végszámlán a levont előlegszámla száma (`elolegSzamlaszam`). Az XSD szerint
   * akkor kell, ha az előleg a rendelésszámmal nem azonosítható; mi mindig
   * megadjuk, mert a `rendelesSzam` nálunk szabad szöveg (a vevő hivatkozása).
   */
  advanceNumber?: string;
  /**
   * A mi azonosítónk a Számlázz.hu-n (`szamlaKulsoAzon`). Ezzel egy ismeretlen
   * kimenetű kiállítás utólag lekérdezhető (01-es doksi): "later the invoice can
   * be queried with this key".
   */
  externalId?: string;
  /** `szamlaNyelve`; hiányzó: "hu". */
  language?: SzamlazzInvoiceLanguage;
  seller: {
    bank?: string;
    bankAccount?: string;
  };
  buyer: SzamlazzAgentBuyer;
  items: SzamlazzAgentItem[];
}

export type SzamlazzDocumentType =
  | "INVOICE"
  | "PROFORMA"
  | "ADVANCE_INVOICE"
  | "DELIVERY_NOTE"
  | "FINAL_INVOICE";

/** Az XSD `szamlaNyelveTipus` értékkészlete. */
export const SZAMLAZZ_INVOICE_LANGUAGES = [
  "hu",
  "en",
  "de",
  "it",
  "ro",
  "sk",
  "hr",
  "fr",
  "es",
  "cz",
  "pl",
] as const;
export type SzamlazzInvoiceLanguage =
  (typeof SZAMLAZZ_INVOICE_LANGUAGES)[number];

/** A típus jelzője a `fejlec`-ben; a számlának nincs. */
const DOCUMENT_FLAG: Record<SzamlazzDocumentType, string | null> = {
  INVOICE: null,
  PROFORMA: "dijbekero",
  ADVANCE_INVOICE: "elolegszamla",
  DELIVERY_NOTE: "szallitolevel",
  FINAL_INVOICE: "vegszamla",
};

/**
 * AZ ELŐLEGSZÁMLA MEGJEGYZÉSE (Balázs 2026-12-16 17:36 UTC, kártya 34b1577a): a következő előlegszámlától a számlára kerül, pontosan ez a szöveg, ékezettel.
 * CSAK az előlegszámlára (`ADVANCE_INVOICE`): a díjbekérő, a végszámla, a szállítólevél és a sima számla megjegyzése változatlan (a sztornó külön építőn
 * megy). EGY HELYEN áll, ezen az építőn, mert minden számla ezen megy a Számlázz.hu felé (lásd a végső kaput): a kézi "Előlegszámla készítése", az
 * automatikus előleg (`proforma-auto-advance`), a webshop előleges rendelése és az ajándékkártya-előleg, és az előnézet is, ugyanaz a kód.
 */
export const ADVANCE_NO_PAYMENT_NOTE = "Pénzügyi teljesítést nem igényel";

/**
 * A `fejlec` megjegyzés mezője: a meglévő megjegyzés NEM íródik felül, a szöveg új sorban FOLYTATJA; ha a megjegyzés már tartalmazza (újrakiállítás,
 * kézzel beírt azonos szöveg), nem kerül rá kétszer. Más típusnál a megjegyzés az, ami volt.
 */
export function invoiceHeaderComment(
  documentType: SzamlazzDocumentType | undefined,
  comment: string | undefined,
): string | undefined {
  if (documentType !== "ADVANCE_INVOICE") return comment;
  const own = comment?.trim();
  if (!own) return ADVANCE_NO_PAYMENT_NOTE;
  if (own.toLowerCase().includes(ADVANCE_NO_PAYMENT_NOTE.toLowerCase()))
    return comment;
  return `${own}\n${ADVANCE_NO_PAYMENT_NOTE}`;
}

/**
 * THE UNIT AS IT STANDS ON THE DOCUMENT (card 243c26b7). The document prints the count and the unit side by side, so a unit
 * that starts with a number ("10 ml") runs into the count: 3 of them read "3 10 ml", which looks like 310 ml. Such a unit
 * goes out as "× 10 ml". One place, the builder every invoice, final invoice, proforma and delivery note goes through; the
 * stored unit and the stock do not change.
 */
export function documentUnit(unit: string): string {
  return /^\s*\d/.test(unit) ? `× ${unit.trim()}` : unit;
}

export function buildSzamlazzAgentInvoiceXml(
  input: SzamlazzAgentInvoiceInput,
): string {
  // A VÉGSŐ KAPU (kártya aaf4f09d): minden számla ezen az építőn megy a Számlázz.hu felé
  const taxProblem = buyerTaxNumberProblem({
    name: input.buyer.name,
    type: input.buyer.taxSubject.type,
    partnerMirror: input.buyer.taxSubject.partnerMirror,
    taxNumber: input.buyer.taxNumber,
    euTaxNumber: input.buyer.euTaxNumber,
  });
  if (taxProblem) throw new SzamlazzBuyerTaxNumberError(taxProblem);
  const settings =
    tag("szamlaagentkulcs", input.agentKey) +
    tag("eszamla", input.electronic ?? true) +
    tag("szamlaLetoltes", true) +
    // valaszVerzio=2: strukturált XML válasz, a base64 PDF-fel együtt --
    // lásd generating_invoice_response.txt. Az 1-es (szöveg/PDF) alak nem
    // adna gépileg elemezhető sikeres/hiba jelzést.
    tag("valaszVerzio", 2) +
    // az XSD sorrendjében a `beallitasok` utolsó eleme
    (input.externalId === undefined
      ? ""
      : tag("szamlaKulsoAzon", input.externalId));

  const flag = DOCUMENT_FLAG[input.documentType ?? "INVOICE"];

  const headerComment = invoiceHeaderComment(input.documentType, input.comment);
  const header =
    (input.issueDate === undefined ? "" : tag("keltDatum", input.issueDate)) +
    tag("teljesitesDatum", input.fulfillmentDate) +
    tag("fizetesiHataridoDatum", input.paymentDueDate) +
    tag("fizmod", input.paymentMethod) +
    tag("penznem", input.currency) +
    tag("szamlaNyelve", input.language ?? "hu") +
    (headerComment === undefined ? "" : tag("megjegyzes", headerComment)) +
    (input.orderNumber === undefined
      ? ""
      : tag("rendelesSzam", input.orderNumber)) +
    (input.proformaNumber === undefined
      ? ""
      : tag("dijbekeroSzamlaszam", input.proformaNumber)) +
    // XSD 114: elolegszamla áll a dijbekero és a szallitolevel ELŐTT
    (flag === "elolegszamla" ? tag("elolegszamla", true) : "") +
    // XSD 115-116: a végszámla jelzője, utána a levont előleg száma. Az előleg
    // levonását a Számlázz.hu teszi a bizonylatra, nem negatív tételsor: így
    // az előleg ÁFÁ-ja egyszer jelenik meg (számlázási brief, 3. pont)
    (flag === "vegszamla" ? tag("vegszamla", true) : "") +
    (flag === "vegszamla" && input.advanceNumber !== undefined
      ? tag("elolegSzamlaszam", input.advanceNumber)
      : "") +
    (flag === "dijbekero" ? tag("dijbekero", true) : "") +
    (flag === "szallitolevel" ? tag("szallitolevel", true) : "") +
    // XSD sorrend: a `szallitolevel`, (logoExtra, szamlaszamElotag, fizetendoKorrekcio: nem küldünk), `fizetve`, ..., `elonezetpdf`
    (input.paid === true ? tag("fizetve", true) : "") +
    // elonezetpdf: lásd a fejlecTipus doc-commentjét a séma 128. sorában:
    // "bizonylat előnézeti pdf (bizonylat nem készül)". Csak akkor kerül a
    // kimenetbe, ha kifejezetten kértük -- a mező hiánya a valódi kiállítás.
    (input.previewOnly ? tag("elonezetpdf", true) : "");

  const seller =
    (input.seller.bank === undefined ? "" : tag("bank", input.seller.bank)) +
    (input.seller.bankAccount === undefined
      ? ""
      : tag("bankszamlaszam", input.seller.bankAccount));

  const buyer =
    tag("nev", input.buyer.name) +
    (input.buyer.country === undefined
      ? ""
      : tag("orszag", input.buyer.country)) +
    tag("irsz", input.buyer.zip) +
    tag("telepules", input.buyer.city) +
    tag("cim", input.buyer.address) +
    (input.buyer.email === undefined ? "" : tag("email", input.buyer.email)) +
    // SOHA NEM A SZÁMLÁZZ.HU KÜLDI A BIZONYLATOT (Balázs döntése, 2026-09-30,
    // Eldöntendő szál, message_id 1554826347300392992): mi kérjük le a PDF-et,
    // és mi küldjük. A doksi szerint ha a vevőnek van e-mail címe, arra a
    // Számlázz.hu elküldi a számlát; ezért a jelző NEM hívófüggő, hanem minden
    // számla-XML-ben kifejezetten false, akkor is, ha e-mail cím nincs.
    tag("sendEmail", false) +
    (input.buyer.vatSubject === undefined
      ? ""
      : tag("adoalany", input.buyer.vatSubject)) +
    (input.buyer.taxNumber === undefined
      ? ""
      : tag("adoszam", input.buyer.taxNumber)) +
    (input.buyer.euTaxNumber === undefined
      ? ""
      : tag("adoszamEU", input.buyer.euTaxNumber)) +
    (input.buyer.phone === undefined
      ? ""
      : tag("telefonszam", input.buyer.phone)) +
    (input.buyer.comment === undefined
      ? ""
      : tag("megjegyzes", input.buyer.comment));

  const items = input.items
    .map(
      (item) =>
        "<tetel>" +
        tag("megnevezes", item.name) +
        (item.externalId === undefined
          ? ""
          : tag("azonosito", item.externalId)) +
        tag("mennyiseg", item.quantity) +
        tag("mennyisegiEgyseg", documentUnit(item.unit)) +
        tag("nettoEgysegar", item.netUnitPrice) +
        tag("afakulcs", item.vatRatePercent) +
        tag("nettoErtek", item.netAmount) +
        tag("afaErtek", item.vatAmount) +
        tag("bruttoErtek", item.grossAmount) +
        (item.comment === undefined ? "" : tag("megjegyzes", item.comment)) +
        "</tetel>",
    )
    .join("");

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<xmlszamla xmlns="http://www.szamlazz.hu/xmlszamla" ` +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
    `xsi:schemaLocation="http://www.szamlazz.hu/xmlszamla https://www.szamlazz.hu/szamla/docs/xsds/agent/xmlszamla.xsd">` +
    `<beallitasok>${settings}</beallitasok>` +
    `<fejlec>${header}</fejlec>` +
    `<elado>${seller}</elado>` +
    `<vevo>${buyer}</vevo>` +
    `<tetelek>${items}</tetelek>` +
    `</xmlszamla>`
  );
}

/**
 * EGY KIÁLLÍTOTT SZÁMLA SZTORNÓZÁSA (Számla Agent, `xmlszamlast`; Balázs
 * 2026-10-12 09:44 UTC „Mehet”, a számlázási brief 1. pontja). ELSŐDLEGES
 * FORRÁS: docs.szamlazz.hu/agent/reversing_invoice/xml (az XSD-vel együtt,
 * letöltve 2026-10-12). A sorrend a sémáé, `sequence`:
 *
 *   beallitasok: szamlaagentkulcs, eszamla, szamlaLetoltes, valaszVerzio
 *   fejlec:      szamlaszam, keltDatum, megjegyzes, tipus
 *
 * `valaszVerzio=2`: a válasz `xmlszamlavalasz`, a sztornó bizonylat ÚJ számával
 * és a base64 PDF-fel; ugyanaz az elemző olvassa, mint a kiállításét. Az
 * `eszamla` az eredeti formátumát követi. A `tipus` SS (sztornó számla), a
 * dokumentáció példája szerint.
 */
export function buildSzamlazzAgentStornoXml(input: {
  agentKey: string;
  invoiceNumber: string;
  electronic: boolean;
  /** ÉÉÉÉ-HH-NN, a sztornó kelte. */
  issueDate: string;
  /** A sztornó oka, szabad szöveg; üresen kimarad. */
  reason?: string;
}): string {
  const reason = input.reason?.trim();
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<xmlszamlast xmlns="http://www.szamlazz.hu/xmlszamlast" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
    'xsi:schemaLocation="http://www.szamlazz.hu/xmlszamlast https://www.szamlazz.hu/szamla/docs/xsds/agentst/xmlszamlast.xsd">' +
    "<beallitasok>" +
    tag("szamlaagentkulcs", input.agentKey) +
    tag("eszamla", input.electronic) +
    tag("szamlaLetoltes", true) +
    tag("valaszVerzio", 2) +
    "</beallitasok>" +
    "<fejlec>" +
    tag("szamlaszam", input.invoiceNumber) +
    tag("keltDatum", input.issueDate) +
    (reason ? tag("megjegyzes", reason) : "") +
    tag("tipus", "SS") +
    "</fejlec>" +
    "</xmlszamlast>"
  );
}

/**
 * EGY MEGLÉVŐ SZÁMLA PDF-JE (Számla Agent, `xmlszamlapdf`; hétfői lista N1,
 * Balázs 2026-10-09). ELSŐDLEGES FORRÁS: a hivatalos XSD
 * (https://www.szamlazz.hu/szamla/docs/xsds/agentpdf/xmlszamlapdf.xsd,
 * letöltve 2026-10-12). A sorrend a sémáé (`sequence`): szamlaagentkulcs,
 * szamlaszam, valaszVerzio; a többi elem opcionális, és nem küldjük.
 *
 * `valaszVerzio=2`: a válasz `xmlszamlavalasz`, a `pdf` elemben base64-ben,
 * ugyanaz az alak, mint a számla-készítésé, tehát ugyanaz az elemző olvassa.
 * Ez csak OLVAS: a Számlázz.hu-ban semmit nem változtat.
 */
export function buildSzamlazzAgentPdfXml(input: {
  agentKey: string;
  invoiceNumber: string;
}): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<xmlszamlapdf xmlns="http://www.szamlazz.hu/xmlszamlapdf" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
    'xsi:schemaLocation="http://www.szamlazz.hu/xmlszamlapdf https://www.szamlazz.hu/szamla/docs/xsds/agentpdf/xmlszamlapdf.xsd">' +
    tag("szamlaagentkulcs", input.agentKey) +
    tag("szamlaszam", input.invoiceNumber) +
    tag("valaszVerzio", 2) +
    "</xmlszamlapdf>"
  );
}

/**
 * A JÓVÁÍRÁS RÖGZÍTÉSE egy általunk kiállított számlán (Számla Agent,
 * `xmlszamlakifiz`; acrobot 25989). ELSŐDLEGES FORRÁS: a hivatalos XSD
 * (https://www.szamlazz.hu/szamla/docs/xsds/agentkifiz/xmlszamlakifiz.xsd,
 * letöltve 2026-10-02) és a docs.szamlazz.hu/agent/credit_entry/{xml,response}
 * oldalak. A `beallitasok` sorrendje a sémáé: szamlaagentkulcs, szamlaszam,
 * additiv, valaszVerzio.
 *
 * AZ `additiv` MINDIG `true`: a `false` a számla ÖSSZES korábbi kifizetését
 * lecseréli a miénkre, tehát egy kézzel vagy banki párosítással rögzített
 * kifizetést csendben törölne. Ezért nem is paraméter.
 *
 * `valaszVerzio=2`: a válasz `xmlszamlavalasz`, ugyanaz az alak, mint a
 * számla-készítésé, a `kintlevoseg` (a még nyitott összeg) mezővel.
 */
export interface SzamlazzAgentPaymentInput {
  agentKey: string;
  invoiceNumber: string;
  /** Legfeljebb 5 (a séma `maxOccurs`). */
  payments: readonly {
    /** ÉÉÉÉ-HH-NN */
    date: string;
    title: string;
    /** Tizedes szöveg, pont elválasztóval. */
    amount: string;
    note?: string;
  }[];
}

export function buildSzamlazzAgentPaymentXml(
  input: SzamlazzAgentPaymentInput,
): string {
  if (input.payments.length < 1 || input.payments.length > 5)
    throw new Error("a jóváírás 1..5 kifizetést visz (xmlszamlakifiz.xsd)");
  const settings =
    tag("szamlaagentkulcs", input.agentKey) +
    tag("szamlaszam", input.invoiceNumber) +
    tag("additiv", true) +
    tag("valaszVerzio", 2);
  const payments = input.payments
    .map(
      (payment) =>
        "<kifizetes>" +
        tag("datum", payment.date) +
        tag("jogcim", payment.title) +
        tag("osszeg", payment.amount) +
        tag("leiras", payment.note) +
        "</kifizetes>",
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<xmlszamlakifiz xmlns="http://www.szamlazz.hu/xmlszamlakifiz" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
    'xsi:schemaLocation="http://www.szamlazz.hu/xmlszamlakifiz https://www.szamlazz.hu/szamla/docs/xsds/agentkifiz/xmlszamlakifiz.xsd">' +
    `<beallitasok>${settings}</beallitasok>${payments}</xmlszamlakifiz>`
  );
}

export const SZAMLAZZ_AGENT_XML_ERROR_CODES = [
  "SZAMLAZZ_AGENT_RESPONSE_INVALID",
] as const;
export type SzamlazzAgentXmlErrorCode =
  (typeof SZAMLAZZ_AGENT_XML_ERROR_CODES)[number];

export class SzamlazzAgentXmlError extends Error {
  constructor(
    readonly code: SzamlazzAgentXmlErrorCode,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "SzamlazzAgentXmlError";
  }
}

/**
 * A válasz -- lásd generating_invoice_response.txt "Successful/Unsuccessful
 * request" példáit és a hozzájuk tartozó XSD-t.
 *
 * `invoiceNumber` MINDIG hiányozhat: `elonezetpdf=true` mellett a doksi
 * szerint bizonylat nem készül, tehát számot sem kapunk -- a hívó ezt a
 * mezőt SOHA nem olvassa piszkozat-kéréshez (lásd
 * maintenance-invoice-draft.service.ts).
 */
export interface SzamlazzAgentResponse {
  successful: boolean;
  errorCode?: string;
  errorMessage?: string;
  invoiceNumber?: string;
  netTotal?: number;
  grossTotal?: number;
  customerAccountUrl?: string;
  /** A jóváírás után a még nyitott összeg (`kintlevoseg`). */
  outstanding?: number;
  /** A base64 `<pdf>` már bájtokra dekódolva. */
  pdf?: Buffer;
}

interface XmlNode {
  name: string;
  text: string;
  children: XmlNode[];
}

function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((item) => item.name === name);
}

function text(node: XmlNode, name: string): string | undefined {
  const value = child(node, name)?.text.trim();
  return value === undefined || value === "" ? undefined : value;
}

function num(node: XmlNode, name: string): number | undefined {
  const value = text(node, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * A válasz XML SAX-elemzése, a NAV `parseXml` mintájára
 * (nav-xml.util.ts) -- SZÁNDÉKOSAN KÜLÖN MÁSOLAT, nem megosztott import: a
 * három integráció (UNAS, NAV, Számlázz) hitelesítője és alacsony szintű
 * elemzője is külön él (lásd medusa-connection.types.ts doc-commentjét
 * ugyanerről az elvről), amíg valaki külön körben nem dönt a közös
 * szolgáltatásról.
 */
function parseXmlDocument(xml: string): XmlNode {
  const roots: XmlNode[] = [];
  const stack: XmlNode[] = [];
  const parser = new SaxesParser({ xmlns: false });
  parser.on("opentag", (tagInfo) => {
    const node: XmlNode = { name: tagInfo.name, text: "", children: [] };
    const parent = stack.at(-1);
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  });
  parser.on("text", (value) => {
    const current = stack.at(-1);
    if (current) current.text += value;
  });
  parser.on("cdata", (value) => {
    const current = stack.at(-1);
    if (current) current.text += value;
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  try {
    parser.write(xml).close();
  } catch (error) {
    throw new SzamlazzAgentXmlError(
      "SZAMLAZZ_AGENT_RESPONSE_INVALID",
      error instanceof Error ? error.message : undefined,
    );
  }
  if (roots.length !== 1 || roots[0]!.name !== "xmlszamlavalasz")
    throw new SzamlazzAgentXmlError("SZAMLAZZ_AGENT_RESPONSE_INVALID");
  return roots[0]!;
}

export function parseSzamlazzAgentXmlResponse(
  xml: string,
): SzamlazzAgentResponse {
  const root = parseXmlDocument(xml);
  const successfulText = text(root, "sikeres");
  if (successfulText === undefined)
    throw new SzamlazzAgentXmlError("SZAMLAZZ_AGENT_RESPONSE_INVALID");
  const successful = successfulText === "true";

  const pdfBase64 = text(root, "pdf");

  return {
    successful,
    errorCode: text(root, "hibakod"),
    errorMessage: text(root, "hibauzenet"),
    invoiceNumber: text(root, "szamlaszam"),
    netTotal: num(root, "szamlanetto"),
    grossTotal: num(root, "szamlabrutto"),
    customerAccountUrl: text(root, "vevoifiokurl"),
    outstanding: num(root, "kintlevoseg"),
    pdf: pdfBase64 === undefined ? undefined : Buffer.from(pdfBase64, "base64"),
  };
}
