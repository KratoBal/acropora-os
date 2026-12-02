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
 *      Balázs vagy Luca szándékosan küldte be számlának; az élő 130-ban 13 ilyen állt, valódi számla inkább, mint zaj). Szám nélkül a továbbított a kupacba megy, KIVÉVE ha a tárgya vagy a fájlneve számlára utal (acrobot 64670, `forwardedAsInvoice`).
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
  | "UNREADABLE"
  | "TEST_REDIRECT"
  | "ZERO_TOTAL"
  | "NOTICE";

export type SuggestionClass =
  { kind: "INVOICE" } | { kind: "NOT_INVOICE"; reason: NotInvoiceReason };

export interface ClassifiableDocument {
  fileName: string;
  subject: string | null;
  sender: string | null;
  /** A tartalom lenyomata, ha ismert: az azonos bájtú fájl biztosan másolat (`groupCopies`). */
  sha256?: string | null;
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
  supplierTaxNumber: string | null;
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
    supplierTaxNumber: text(r.supplierTaxNumber),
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
  /(?<!\p{L})([aá]sz[fF]|[aá]ltal[aá]nos\s+szerz[oő]d[eé]si|jogszab[aá]lyi|szavatoss[aá]gi|adatkezel[eé]si|adatv[eé]delmi|terms[\s-]+(?:(?:and|&)[\s-]+)?conditions|terms[\s-]+of[\s-]+(?:service|use|sale)|privacy\s+(?:policy|notice)|datenschutz|agb|conditions\s+g[eé]n[eé]rales)(?!\p{L})/iu;

/** AJÁNLAT: a tárgyban vagy a fájlnévben a szó (offer, quotation, árajánlat, Angebot, devis). Az élő 130-ban három ilyen állt (az ARKA „Offer 900000xx”, a „Re: Updated offer”). */
const OFFER =
  /(?<!\p{L})(offer|request\s+for\s+quotation|quotation|[aá]raj[aá]nlat|aj[aá]nlat|angebot|devis)(?!\p{L})/iu;

/**
 * ÉRTESÍTŐ, MUNKALAP, ŰRLAP (t-20261202-javasolt-67-atnezes, az élő 60 sorból 6): a GLS „Kompenzációs értesítő” levele (a dunning@
 * címről, számlaszámnak látszó partner-azonosítóval), az Atlas Copco „PO kérelem … munkaszám” levele (munkalap, megrendelést kér, nem
 * számláz), és a bank „Bankgarancia igénylése” űrlapja. A tárgyban vagy a fájlnévben.
 */
const NOTICE =
  /(?<!\p{L})(kompenz[aá]ci[oó]s\s+[eé]rtes[ií]t[oő]|po\s+k[eé]relem|bankgarancia|garancia\s+[aá]ltal[aá]nos\s*adatok)(?!\p{L})/iu;

/** NYUGTA: a fájlnév `Receipt-…` vagy `nyugta`. Egy nyugta számla is lehet, ezért csak a számlájához köthető, nem dobható el. */
const RECEIPT = /(?<!\p{L})(receipt|nyugta|quittung|re[cç]u)(?!\p{L})/iu;

export function isReceiptName(fileName: string | null | undefined): boolean {
  return RECEIPT.test(words(fileName));
}

/** A kupacba küldés oka, ha a fájlnév vagy a tárgy mondja, különben null: a tartalom-jelzés az olvashatóság előtt. */
function byName(document: ClassifiableDocument): NotInvoiceReason | null {
  if (testRedirect(document.subject)) return "TEST_REDIRECT";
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
  // a tárgy is (Modern Reef: „Payment Reminder – Order MR57993”): eddig csak a fájlnév mondhatta
  if (reminderFileName(document.fileName) || reminderFileName(document.subject))
    return "REMINDER";
  if (NOTICE.test(both)) return "NOTICE";
  return null;
}

/** A tárolt olvasat végösszege pontosan nulla (a `labelledTotal` nulla ága adja, ha egyetlen végösszeg-sor sem nem nulla). */
function zeroTotal(document: ClassifiableDocument): boolean {
  const { gross } = readingOf(document.textReading);
  return gross !== null && gross.trim() !== "" && Number(gross) === 0;
}

/**
 * A TESZT SZERVER TERÍTETT LEVELE (t-20261202-teritett-teszt-level, acrobot 64767, 64775): a teszt szerver minden kimenő levelét a
 * próbacímre teríti (`redirecting-mail.sender.ts`, `TICKET_MAIL_REDIRECT_TO`), és a tárgy elé `[eredeti: <címzettek>]` kerül. A próbacím
 * egy olyan postafiók, amit az éles begyűjtő is olvas: 2026-10-07-én két e2e-futás TESZT-2026 számlája így került a Javasolt számlák
 * listára. Ilyen tárgyú levél definíció szerint teszt, valódi szállítói számla soha; a „Nem számla” kupacba kerül, okkal, visszaállíthatóan.
 */
export function testRedirect(subject: string | null): boolean {
  return /^\s*\[eredeti:/iu.test(subject ?? "");
}

/** A számlára utaló szó (számla, szamlak, faktura, invoice, Rechnung), a szó elején és végén betűhatárral: a „számlázás” és a „szamlazo” nem ez. */
const INVOICE_WORD =
  /(?<!\p{L})(sz[aá]ml[aá][kitm]?|faktur[aá]k?|invoices?|rechnung(?:en)?)(?!\p{L})/iu;

/**
 * A SAJÁT TARTOMÁNYRÓL TOVÁBBÍTOTT, SZÁMLÁRA UTALÓ PDF (acrobot 64670): ha a feladó az `acropora.hu`, és a tárgy vagy a fájlnév számlát mond („Aquadecor számlák”, „faktura”,
 * „Re: Hiányzó számlák”), akkor Balázs vagy Luca szándékosan küldte be számlának, olvasható számlaszám nélkül is. A listán marad, a tartalom-jelzések (rendelés, díjbekérő, jogi,
 * ajánlat) után: azok előbb döntenek.
 */
function forwardedAsInvoice(document: ClassifiableDocument): boolean {
  return (
    senderDomain(document.sender) === "acroporahu" &&
    INVOICE_WORD.test(`${words(document.fileName)}\n${words(document.subject)}`)
  );
}

export function classifySuggestion(
  document: ClassifiableDocument,
): SuggestionClass {
  const reason = byName(document);
  if (reason) return { kind: "NOT_INVOICE", reason };
  // a nulla végösszegű számla (Google Payments ingyenes kvóta): valódi számla, de nincs mit párosítani, és Balázs elé sem kell
  if (zeroTotal(document)) return { kind: "NOT_INVOICE", reason: "ZERO_TOTAL" };
  if (forwardedAsInvoice(document)) return { kind: "INVOICE" };
  const { invoiceNumber, gross } = readingOf(document.textReading);
  if (!invoiceNumber || (!gross && !supplierKnown(document)))
    return { kind: "NOT_INVOICE", reason: "UNREADABLE" };
  return { kind: "INVOICE" };
}

/** A számlaszám betű- és elválasztó-független kulcsa (`YVTHZ1CF-0015` és `yvthz1cf 0015` ugyanaz). */
export function numberKey(value: string | null): string | null {
  return value
    ? value.toUpperCase().replace(/[^\p{L}\d]+/gu, "") || null
    : null;
}

/**
 * A KÖZÖS FELADÓ-TARTOMÁNYOK (barracuda, #3133): a saját tartományunk (a `balazs@` és az `info@` továbbítása) és a közös levelezők (gmail, freemail, ...) mögött sok szállító áll, tehát
 * a feladó tartománya nem azonosít szállítót. Ilyen tartománynál a másolat és a nyugta csak az összeg egyezésével köthető. A `senderDomain` betűkre-számjegyekre szűrt alakja.
 */
export const SHARED_DOMAINS = new Set([
  "acroporahu",
  "gmailcom",
  "googlemailcom",
  "freemailhu",
  "citromailhu",
  "outlookcom",
  "outlookhu",
  "hotmailcom",
  "yahoocom",
  "icloudcom",
  "indexhu",
  "t-onlinehu",
]);

/** Az összeg fillérre és pénznemmel, vagy null: összeg nélküli sor nem lehet MÁSIK sor másolata. */
function grossKey(value: ClassifiableDocument): string | null {
  const { gross, currency } = readingOf(value.textReading);
  if (gross === null || currency === null) return null;
  const cents = Math.round(Number(gross) * 100);
  return Number.isFinite(cents) && cents > 0
    ? `${cents}|${currency.toUpperCase()}`
    : null;
}

/**
 * A NYUGTA A SZÁMLÁJÁHOZ: a nyugták (`isReceiptName`), amiknek a száma egy másik, NEM nyugta dokumentuméval egyezik, a számla azonosítójával, ÉS ugyanattól a szállítótól jöttek:
 * ugyanaz a feladó-tartomány (barracuda, #3133: egy rossz számhoz kötött nyugta mellékletként eltűnne). Közös tartománynál (`SHARED_DOMAINS`) csak akkor, ha mindkettőnek van
 * összege, és az egyezik. Egy nyugta, aminek nincs ilyen párja, kimarad (önálló sor marad), és a nyugta, aminek a párja maga is nyugta, nem köt. Az egyezés a számlaszám betű- és
 * elválasztó-független alakján megy.
 */
export function receiptOwners(
  documents: readonly (ClassifiableDocument & { id: string })[],
): Map<string, string> {
  const mains = new Map<string, (ClassifiableDocument & { id: string })[]>();
  for (const document of documents) {
    if (isReceiptName(document.fileName)) continue;
    const number = numberKey(readingOf(document.textReading).invoiceNumber);
    if (number) mains.set(number, [...(mains.get(number) ?? []), document]);
  }
  const owners = new Map<string, string>();
  for (const receipt of documents) {
    if (!isReceiptName(receipt.fileName)) continue;
    const number = numberKey(readingOf(receipt.textReading).invoiceNumber);
    const domain = senderDomain(receipt.sender);
    if (!number || !domain) continue;
    const owner = (mains.get(number) ?? []).find((main) => {
      if (senderDomain(main.sender) !== domain) return false;
      if (!SHARED_DOMAINS.has(domain)) return true;
      const a = grossKey(receipt);
      return a !== null && a === grossKey(main);
    });
    if (owner) owners.set(receipt.id, owner.id);
  }
  return owners;
}

/**
 * EGY SZÁMLASZÁM EGY SOR (acrobot 64562), SZIGORÚ KULCCSAL (barracuda, #3133): a másolat döntéskor a főlappal megy (elfogadva a melléklete, elvetve a kupacba), ezért két KÜLÖNBÖZŐ
 * számlát nem szabad egy csoportba tenni. Két jel csoportosít:
 *   1. A TARTALOM LENYOMATA (`sha256`): az azonos bájtú fájl biztosan másolat, kulcs nélkül is.
 *   2. A KULCS: számlaszám ÉS fillérre az összeg pénznemmel ÉS a feladó-tartomány (ha ismert) ÉS a szállító adószáma (ha az olvasó adott): mind egyezik. Összeg nélküli sor
 *      nem lehet MÁSIK sor másolata (csak a lenyomat kötheti), a közös tartományról (`SHARED_DOMAINS`) érkezők közt is csak az összeg különbözteti meg a számlákat, ezért a kulcsban áll.
 * A főlap az, amelyiknek van összege, azon belül amelyik nem `(1)`-es másolat, azon belül a legutóbb érkezett; a többi a másolata. Nyugta nem csoportosul (az a számlájához
 * megy), szám nélküli sem (a lenyomaton kívül). Visszaad: főlap azonosító -> a másolatai.
 */
export function groupCopies(
  documents: readonly (ClassifiableDocument & {
    id: string;
    receivedAt: Date | null;
  })[],
): Map<string, string[]> {
  type Row = (typeof documents)[number];
  const copyMark = /\(\d+\)(?=\.[A-Za-z]+$)/;
  const better = (a: Row, b: Row) =>
    Number(grossKey(b) !== null) - Number(grossKey(a) !== null) ||
    Number(copyMark.test(a.fileName)) - Number(copyMark.test(b.fileName)) ||
    // the supplier's own mail is the row, a forward from a shared domain its copy
    Number(SHARED_DOMAINS.has(senderDomain(a.sender) ?? "")) -
      Number(SHARED_DOMAINS.has(senderDomain(b.sender) ?? "")) ||
    (b.receivedAt?.getTime() ?? 0) - (a.receivedAt?.getTime() ?? 0);
  const collapse = (
    groups: Map<string, Row[]>,
    into: Map<string, Row[]>,
  ): void => {
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const ordered = [...members].sort(better);
      const main = ordered[0]!;
      into.set(main.id, [...(into.get(main.id) ?? []), ...ordered.slice(1)]);
    }
  };
  const by = (rows: readonly Row[], key: (row: Row) => string | null) => {
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const k = key(row);
      if (k !== null) groups.set(k, [...(groups.get(k) ?? []), row]);
    }
    return groups;
  };
  // 1. azonos bájtú fájl: biztosan másolat
  const bySha = new Map<string, Row[]>();
  collapse(
    by(documents, (row) => (row.sha256 ? `sha:${row.sha256}` : null)),
    bySha,
  );
  const shaCopies = new Set(
    [...bySha.values()].flatMap((rows) => rows.map((row) => row.id)),
  );
  // 2. a kulcs, a lenyomat szerinti másolatok nélkül
  const rest = documents.filter(
    (row) => !shaCopies.has(row.id) && !isReceiptName(row.fileName),
  );
  const byKey = new Map<string, Row[]>();
  /*
    A KÖZÖS TARTOMÁNYRÓL TOVÁBBÍTOTT PÉLDÁNY AZ EREDETIHEZ (t-20261202-javasolt-67-atnezes, az élő lista: az A&C UV-Lampen 174074 az
    info@acropora.hu továbbításaként ÉS az invoice@uvlamp.de eredetijeként két sor volt, azonos számmal és 3 292 EUR-val). A kulcs eddig a
    feladó tartományát is tartalmazta, így a saját tartományról továbbított példány soha nem találkozott az eredetivel, pedig a közös
    tartomány (`SHARED_DOMAINS`) nem szállító. Most: a szám, az összeg és az adószám a csoport; azon belül a különböző NEM közös tartományok
    külön maradnak (két szállító), a közös tartományú sorok pedig a szállító csoportjához kerülnek, ha pontosan egy ilyen van (különben
    maguk között, mint eddig).
  */
  for (const members of by(rest, (row) => {
    const reading = readingOf(row.textReading);
    const number = numberKey(reading.invoiceNumber);
    const gross = grossKey(row);
    if (!number || gross === null) return null;
    return [number, gross, reading.supplierTaxNumber ?? ""].join("|");
  }).values()) {
    const domainOf = (row: Row) => senderDomain(row.sender) ?? "";
    const bySupplier = by(members, (row) =>
      SHARED_DOMAINS.has(domainOf(row)) ? null : domainOf(row),
    );
    const shared = members.filter((row) => SHARED_DOMAINS.has(domainOf(row)));
    const groups = [...bySupplier.values()];
    if (groups.length === 1) groups[0]!.push(...shared);
    else if (shared.length) groups.push(shared);
    collapse(new Map(groups.map((rows, at) => [String(at), rows])), byKey);
  }
  // a két jel találkozhat: a lenyomat-főlap egy kulcs-csoport másolata is lehet; a másolat-másolat a végső főlaphoz kerül
  const out = new Map<string, string[]>();
  for (const [main, copies] of [...byKey, ...bySha]) {
    out.set(main, [...(out.get(main) ?? []), ...copies.map((row) => row.id)]);
  }
  const copyOf = new Map<string, string>();
  for (const [main, ids] of out) for (const id of ids) copyOf.set(id, main);
  const rootOf = (id: string): string => {
    let at = id;
    for (let hops = 0; copyOf.has(at) && hops < 10; hops += 1)
      at = copyOf.get(at)!;
    return at;
  };
  const merged = new Map<string, string[]>();
  for (const [main, ids] of out)
    for (const id of [...ids]) {
      const root = rootOf(main);
      if (id === root) continue;
      merged.set(root, [...new Set([...(merged.get(root) ?? []), id])]);
    }
  // a főlap maga nem lehet másik főlap másolata
  for (const main of [...merged.keys()])
    if (copyOf.has(main)) merged.delete(main);
  return merged;
}
