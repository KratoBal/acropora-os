import { senderDomain } from "./invoice-corroboration.js";
import { otherDocumentFileName, reminderFileName } from "./invoice-text.js";

/**
 * MI KERÜL A JAVASOLT SZÁMLÁK LISTÁRA (Balázs 2026-12-02 09:38 UTC, Acropora OS szál, a Pénzügy > Hiányzó számlák > Javasolt számlák lapról: „ami ebben
 * a listában van az horror! ki és milyen elvek alapján rendezte ezeket ide?”; acrobot 64550, task t-20261202-javasolt-szamlak-szures). Eddig a
 * begyűjtés MINDENT a listára tett, aminek a fájlnevében, tárgyában vagy szövegében egy számla-szó állt (`looksLikeInvoice`): egy rendelés-visszaigazolás
 * (ORDERCONFIRMATION_*), egy díjbekérő, az ÁSZF és a nyugta a saját számlája mellett is odakerült, a VALÓDI számlák közé.
 *
 * A SZABÁLY, ez az egy tiszta függvény (a begyűjtés és az egyszeri átsorolás is ezt hívja):
 *   1. A listára csak az megy, aminek VAN számlaszáma ÉS (szállítója VAGY összege). Ez a számla olvasható. A SZÁLLÍTÓ: az olvasó `supplierName`-je, VAGY
 *      egy KÜLSŐ feladó (a mérés 2026-12-02: az élő 130 olvasatból egynek sincs `supplierName`-je, tehát csak az olvasóra építve a Kia Charge és a Google Cloud
 *      számla, amiknek csak a számlaszáma olvasható, kiesett volna). A SAJÁT tartományunkról továbbított PDF is számít, ha van számlaszáma (acrobot 64562:
 *      Balázs vagy Luca szándékosan küldte be számlának; az élő 130-ban 13 ilyen állt, valódi számla inkább, mint zaj). Szám nélkül a továbbított is a kupacba megy.
 *   2. Ami nem számla (rendelés-visszaigazolás, díjbekérő, jogi/ÁSZF, szerződés vagy ajánlat, fizetési emlékeztető) vagy olvashatatlan, az a „Nem számla” kupacba
 *      kerül, OKKAL: a tartalom megmarad, semmi nem törlődik, egy gombbal visszaállítható.
 *   3. A nyugta, aminek ugyanaz a száma, mint egy másik, nem nyugta dokumentumé, annak a számlának a melléklete (`receiptOwners`), nem külön sor.
 *
 * A sorrend számít: a tartalom-jelzés (mi ez a dokumentum) megelőzi az olvashatóságot, mert egy rendelés-visszaigazolásnak is lehet száma és összege.
 */

export type NotInvoiceReason =
  | "ORDER_CONFIRMATION"
  | "PROFORMA"
  | "LEGAL"
  | "OTHER_DOCUMENT"
  | "REMINDER"
  | "UNREADABLE";

export type SuggestionClass =
  { kind: "INVOICE" } | { kind: "NOT_INVOICE"; reason: NotInvoiceReason };

export interface ClassifiableDocument {
  fileName: string;
  subject: string | null;
  sender: string | null;
  /** A begyűjtés kind-ja (a szöveg alapján): PROFORMA, ha az olvasó díjbekérőnek látta. */
  kind: string | null;
  textReading: unknown;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** Az olvasó mezői, ha voltak (a `toSuggestion` ugyanezt olvassa). */
export function readingOf(textReading: unknown): {
  invoiceNumber: string | null;
  supplierName: string | null;
  gross: string | null;
  currency: string | null;
} {
  const r =
    textReading && typeof textReading === "object"
      ? (textReading as Record<string, unknown>)
      : {};
  const gross =
    typeof r.gross === "string" || typeof r.gross === "number"
      ? String(r.gross)
      : null;
  return {
    invoiceNumber: text(r.invoiceNumber),
    supplierName: text(r.supplierName),
    gross,
    currency: text(r.currency),
  };
}

/** Van-e szállítója: az olvasó neve, vagy a levél feladója (a saját tartományról továbbított is: ember küldte be számlának). */
export function supplierKnown(document: ClassifiableDocument): boolean {
  return (
    readingOf(document.textReading).supplierName !== null ||
    senderDomain(document.sender) !== null
  );
}

/** A név szavai: a fájlnév és a tárgy `_`, `.` és `-` jelei szóközök, az NFD ékezet NFC (a levelek fájlneve gyakran NFD). */
const words = (value: string | null | undefined): string =>
  (value ?? "")
    .normalize("NFC")
    .replace(/[_.]+/g, " ")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");

/** RENDELÉS-VISSZAIGAZOLÁS: a rendelés megérkezéséről szól, nem teljesítésről. A `ORDERCONFIRMATION_000138544.pdf` egy szóban áll. */
const ORDER_CONFIRMATION =
  /(?<!\p{L})(order[\s-]*confirmation|order[\s-]*acknowledg(?:e)?ment|bestelbevestiging|orderbevestiging|auftragsbest[aä]tigung|bestellbest[aä]tigung|confirmation\s+de\s+commande|rendel[eé]s\s*visszaigazol[aá]s|megrendel[eé]s\s*visszaigazol[aá]s|rendel[eé]s(?:i)?\s*visszaigazol[oó]|booking\s+confirmation|foglal[aá]s\s*visszaigazol[aá]s)(?!\p{L})/iu;

/** DÍJBEKÉRŐ: a szó, vagy a `PI-` fájlnév. Nem számla (a Hiányzó számlák „Csak díjbekérő” állapota). */
const PROFORMA =
  /(?<!\p{L})(d[ií]jbek[eé]r[oő]|el[oő]legbek[eé]r[oő]|proforma|pro\s*forma|facture\s+provisoire)(?!\p{L})|^[PР][IІ][-_ ]/iu;

/** JOGI TÁJÉKOZTATÓ: ÁSZF, szavatossági jogok, adatkezelés, felhasználási feltételek. */
const LEGAL =
  /(?<!\p{L})([aá]sz[fF]|[aá]ltal[aá]nos\s+szerz[oő]d[eé]si|jogszab[aá]lyi|szavatoss[aá]gi|adatkezel[eé]si|adatv[eé]delmi|terms\s+(?:and|&)\s+conditions|terms\s+of\s+(?:service|use|sale)|privacy\s+(?:policy|notice)|datenschutz|agb|conditions\s+g[eé]n[eé]rales)(?!\p{L})/iu;

/** AJÁNLAT: a tárgyban vagy a fájlnévben a szó (offer, quotation, árajánlat, Angebot, devis). Az élő 130-ban három ilyen állt (az ARKA „Offer 900000xx”, a „Re: Updated offer”). */
const OFFER =
  /(?<!\p{L})(offer|request\s+for\s+quotation|quotation|[aá]raj[aá]nlat|aj[aá]nlat|angebot|devis)(?!\p{L})/iu;

/** NYUGTA: a fájlnév `Receipt-…` vagy `nyugta`. Egy nyugta számla is lehet, ezért csak a számlájához köthető, nem dobható el. */
const RECEIPT = /(?<!\p{L})(receipt|nyugta|quittung|re[cç]u)(?!\p{L})/iu;

export function isReceiptName(fileName: string | null | undefined): boolean {
  return RECEIPT.test(words(fileName));
}

/** A kupacba küldés oka, ha a fájlnév vagy a tárgy mondja, különben null: a tartalom-jelzés az olvashatóság előtt. */
function byName(document: ClassifiableDocument): NotInvoiceReason | null {
  const name = words(document.fileName);
  const subject = words(document.subject);
  const both = `${name}\n${subject}`;
  if (ORDER_CONFIRMATION.test(both)) return "ORDER_CONFIRMATION";
  if (
    document.kind === "PROFORMA" ||
    PROFORMA.test(name) ||
    PROFORMA.test(subject)
  )
    return "PROFORMA";
  if (LEGAL.test(name)) return "LEGAL";
  if (otherDocumentFileName(document.fileName) || OFFER.test(both))
    return "OTHER_DOCUMENT";
  if (reminderFileName(document.fileName)) return "REMINDER";
  return null;
}

export function classifySuggestion(
  document: ClassifiableDocument,
): SuggestionClass {
  const reason = byName(document);
  if (reason) return { kind: "NOT_INVOICE", reason };
  const { invoiceNumber, gross } = readingOf(document.textReading);
  if (!invoiceNumber || (!gross && !supplierKnown(document)))
    return { kind: "NOT_INVOICE", reason: "UNREADABLE" };
  return { kind: "INVOICE" };
}

/**
 * A NYUGTA A SZÁMLÁJÁHOZ: a nyugták (`isReceiptName`), amiknek a száma egy másik, NEM nyugta dokumentuméval egyezik, a számla azonosítójával. Egy nyugta, aminek
 * nincs párja, kimarad (önálló sor marad), és a nyugta, aminek a párja maga is nyugta, nem köt. Az egyezés a számlaszám betű- és elválasztó-független alakján megy
 * (`YVTHZ1CF-0015` és `YVTHZ1CF 0015` ugyanaz).
 */
export function receiptOwners(
  documents: readonly (ClassifiableDocument & { id: string })[],
): Map<string, string> {
  const key = numberKey;
  const mains = new Map<string, string>();
  for (const document of documents) {
    if (isReceiptName(document.fileName)) continue;
    const number = key(readingOf(document.textReading).invoiceNumber);
    if (number && !mains.has(number)) mains.set(number, document.id);
  }
  const owners = new Map<string, string>();
  for (const document of documents) {
    if (!isReceiptName(document.fileName)) continue;
    const number = key(readingOf(document.textReading).invoiceNumber);
    const owner = number ? mains.get(number) : undefined;
    if (owner) owners.set(document.id, owner);
  }
  return owners;
}

/** A számlaszám betű- és elválasztó-független kulcsa (`YVTHZ1CF-0015` és `yvthz1cf 0015` ugyanaz). */
export function numberKey(value: string | null): string | null {
  return value
    ? value.toUpperCase().replace(/[^\p{L}\d]+/gu, "") || null
    : null;
}

/**
 * EGY SZÁMLASZÁM EGY SOR (acrobot 64562): ugyanaz a számla másik levélből, vagy `(1)` másolatként többször is állt a listán (az élő 130-ban 24 sor 10 számlaszám
 * volt). A csoport kulcsa a számlaszám ÉS a feladó tartománya (két szállító egy-egy `1`-es számlája nem másolat). A főlap az, amelyiknek van összege, azon belül
 * amelyik nem `(1)`-es másolat, azon belül a legutóbb érkezett; a többi a másolata. Nyugta nem csoportosul (az a számlájához megy), szám nélküli sem.
 * Visszaad: főlap azonosító -> a másolatai.
 */
export function groupCopies(
  documents: readonly (ClassifiableDocument & {
    id: string;
    receivedAt: Date | null;
  })[],
): Map<string, string[]> {
  const groups = new Map<string, (typeof documents)[number][]>();
  for (const document of documents) {
    if (isReceiptName(document.fileName)) continue;
    const number = numberKey(readingOf(document.textReading).invoiceNumber);
    if (!number) continue;
    const key = `${number}|${senderDomain(document.sender) ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), document]);
  }
  const copyMark = /\(\d+\)(?=\.[A-Za-z]+$)/;
  const out = new Map<string, string[]>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const ordered = [...members].sort(
      (a, b) =>
        Number(readingOf(b.textReading).gross !== null) -
          Number(readingOf(a.textReading).gross !== null) ||
        Number(copyMark.test(a.fileName)) - Number(copyMark.test(b.fileName)) ||
        (b.receivedAt?.getTime() ?? 0) - (a.receivedAt?.getTime() ?? 0),
    );
    out.set(
      ordered[0]!.id,
      ordered.slice(1).map((document) => document.id),
    );
  }
  return out;
}
