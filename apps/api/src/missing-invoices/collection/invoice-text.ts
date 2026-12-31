/**
 * EGY ISMERETLEN SZÁLLÍTÓ PDF-JÉNEK ÁLTALÁNOS OLVASÁSA (kártya 3e75c2f4).
 *
 * A szállítói illesztők (`supplier-invoice-import`) szállítónként olvasnak, és
 * mindent kivesznek. A begyűjtött PDF-ek nagy része viszont olyan szállítótól
 * jön, akinek nincs illesztője; ezekből csak annyi kell, amennyi a NAV-sorhoz
 * köti őket: a SZÁMLASZÁM és a szállító ADÓSZÁMA (a kulcs a párosításban:
 * `mergeSameInvoice`). A kelet és a bruttót a NAV-sor adja, amint a kettő
 * összeért.
 *
 * NINCS KALIBRÁLVA VALÓDI MINTÁN (2026-10-01): a címkék a magyar és az angol
 * számlák szokásos feliratai. A mérés a 31 augusztusi „Eredeti hiányzik”
 * NAV-sor ellen jön, az acrobot által kért mintán; addig a begyűjtés kapcsolója
 * KI marad.
 */
import { ACROPORA_COMPANY } from "@acropora/types";

export interface InvoiceTextReading {
  invoiceNumber: string | null;
  /** Honnan jött a szám; a mérés és a hibakeresés ebből látja, melyik szabály vitte. */
  numberFrom: "NAV" | "BANK" | "LABEL" | "FILE_NAME" | null;
  /** A szállító adószáma: az első, ami nem a miénk (magyar vagy EU-s alak). */
  supplierTaxNumber: string | null;
  /**
   * Amivel egy banki terhelés közleménye a számlára hivatkozik, ha az nem a
   * számla száma (például a rendelésé); a párosító 1. szabálya ezt is nézi.
   */
  bankReference?: string | null;
  /**
   * A kártyás fizetés, amihez a NAV nélküli számla illik (`cardPaymentMatch`):
   * az összeg és a deviza a terhelésé, a partner a terhelés partnerneve. A
   * párosító ebből tudja a dokumentum bruttóját és szállítóját.
   */
  cardPayment?: CardPaymentMatch | null;
  /**
   * A címkés végösszeg (`labelledTotal`), előjellel: a párosító ebből tudja a
   * NAV nélküli dokumentum bruttóját. A Számlázz.hu továbbítás is ide írja a
   * sajátját (`szamlazz-feeds.service.ts`).
   */
  gross?: string | null;
  currency?: string | null;
  /** csak a Számlázz.hu továbbítás írja; az általános olvasó nem nyeri ki */
  supplierName?: string;
  /**
   * Az eladó cégneve a szövegből (`withSellerName`), ha pontosan EGY cégnév áll benne a sajátunkon kívül. Csak a Javasolt
   * számlák lap mutatja, ha a `supplierName` üres; a párosító nem olvassa (t-20261202-javasolt-67-atnezes).
   */
  sellerName?: string;
}

/** Egy kártyás terhelés, amennyit a számla felismeréséhez kell. */
export interface CardDebit {
  /** a BankTransaction azonosítója: a párosító ehhez köti a dokumentumot */
  id: string;
  /** ÉÉÉÉ-HH-NN */
  bookingDate: string;
  counterpartyName: string;
  /** a könyvelt összeg, a bankszámla pénznemében */
  amount: string;
  currency: string;
  /** a közlemény eredeti devizás összege (`originalAmountOf`), ha van */
  original: { amount: string; currency: string } | null;
}

export interface CardPaymentMatch {
  /** a számla összege (több fizetésnél azok összege) */
  amount: string;
  currency: string;
  partner: string;
  /** a fizetés(ek) azonosítója: egy, vagy legfeljebb három (Kia Charge) */
  debitIds: string[];
}

export interface InvoiceTextHints {
  /**
   * A szállító (adószám szerint) NAV-ban ismert számlaszámai. Ha egyik a
   * szövegben áll, az a szám: ezt nem kitaláljuk, hanem megtaláljuk.
   */
  navNumbers?: (supplierTaxBase: string) => readonly string[];
  /** A fájl neve és a levél tárgya: a szám sokszor ott is áll. */
  fileName?: string;
  subject?: string | null;
}

/**
 * A SZÁMLA-SZÓ ÖNÁLLÓ SZÓKÉNT: a „bankszámlaszám” nem számla. A `\b` az
 * ékezetes betűt nem tartja betűnek, ezért saját határ áll itt. A holland „factuur”
 * (acrobot 64329, holland szállító, Oceansjewels) ugyanígy: a „factuuradres” nem számla.
 */
const INVOICE_WORD =
  /(?<!\p{L})(számla|szamla|e-számla|invoice|rechnung|facture|faktura|fattura|factura|factuur|díjbekérő|díjértesítő|díjértesítés)(?!\p{L})/iu;

/**
 * A SZÁMLASZÁM CÍMKÉI. A sorrend számít: a hosszabb, pontosabb címke áll
 * elöl, különben a „Számla” magában elvinné a „Számla sorszáma” sort.
 */
const NUMBER_LABELS = [
  "számla sorszáma",
  "számla száma",
  "számlaszám",
  "számla sorszám",
  "sorszám",
  "invoice number",
  "invoice no.",
  "invoice no",
  "invoice #",
  "rechnungsnummer",
  "rechnung nr.",
  "rechnung nr",
  // a 3DJake / niceshops rövidítése (2026-11-12): „Rech.-Nr. | R49010000026240667”
  "rech.-nr.",
  "rech. nr.",
  "numéro de facture",
  "facture n°",
];

/**
 * A „számlaszám” a magyarban a BANKSZÁMLA száma is (mérve 2026-10-01, az info@
 * augusztusi mintáján: a saját számláinkon a címke után a bankszámlánk állt).
 * Ez az alak ezért nem számlaszám.
 */
const BANK_ACCOUNT = /^\d{8}-\d{8}(-\d{8})?$/;

/**
 * UGYANEZ CSOPORTOKBA TÖRDELVE (Niceshops / 3DJake, 2026-11-12, mérve a két PDF-en a kód saját olvasójával): a lábléc
 * „Számlaszám: 1200 1008 0147 2511 0010 0004” alakban írja a 24 jegyű bankszámlát, és a „számlaszám” címke az első
 * négyest, az „1200”-at adta számlaszámnak; a két külön számla így egy dokumentummá vonódott össze. Négyes csoportok
 * (16 vagy 24 jegy) vagy nyolcasok (16 vagy 24 jegy), szóközzel: egy számla száma így nem néz ki.
 */
const GROUPED_BANK_ACCOUNT =
  /^(?:\d{4}(?:[ \u00a0]\d{4}){3}(?:(?:[ \u00a0]\d{4}){2})?|\d{8}[ \u00a0]\d{8}(?:[ \u00a0]\d{8})?)$/;

/**
 * IBAN: országkód, két ellenőrző számjegy, legalább 11 további jel (a
 * legrövidebb IBAN 15 jel). Mérve 2026-10-01, éles: a De Jong fizetési
 * emlékeztetőiben a szállító IBAN-ja (NL30RABO0322265428) minden De Jong
 * terhelés közleményében önálló szóként áll, ezért a banki hivatkozás
 * keresése az IBAN-t találta meg „számlaszámként”, és az emlékeztető minden
 * De Jong fizetéshez párosodott.
 */
const IBAN = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;

/** Bankszámlaszám (hazai vagy IBAN), ami soha nem számlaszám. */
export const looksLikeBankAccount = (value: string): boolean =>
  BANK_ACCOUNT.test(value) || IBAN.test(compactNumber(value));

/**
 * MAGYAR ADÓSZÁM, VAGY A MIÉNK BÁRMILYEN ALAKBAN: egy céget azonosít, nem egy
 * dokumentumot, tehát sem számlaszám, sem banki hivatkozás nem lehet (acrobot
 * 26158, UNAS díjbekérők: a banki ág a VEVŐ, vagyis a saját adószámunkat
 * vette számlaszámnak, mert egy terhelés közleménye is hordozta).
 */
export const looksLikeTaxNumber = (value: string): boolean => {
  const digits = value.replace(/^HU/i, "").replace(/\D/g, "");
  return (
    HU_TAX_NUMBER.test(value.trim()) ||
    ((digits.length === 8 || digits.length === 11) &&
      digits.slice(0, 8) === ACROPORA_COMPANY.taxNumberBase)
  );
};

/**
 * Egy számlaszám alakja: betűvel vagy számmal kezdődik, legalább 3 jel. Előtte
 * a `|` is állhat: a PDF-olvasó (`pdfTextLines`) így választja el a táblázat
 * celláit. Mérve 2026-10-04 a FleetCor számláin: a „Számla száma |
 * E0401352892” sorban a címke ezen akadt el, és a szám helyett a fájlnév
 * tartaléka vitte az ügyfél-azonosítót.
 */
const NUMBER_TOKEN = /^[#:.|\s]*([A-Za-z0-9][A-Za-z0-9\-/_.]{2,39})/;

/**
 * AZ ÜGYFÉL-AZONOSÍTÓ CÍMKÉI. Ami a szövegben ilyen címke után áll, az a MI
 * azonosítónk a szállítónál, nem a számla száma, akkor sem, ha a levél tárgya
 * vagy a fájlneve is hordozza (FleetCor: „ügyfélazonosítószám: HU00008659” a
 * tárgyban, „Ügyfélazonosító szám | HU00008659” a számlán, minden hónapban
 * ugyanaz).
 */
const CUSTOMER_ID_LABELS = [
  "ügyfélazonosító szám",
  "ügyfélazonosítószám",
  "ügyfélazonosító",
  "ügyfélszám",
  "vevőkód",
  "vevőazonosító",
  "customer number",
  "customer no",
  "customer id",
  "kundennummer",
];

/** A szövegben ügyfél-azonosítóként címkézett értékek, tömörített alakban. */
export function customerIds(lines: readonly string[]): Set<string> {
  const ids = new Set<string>();
  for (const label of CUSTOMER_ID_LABELS) {
    const value = labelledValue(lines, label);
    if (value) ids.add(compactNumber(value));
  }
  return ids;
}

/**
 * Magyar adószám (`12345678-1-12`), vagy EU-s közösségi adószám. Az EU-s alak
 * az országkód után CSAK számjegy (a francia és a holland saját alakjával): a
 * betűs változat a mintán BIC-kódot (`DRESDEFF510`) és szót (`CONFIRMATION`)
 * fogott.
 *
 * AZ ORSZÁGKÓD CSAK VALÓDI LEHET (acrobot 70349, murena mérése, task os-adoszam-orszagkod): a korábbi `[A-Z]{2}` bármely két
 * betűt elfogadott, így egy betű+jegy alakú számlaszám (Aquarioom `FA00009423`, Foxpost `FX01015386`, helyesbítő `HX...`,
 * jóváírás `GS...`) EU-s adószámnak látszott, és ha a szövegben az igazi adószám előtt állt, az lett a szállító adószáma. A lista:
 * az EU tagállamok áfa-előtagjai (a görög `EL`, nem `GR`), plusz `GB` és `XI` (az Egyesült Királyság és Észak-Írország). A
 * francia (`FR`), holland (`NL`) és osztrák (`ATU`) alaknak saját ága van. AMIT EZ NEM OLD MEG: egy valódi országkóddal kezdődő
 * számlaszám (előleg `EL2026000555`) továbbra is adószám-alakú; azt az ismert számlaszám őre kezeli (`taxIsKnownNumber`).
 */
const HU_TAX_NUMBER = /^\d{8}-\d-\d{2}$/;
const VAT_PREFIXES =
  "BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|HR|HU|IE|IT|LT|LU|LV|MT|PL|PT|RO|SE|SI|SK|GB|XI";
const TAX_NUMBER = new RegExp(
  `(?<![\\dA-Za-z])(\\d{8}-\\d-\\d{2}|FR[0-9A-Z]{2}\\d{9}|NL\\d{9}B\\d{2}|ATU\\d{8}|(?:${VAT_PREFIXES})\\d{8,12})(?![\\dA-Za-z])`,
  "g",
);

/** Egy dátum (`2026.05.05`, `2026/09/22`, `2026-10-01`): a kelte, nem a száma. */
const DATE_SHAPE = /^(?:19|20)\d{2}[./-]\d{1,2}[./-]\d{1,2}$/;

/**
 * AZ EGYBEÍRT DÁTUM (`20260729`), CSAK A FÁJLNÉVBEN (kártya 37b8643d, mérve
 * 2026-10-06 élesen, a száraz újraolvasásban): az `IMG_20260729_0002.pdf`
 * szkennelés `20260729` darabja számlaszámnak ment, mert a szövegben a kelte
 * (`2026.07.29`) tömörítve ugyanez. A címke utáni értékre NEM áll: ott egy
 * nyolcjegyű szám lehet valódi számlaszám is, a fájlnévben viszont a
 * szkennerek és a letöltők dátuma.
 */
const COMPACT_DATE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;

/**
 * A CÍMKE UTÁNI ÉRTÉK CSAK AKKOR SZÁMLASZÁM, ha nem egy cég és nem egy nap
 * azonosítója (kártya 096607af; élesen mérve 2026-10-06, 37 általános
 * olvasós rekordból ötnél: háromszor a SAJÁT adószámunk, kétszer egy dátum
 * állt a címke mellett, a díjbekérő vevő-cellájából és a kelte-cellából).
 * Ilyenkor a címke későbbi előfordulása vagy a fájlnév dönt.
 */
const usable = (value: string | undefined): string | null => {
  const cleaned = value?.replace(/[.]$/, "");
  return cleaned &&
    /\d/.test(cleaned) &&
    !BANK_ACCOUNT.test(cleaned) &&
    !looksLikeTaxNumber(cleaned) &&
    !DATE_SHAPE.test(cleaned)
    ? cleaned
    : null;
};

/**
 * A STRIPE-SZÁMLA SZÁMA HÁROM CELLÁBAN: `Invoice number | 20D3D94E | NUL | 0001` (a kötőjel NUL, kötőjel vagy gondolatjel cellaként
 * jön át). A teljes szám `20D3D94E-0001`; az előtag az ügyfél számla-előtagja, minden számlán ugyanaz. Eddig ez nem adott számot, és a
 * fájlnév-ág a `Invoice-20D3D94E-0001.pdf` darabjai közül az önálló szóként álló előtagot vette számnak: Balázs 2026-11-18-án két
 * OpenAI-számlát (-0001, -0002) töltött fel két tranzakcióhoz, mindkettő `20D3D94E` lett, azonos azonosság, és a rendszer duplának
 * mondta. Ugyanaz a megkötés, mint a külföldi számla olvasójának `hostedInvoiceNumber`-ében: 6-12 karakteres nagybetűs-számjegyes
 * előtag (legalább egy betűvel), üres/NUL/kötőjeles középső cella, 3-6 jegyű sorszám. Más alakot nem fűz össze.
 */
function hostedSplitNumber(prefix: string, after: string): string | null {
  // at least one letter: a 6-12 digit number, a cell and 3 digits would join silently (barracuda, #2681)
  if (!/^(?=.*[A-Z])[A-Z0-9]{6,12}$/.test(prefix)) return null;
  // the middle cell must HOLD the hyphen (a NUL, a hyphen or an en dash); an empty cell is a generic table column, not Stripe's
  const serial =
    /^\s*\|(?=[^|]*[\u0000\-\u2013])[\s\u0000-\u001f\-\u2013]*\|\s*(\d{3,6})\s*(?:\||$)/.exec(
      after,
    )?.[1];
  return serial ? `${prefix}-${serial}` : null;
}

/**
 * A CÍMKE UTÁNI ÉRTÉK, A CELLÁJÁVAL EGYÜTT MEGÍTÉLVE (2026-10-04, a `|` előtag
 * bekapcsolásakor az exchange 517 számlaszerű PDF-jén mérve):
 *
 *   - ha a cella szóközök nélkül bankszámlaszám, nem számlaszám (OTP: „Ellen-
 *     oldali számlaszám | 50453331 -10000843 -00000000”);
 *   - ha az értéket egy ÜRES cella követi, a PDF-olvasó egy értéket vágott
 *     szét (Stripe: „Invoice number | 53AEF736 |   | 256060”, a számla száma
 *     53AEF736-256060; a kötőjel helyén NUL karakter áll). A darab nem a szám: minden számlán ugyanaz az előtag
 *     állna, tehát két különböző számla egy számot kapna. Ilyenkor nincs
 *     címkézett érték, és a régi út (fájlnév) dönt.
 */
function cellValue(text: string): string | null {
  const match = NUMBER_TOKEN.exec(text);
  if (!match) return null;
  const after = text.slice(match[0].length);
  const hosted = hostedSplitNumber(match[1]!, after);
  if (hosted) return hosted;
  const raw = `${match[1]}${after.split("|")[0]}`.trim();
  const cell = raw.replace(/\s+/g, "");
  if (BANK_ACCOUNT.test(cell) || GROUPED_BANK_ACCOUNT.test(raw)) return null;
  // üres: szóköz vagy vezérlőjel (a Stripe-PDF kötőjele NUL-ként jön át)
  if (/^[^|]*\|[\s\u0000-\u001f]*\|/.test(after)) return null;
  return usable(match[1]);
}

/**
 * HIVATKOZÁS EGY MÁSIK SZÁMLÁRA, nem a dokumentum saját száma (kártya 37b8643d,
 * mérve 2026-10-06 élesen): a KS26/05898 módosító számlán „Eredeti számla
 * száma: KS26/05848” áll, és a „számla száma” címke ezt a SZÁMOT adta a
 * módosítónak. Mivel a KS26/05848 a NAV-ban is ott van, a módosító az eredeti
 * számlával vonódott össze, és a könyvelői csomag az eredeti helyett a
 * módosítót tette volna be. Az ilyen szó után álló címke nem a dokumentumé.
 */
const REFERENCE_BEFORE =
  /(eredeti|m[óo]dos[íi]tott|helyesb[íi]tett|sztorn[óo]zott|hivatkozott|korrig[áa]lt|kor[áa]bbi|el[őo]z[őo]|original|referenced|corrected|cancelled|previous|prior|earlier)(\s+havi)?(\s+(sz[áa]mla|invoice))?\s*$/iu;

/** A dokumentumban hivatkozott MÁS számlák számai (tömör alakban). */
export function referencedNumbers(lines: readonly string[]): Set<string> {
  const found = new Set<string>();
  const reference =
    /(eredeti|m[óo]dos[íi]tott|helyesb[íi]tett|sztorn[óo]zott|hivatkozott|korrig[áa]lt|kor[áa]bbi|el[őo]z[őo])(\s+havi)?\s+sz[áa]mla(\s+(sorsz[áa]ma|sz[áa]ma))?|(original|referenced|corrected|cancelled|previous|prior|earlier)\s+invoice(\s+(number|no\.?|#))?/giu;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const match of line.matchAll(reference)) {
      const rest = line.slice(match.index + match[0].length);
      const value =
        cellValue(rest) ?? (rest.trim() ? null : cellValue(lines[i + 1] ?? ""));
      if (value) found.add(compactNumber(value));
    }
  }
  return found;
}

/**
 * A CÍMKE SZAVAI KÖZÖTT A CELLA-ELVÁLASZTÓ IS ÁLLHAT (kártya 4bdac1e0, mérve 2026-12-22 az ECAMM-számlán a kód saját olvasójával):
 * a PDF-szöveg tokenjei „ | ”-vel kapcsolódnak, és az „Invoice # 964086” sor „... | Invoice | # | 964086” alakban jött, ezért az
 * „invoice #” címke szó szerinti keresése soha nem illeszkedett, és a szám a fájlnévből lett (`invoice_964086`). A címke szóközei
 * így szóközt VAGY elválasztót engednek; a szavak sorrendje és betűi ugyanazok.
 */
const labelPattern = (label: string): RegExp =>
  new RegExp(
    label
      .split(" ")
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(String.raw`(?:\s*\|\s*|\s+)`),
    "gu",
  );

function labelledValue(lines: readonly string[], label: string): string | null {
  const pattern = labelPattern(label);
  for (let i = 0; i < lines.length; i++) {
    const lower = lines[i]!.toLowerCase();
    // a címke önálló szó legyen: a „bankszámlaszám” nem „számlaszám”; és
    // nem egy hivatkozott MÁSIK számla címkéje („Eredeti számla száma”)
    const hit = [...lower.matchAll(pattern)].find(
      (m) =>
        !(m.index > 0 && /\p{L}/u.test(lower[m.index - 1]!)) &&
        // the same separator before the label too: „Previous | Invoice | # | 9” is a referenced number, not ours
        !REFERENCE_BEFORE.test(
          lower.slice(0, m.index).replace(/\s*\|\s*/g, " "),
        ),
    );
    if (!hit) continue;
    const rest = lines[i]!.slice(hit.index + hit[0].length);
    const sameLine = cellValue(rest);
    if (sameLine) return sameLine;
    // a címke alatti sorban áll az érték (táblázatos fejléc)
    const next = cellValue(lines[i + 1] ?? "");
    if (!rest.trim() && next) return next;
  }
  return null;
}

/** Betű és szám, minden más nélkül: a `KS26/09229` és a `KS2609229` így egy. */
export const compactNumber = (value: string): string =>
  value.toUpperCase().replace(/[^A-Z0-9]/g, "");

const taxBase = (tax: string): string =>
  tax.replace(/^HU/, "").replace(/\D/g, "").slice(0, 8);

/**
 * A SZÁMLA HIVATKOZÁSA EGY BANKI TERHELÉS KÖZLEMÉNYÉBEN. A külföldi szállító
 * számlája nincs a NAV-ban, tehát a NAV-kulcs soha nem viszi; a közlemény
 * viszont sokszor megnevezi. Mérve 2026-10-01, éles:
 *
 *   Amblard      „485,40 EUR F2602896 ...”    a számla száma (F2602896.PDF)
 *   Fauna Marin  „1.698,58 EUR 20144304 ...”  a RENDELÉS száma, ami a számlán
 *                                               „Auftragsnr.” alatt áll; a
 *                                               számla száma 40142365
 *
 * A jelöltek sorrendben: amit az olvasó számnak talált, a fájlnév és a tárgy
 * szavai (ha a PDF szövegében is állnak), végül a PDF szövegének szám-szavai.
 * Az első kettő a közlemény tömörített szövegében bárhol állhat, mint a
 * párosító 1. szabályánál. A harmadik szigorúbb, mert sok van belőle: csak
 * pont és vessző nélküli szó (az összeg és a dátum így kiesik), legalább 6
 * karakter és 5 számjegy, és a közleményben is ÖNÁLLÓ SZÓKÉNT kell állnia (egy
 * IBAN belseje nem találat).
 */
export function bankReference(
  lines: readonly string[],
  reading: InvoiceTextReading,
  hints: Pick<InvoiceTextHints, "fileName" | "subject">,
  narratives: readonly string[],
): string | null {
  const text = lines.join("\n");
  const compactText = compactNumber(text);
  const fromName = `${hints.fileName ?? ""} ${hints.subject ?? ""}`
    .split(/[^A-Za-z0-9/_-]+/)
    .map((token) => token.replace(/^[-_/]+|[-_/]+$/g, ""))
    .filter((token) => compactText.includes(compactNumber(token)));
  const compactNarratives = narratives.map(compactNumber);
  const loose = [reading.invoiceNumber, ...fromName]
    .filter((n): n is string => n !== null)
    .filter((n) => compactNumber(n).length >= 5 && /\d/.test(n))
    .filter((n) => !looksLikeBankAccount(n) && !looksLikeTaxNumber(n))
    .find((n) =>
      compactNarratives.some((narrative) =>
        narrative.includes(compactNumber(n)),
      ),
    );
  if (loose) return loose;
  const narrativeWords = new Set(
    narratives.flatMap((narrative) =>
      narrative.split(/\s+/).map(compactNumber),
    ),
  );
  return (
    text
      .split(/[\s|]+/)
      .filter((word) => /^[A-Za-z0-9/-]+$/.test(word))
      .filter(
        (word) =>
          compactNumber(word).length >= 6 &&
          (word.match(/\d/g) ?? []).length >= 5 &&
          !looksLikeBankAccount(word) &&
          !looksLikeTaxNumber(word),
      )
      .find((word) => narrativeWords.has(compactNumber(word))) ?? null
  );
}

/**
 * A BANKI HIVATKOZÁS AZ OLVASATBAN: a begyűjtés és a kézi feltöltés közös lépése
 * (kártya 847bca33). Ha az olvasó nem talált számot, a hivatkozás lesz a szám;
 * ha talált, a hivatkozás mellé kerül.
 *
 * AZ ÜGYFÉL-AZONOSÍTÓ BANKI HIVATKOZÁS LEHET, SZÁMLASZÁM NEM (FleetCor,
 * 2026-10-04: a terhelés közleménye a HU00008659 ügyfél-azonosítót hordozza, és
 * ez minden havi számlán ugyanaz).
 */
export function withBankReference(
  reading: InvoiceTextReading,
  lines: readonly string[],
  reference: string,
): InvoiceTextReading {
  return reading.invoiceNumber ||
    customerIds(lines).has(compactNumber(reference))
    ? { ...reading, bankReference: reference }
    : {
        ...reading,
        invoiceNumber: reference,
        numberFrom: "BANK",
        bankReference: reference,
      };
}

/**
 * A SAJÁT KIMENŐ SZÁMLÁNK: a szövegben a saját bankszámlánk áll (a kiállító
 * jele; #1315). A begyűjtés ezért nem tárolja (OWN_INVOICE), és a régebben
 * tárolt sorokat ugyanez a próba jelöli meg (`own-invoice-mark`).
 */
export function isOwnInvoiceText(
  text: string,
  ownAccounts: readonly string[],
): boolean {
  const digits = text.replace(/\D/g, "");
  return ownAccounts.some((account) => digits.includes(account));
}

/** An invoice word anywhere: what a file name or a letter's subject is asked (`looksLikeInvoice` is for the PDF's own text). */
export const hasInvoiceWord = (text: string): boolean =>
  INVOICE_WORD.test(text);

/**
 * AN INVOICE WORD, OR A TITLE THAT SAYS PROFORMA. "Díjbekérő" stands among the invoice words, the English and German "Proforma" does not: a PDF titled PROFORMA
 * with no separate "invoice" in it was dropped as NOT_INVOICE, and the paid debit stood on the missing invoices list without a trace instead of "Csak díjbekérő"
 * (acrobot 64304). The word counts only in the TITLE (the first lines), as in the proforma judgement: a "pro forma" deep in a contract or in the terms is no invoice.
 *
 * ONLY THE PDF'S OWN TEXT, never the letter's subject: on the live site the one letter titled "Proforma invoice" with nothing else stored of it carried a Dutch
 * offerte (measured 2026-12-31).
 */
export function looksLikeInvoice(text: string): boolean {
  if (hasInvoiceWord(text)) return true;
  return text
    .split("\n")
    .slice(0, REMINDER_TITLE_LINES)
    .some((line) => PROFORMA_WORD.test(line.normalize("NFC")));
}

/** Ennél kevesebb szöveges jel alatt a PDF-nek nincs szövegrétege (beszkennelt kép). */
const TEXT_LAYER_MIN_SIGNS = 30;

/**
 * A PDF-NEK NINCS SZÖVEGRÉTEGE (beszkennelt számla): a szöveg szinte üres. Ilyen
 * fájlról a tartalom nem mondja meg, hogy számla-e, ezért a gyűjtő a fájlnévre és
 * a levél tárgyára hagyatkozik (`looksLikeInvoice` ezekre). Mérve nincs: a
 * 30 jeles küszöb egy tipikus egyoldalas számla (több száz jel) és egy üres
 * oldal (0 jel) közé esik, a valódi beszkennelt mintán a következő mérés adja a
 * pontos értéket.
 */
export function hasNoTextLayer(lines: readonly string[]): boolean {
  return lines.join("").replace(/\s/g, "").length < TEXT_LAYER_MIN_SIGNS;
}

/**
 * DÍJBEKÉRŐ-E. A könyvelőnek nem számla (a Hiányzó számlák „Csak díjbekérő”
 * állapota), ezért a kind ennek alapján PROFORMA, ha illesztő nem olvasta.
 */
const PROFORMA_WORD =
  /(?<!\p{L})(díjbekérő|dijbekero|előlegbekérő|proforma|pro forma|pro-forma|facture provisoire)(?!\p{L})/iu;

/**
 * FIZETÉSI EMLÉKEZTETŐ, FELSZÓLÍTÁS (acrobot 25664 és 25668, Balázs a De
 * Jong-számlákról): nem számla, de idézi a számla számát, ezért a NAV- vagy a
 * banki kulcs megtalálja. A levélben gyakran MELLETTE áll a számla PDF-je is
 * (De Jong: „Second reminder 11069-26007910.pdf” és „inv26007910.pdf”), tehát
 * nem a levelet, csak ezt a mellékletet kell kihagyni.
 *
 * A fájlnév, vagy a szöveg ELEJE (a cím). Mérve 2026-10-01 az exchange 627
 * olvasható PDF-jén: a 15 emlékeztető mind a fájlnévben, mind az első öt sorban
 * viseli a szót; a többi találat hosszú szöveg mélyén áll (egy adatkezelési
 * tájékoztató 195. sorában „Mahnung”, egy szerződés 398. sorában
 * „felszólítás”), és egyik sem számla.
 */
const REMINDER_WORD =
  /(?<!\p{L})(reminder|mahnung|zahlungserinnerung|zahlungsaufforderung|emlékeztető|emlekezteto|felszólítás|felszolitas|rappel|relance|herinnering|aanmaning|sollecito|upomínka|dunning)(?!\p{L})/iu;
const REMINDER_TITLE_LINES = 10;

/** A fájlnév fizetési emlékeztetőé (a már tárolt dokumentumoknál csak ez van kéznél). */
export function reminderFileName(fileName: string | null | undefined): boolean {
  return REMINDER_WORD.test((fileName ?? "").replace(/[_.-]+/g, " "));
}

/**
 * A FELADÓ CÍME FIZETÉSI EMLÉKEZTETŐÉ (kártya 67fb09ca): a GLS felszólítása `dunning@gls-hungary.com`-ról jön, `100031291_<nap>.pdf`
 * néven, a címében szó nélkül, és ugyanazt a számlaszámot olvassa ki, mint a számla. Csak a cím HELYI része (a `@` előtti) számít: egy
 * domain, ami a szót tartalmazza, nem mond semmit a levélről. A "Név <cím>" alak is.
 */
export function reminderSender(sender: string | null | undefined): boolean {
  const address = /<([^>]+)>/.exec(sender ?? "")?.[1] ?? sender ?? "";
  const local = address.includes("@")
    ? address.slice(0, address.indexOf("@"))
    : "";
  return REMINDER_WORD.test(local.replace(/[_.+-]+/g, " "));
}

/**
 * SZERZŐDÉS, AJÁNLAT, VÁMNYILATKOZAT (acrobot 25784, barracuda vak címkéi a Jev
 * levél-válogatás DEV-eltérésein): a gyűjtő ezeket számlaként tárolta, mert a
 * szövegükben a partner egy NAV-számlaszáma vagy egy banki hivatkozás is
 * állhat. Nem számlák, tehát a fizetéshez sem lehetnek jelöltek.
 *
 * A fájlnév, vagy a CÍM: az első 10 sor egyike, ami csak a megnevezésből és
 * esetleg egy azonosítóból áll („ADÁSVÉTELI SZERZŐDÉS”, „Árajánlat |
 * AJ26-U60-01170”). Egy számla „Ajánlat száma: …” sora nem cím, és nem zár ki.
 * Mérve 2026-10-01 a 435 tárolt dokumentumon: 10-et zár ki, mind a 10 szerződés,
 * ajánlat vagy vámnyilatkozat (4 vakon címkézve, 6 szövegből ellenőrizve),
 * számlát egyet sem. Mind a 10-et a fájlneve fogja meg; a cím a fájlnév nélküli
 * új levelekre való.
 */
const OTHER_DOCUMENT_KIND = String.raw`(?:adásvételi\s+|vállalkozási\s+|bérleti\s+)?(?:keret)?szerződés|megállapodás|árajánlat|ajánlat|quotation|angebot|devis|offerte|árunyilatkozat|vámáru-nyilatkozat`;
const OTHER_DOCUMENT_TITLE = new RegExp(
  String.raw`^[\s|:\-–]*(?:${OTHER_DOCUMENT_KIND})(?:[\s|#\-–]+[\p{Lu}\d][\p{L}\d/._-]*\d[\p{L}\d/._-]*)?[\s|\-–]*$`,
  "iu",
);
const OTHER_DOCUMENT_NAME =
  /(?<!\p{L})(szerződés|szerzodes|árajánlat|arajanlat|ajánlat|ajanlat|árunyilatkozat|arunyilatkozat|quotation|angebot|offerte)/iu;

/** A fájlnév szerződésé, ajánlaté vagy vámnyilatkozaté (a tárolt dokumentumnál csak ez van kéznél). */
export function otherDocumentFileName(
  fileName: string | null | undefined,
): boolean {
  // a levelek fájlneve gyakran NFD alakú (ő = o + ékezet), a minta NFC; a
  // „mycarAjanlat” alakban a szóhatár a nagybetű előtt van
  return OTHER_DOCUMENT_NAME.test(
    (fileName ?? "")
      .normalize("NFC")
      .replace(/[_.]+/g, " ")
      .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"),
  );
}

export function looksLikeOtherDocument(
  lines: readonly string[],
  fileName: string | null | undefined,
): boolean {
  return (
    otherDocumentFileName(fileName) ||
    lines
      .slice(0, REMINDER_TITLE_LINES)
      .some((line) => OTHER_DOCUMENT_TITLE.test(line.normalize("NFC")))
  );
}

export function looksLikeReminder(
  lines: readonly string[],
  fileName: string | null | undefined,
): boolean {
  return (
    reminderFileName(fileName) ||
    lines
      .slice(0, REMINDER_TITLE_LINES)
      .some((line) => REMINDER_WORD.test(line))
  );
}

/**
 * A DOKUMENTUM SAJÁT CÍME: egy cella, ami csak annyit mond, hogy számla.
 * „Bankszámla”, „Számla száma” nem az: a cella egésze a szó.
 */
const INVOICE_TITLE_CELL =
  /(?:^|\|)\s*(?:sz[áa]mla|invoice|rechnung|facture|factuur)\s*(?:\||$)/imu;

/**
 * DÍJBEKÉRŐ-E A DOKUMENTUM.
 *
 * ELŐBB A CÍM DÖNT: az első tíz sor közül az ELSŐ, ami fajtát mond. Ha abban
 * a díjbekérő szó áll, díjbekérő; ha egy cellája csak annyit mond, hogy
 * „Számla”, akkor SZÁMLA, akármi áll lejjebb. Mérve 2026-10-06 élesen
 * (acrobot 27064): az UNAS aláírt e-számláinak első sora „FIZETVE | Számla”,
 * a „Díjbekérő” csak a 12. sor egyik oszlopfejlécében áll (a kiegyenlített
 * díjbekérő száma), és a teljes szövegen futó szabály ezt díjbekérőnek vette.
 * Cím nélkül a régi szabály marad: a teljes szöveg dönt.
 */
export function looksLikeProforma(text: string): boolean {
  // az ELSŐ sor dönt, ami fajtát mond: egy tíz soros ablak egy rövid számlán a
  // „Díjbekérő” oszlopfejlécet is elérné, és az nem cím
  for (const raw of text.split("\n").slice(0, REMINDER_TITLE_LINES)) {
    const line = raw.normalize("NFC");
    if (PROFORMA_WORD.test(line)) return true;
    if (INVOICE_TITLE_CELL.test(line)) return false;
  }
  return PROFORMA_WORD.test(text);
}

/**
 * DÍJBEKÉRŐ A LEVÉL-BESOROLÓ ELŐTT (acrobot 25840). A Jev a díjbekérőt számlának
 * veheti: a HOLDOUT egyetlen hamis „bejövő számlája” egy CONTRACT/PROFORMA-INVOICE
 * fejlécű, `РI-` számú díjbekérő volt (0,83), és a DEV-en ugyanez a fajta állt
 * (0,74). A díjbekérő nem kerülhet számlaként a jelöltek közé, ezért ez a szűrő
 * a hívás ELŐTT dönt, determinisztikusan.
 *
 * A fájlnév (`PI-`, vagy a díjbekérő szó), vagy az első 10 sor (a díjbekérő szó,
 * vagy egy `PI-` szám; a `Р` cirill is lehet, a PDF így hozta). A teljes szöveg
 * NEM: egy számla, ami a korábbi díjbekérőjére hivatkozik, attól még számla.
 * Mérve 2026-10-01 az 1029 mért levélen: 35-öt fog meg, ebből 10 UNMATCHED; ott
 * a Jev kettőt mondott számlának, és mind a kettő díjbekérő volt. A teljes
 * szövegre egy vakon címkézett valódi számlát is elvett volna.
 */
const PROFORMA_NUMBER = /(?<![\p{L}\d])[PР][IІ]-[\p{L}\d]*\d/u;
const PROFORMA_FILE = /^[PР][IІ][-_ ]/iu;

export function looksLikeProformaLetter(
  lines: readonly string[],
  fileName: string | null | undefined,
): boolean {
  const name = (fileName ?? "").normalize("NFC");
  const title = lines
    .slice(0, REMINDER_TITLE_LINES)
    .map((line) => line.normalize("NFC"))
    .join("\n");
  return (
    PROFORMA_FILE.test(name) ||
    PROFORMA_WORD.test(name.replace(/[_.]+/g, " ")) ||
    PROFORMA_WORD.test(title) ||
    PROFORMA_NUMBER.test(title)
  );
}

/** A year and a month, or a month and a day: a piece of a date, never a number (`2026-07`, `07-31`). */
const PARTIAL_DATE =
  /^(?:(?:19|20)\d{2}-(?:0?[1-9]|1[0-2])|(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01]))$/;

/**
 * A hyphen-joined name's contiguous runs of parts, longest first, without the whole (it is tried as it is) and without a
 * piece of a date: `Szamla_2026-07-31.pdf` must not give `2026-07` when the text has a period of that month.
 */
function hyphenRuns(token: string): string[] {
  const parts = token.split("-").filter(Boolean);
  const runs: string[] = [];
  for (let size = parts.length - 1; size >= 1; size -= 1)
    for (let start = 0; start + size <= parts.length; start += 1)
      runs.push(parts.slice(start, start + size).join("-"));
  return runs.filter((run) => !PARTIAL_DATE.test(run));
}

export function readInvoiceText(
  lines: readonly string[],
  hints: InvoiceTextHints = {},
): InvoiceTextReading {
  const text = lines.join("\n");
  const ours = ACROPORA_COMPANY.taxNumberBase;
  /*
    A TELJES MAGYAR ALAK ELŐBB, AZ EU-S UTÁNA, nem a szöveg sorrendjében. Mérve
    2026-10-01, a balazs@ augusztusi mintáján: a FleetCor számláján egy
    ügyfél-azonosító (`HU0000865961148`) darabja előbb állt, mint a szállító
    `25103272-2-42` adószáma, és EU-s adószámnak látszott; a NAV-kulcs így
    elment a számla mellett.
  */
  // az ügyfél-azonosító EU-s adószámnak is látszhat (FleetCor: HU00008659 a
  // számla-áttekintésen, ahol a szállító adószáma nem is áll); az nem adószám
  const customers = customerIds(lines);
  const taxNumbers = [...text.matchAll(TAX_NUMBER)]
    .map((m) => m[1] as string)
    .filter((tax) => taxBase(tax) !== ours)
    .filter((tax) => !customers.has(compactNumber(tax)));
  const supplierTaxNumber =
    taxNumbers.find((tax) => HU_TAX_NUMBER.test(tax)) ?? taxNumbers[0] ?? null;
  const reading = (
    invoiceNumber: string | null,
    numberFrom: InvoiceTextReading["numberFrom"],
  ): InvoiceTextReading => ({ invoiceNumber, numberFrom, supplierTaxNumber });

  const compactText = compactNumber(text);
  let labelled: string | null = null;
  for (const label of NUMBER_LABELS) {
    labelled = labelledValue(lines, label);
    if (labelled) break;
  }
  // a hivatkozott MÁSIK számla (eredeti, módosított) száma nem a dokumentumé
  const referenced = referencedNumbers(lines);
  if (labelled && referenced.has(compactNumber(labelled))) labelled = null;
  if (supplierTaxNumber && hints.navNumbers) {
    const present = hints
      .navNumbers(taxBase(supplierTaxNumber))
      .filter(
        (number) =>
          compactNumber(number).length >= 4 &&
          compactText.includes(compactNumber(number)) &&
          !referenced.has(compactNumber(number)),
      );
    // ami egy másik, itt álló számnak csak a része, az nem önálló találat
    const whole = present.filter(
      (number) =>
        !present.some(
          (other) =>
            compactNumber(other).length > compactNumber(number).length &&
            compactNumber(other).includes(compactNumber(number)),
        ),
    );
    /*
      TÖBB NAV-SZÁM IS ÁLLHAT A SZÖVEGBEN (mérve 2026-10-01, egy MVM-számlán:
      a korábbi számlák listája a számla végén). Ezért a címke dönt, ha van:
      a címkézett számtól ELTÉRŐ NAV-szám nem találat, akkor sem, ha egyedül
      áll (a számla saját száma még nincs a NAV-ban, a hivatkozott régi igen).
      Címke nélkül a fájlnév vagy a tárgy dönt, végül az egyetlen találat.
    */
    const inName = compactNumber(
      `${hints.fileName ?? ""} ${hints.subject ?? ""}`,
    );
    const found = labelled
      ? whole.find((n) => compactNumber(n) === compactNumber(labelled!))
      : (whole.find((n) => inName.includes(compactNumber(n))) ??
        (whole.length === 1 ? whole[0] : undefined));
    if (found) return reading(found, "NAV");
  }
  if (labelled) return reading(labelled, "LABEL");
  /*
    AZ ALÁHÚZÁSSAL ÖSSZEFŰZÖTT NÉV DARABJAI IS JELÖLTEK, az egész UTÁN (mérve
    2026-10-06, `Rechnung_400055181585.pdf`): a szám a szövegben a „Nummer:”
    címke után áll, a fájlnév egész darabja (`RECHNUNG400055181585`) viszont
    nem, tehát az egészre szűrve nem volt találat. Az egész marad az első, mert
    egy szövegben is így álló `INV_20261` a számla saját alakja. A dátum soha
    nem a szám: egy `Szamla_2026-07-31.pdf` kelte a szövegben is ott áll.
  */
  /*
    A KÖTŐJELES NÉV DARAB-SOROZATAI IS JELÖLTEK (mérve 2026-10-30, két feltöltés:
    `Invoice-TT8G4RBM-0007.pdf`, `Invoice-OHCYTT2R-0013-2.pdf`; acrobot 39130).
    Az egész név a szövegben nem áll, a számla saját száma (`TT8G4RBM-0007`) igen;
    a `-2` egy második letöltés jele. A darab-sorozatok a leghosszabbtól jönnek,
    hogy a `TT8G4RBM-0007` megelőzze a `TT8G4RBM`-et. Ezekre SZIGORÚBB a feltétel:
    a szöveg egy egész szavával egyezzen, ne az összefűzött szöveg egy részével
    (ott a `OHCYTT2R-0013-2` a szám után álló `2026`-tal hamisan egyezne).
  */
  const words = new Set(
    lines.flatMap((line) =>
      line
        .split(/[\s|]+/)
        .map((word) => compactNumber(word))
        .filter(Boolean),
    ),
  );
  const candidates = `${hints.fileName ?? ""} ${hints.subject ?? ""}`
    .split(/[^A-Za-z0-9/_-]+/)
    .flatMap((token) =>
      token.includes("_") ? [token, ...token.split("_")] : [token],
    )
    .map((token) => token.replace(/^[-_/]+|[-_/]+$/g, ""))
    .flatMap((token) => [
      { token, whole: false },
      ...hyphenRuns(token).map((run) => ({ token: run, whole: true })),
    ]);
  const fromName = candidates.find(
    ({ token, whole }) =>
      token.length >= 5 &&
      /\d/.test(token) &&
      !DATE_SHAPE.test(token) &&
      !COMPACT_DATE.test(token) &&
      !BANK_ACCOUNT.test(token) &&
      !looksLikeTaxNumber(token) &&
      !customers.has(compactNumber(token)) &&
      (whole
        ? words.has(compactNumber(token))
        : compactText.includes(compactNumber(token))),
  )?.token;
  return fromName ? reading(fromName, "FILE_NAME") : reading(null, null);
}

/** Egy ismert bejövő számla (NAV-sor vagy a Számlázz.hu feed sora). */
export interface KnownInvoiceNumber {
  number: string;
  supplierTaxNumber: string;
}

/** Ennél rövidebb ismert szám nem azonosít egy számlát a szövegben (dátum, összeg). */
const KNOWN_NUMBER_MIN = 8;

/**
 * A RÖVID ISMERT SZÁM, HA A FÁJLNÉV VAGY A TÁRGY IS KIMONDJA (acrobot 35521,
 * J55388, Gumi-Profi Team Kft, 2026-10-22). Mérve élesen: a PDF szövegében a
 * szám ott áll (tömörített alakban), a szállító adószáma NINCS benne, a szám
 * hat jegyű: a NAV-ág adószám nélkül nem indul, a nyolc jegyű alsó határ pedig
 * kizárta. A levél fájlneve (`Számla J55388 - 2026-10-22.pdf`) és tárgya
 * (`Számla J55388 - 22.10.2026`) viszont ugyanazt a számot mondja.
 *
 * Három egyező jel kell, nem egy: a szám az ismert számok között van, a
 * szövegben önálló szó, ÉS a fájlnév vagy a tárgy önálló szava is. Az alsó
 * határ öt jel: ennél rövidebb szám egy összeg, egy irányítószám vagy egy
 * sorszám is lehet, és ott a fájlnév sem bizonyít semmit. A többi védelem
 * változatlan: csak egyetlen találat számít, és két szállító azonos száma nem
 * dönt.
 */
const KNOWN_NUMBER_SHORT_MIN = 5;

/** A levél fájlneve és tárgya: a rövid ismert számot ezek erősítik meg. */
export interface KnownNumberHints {
  fileName?: string | null;
  subject?: string | null;
}

/** A fájlnév és a tárgy önálló szavai, tömörítve (a `.pdf` vég és a dátum-alakú szó nélkül). */
function hintWords(hints: KnownNumberHints | undefined): Set<string> {
  const text = `${hints?.fileName ?? ""} ${hints?.subject ?? ""}`.replace(
    /\.pdf\b/gi,
    " ",
  );
  return new Set(
    text
      .split(/[\s|_,;()]+/)
      .map((word) => word.replace(/\.$/, ""))
      .filter((word) => !DATE_SHAPE.test(word))
      .map(compactNumber)
      .filter(Boolean),
  );
}

/**
 * AZ ISMERT SZÁM A SZÖVEGBEN, HA A SZÁLLÍTÓ ADÓSZÁMA NEM ÁLL BENNE (acrobot
 * 26885, Tisza 97 U26/03861-SZ). Mérve 2026-10-06, éles: a PDF szövegében a
 * számla száma ott áll (egy táblázat fejléce alatti sorban), a szállító
 * adószáma viszont NEM, csak a miénk. A NAV-ág ezért el sem indult (az a
 * szövegből vett adószámmal keres), és a begyűjtött PDF nem kötődött a
 * számlához, mert ahhoz a szám ÉS az adószám kell.
 *
 * Itt az ÖSSZES ismert bejövő számot nézzük, szállítótól függetlenül, de
 * szigorúbban, mint a NAV-ág: a számnak a szöveg egy SZAVA kell legyen
 * (vagy két szomszédos szava, ha a PDF kettévágta), nem egy tetszőleges
 * részlete, mert itt ezernyi számot vetünk össze, nem egy szállítóét. Legalább
 * nyolc jel, benne számjegy, és a szöveg dátum-alakú szavai nem számítanak. Csak egyetlen találat számít; két különböző
 * ismert szám egy szövegben (például egy hivatkozott korábbi számla) nem dönt.
 *
 * A HIVATKOZOTT SZÁM NEM A DOKUMENTUM SAJÁT SZÁMA (niceshops második dokumentuma, task os-hianyzo-szamlak-unpaid, 2026-11-12):
 * egy jóváírás, helyesbítés vagy egy „Bezug auf Rechnung …” sor a KORÁBBI, már ismert számlát nevezi meg, és ha a dokumentum saját
 * száma nem ismert, ez az egy ismert szám maradt a szövegben: az olvasat azt vette volna sajátjának. Egy ismert szám ezért csak
 * akkor lehet a saját szám, ha legalább egyszer NEM hivatkozási környezetben áll (`REFERENCE_MARKERS`: ugyanabban a sorban, vagy
 * a fölötte álló, kettősponttal végződő címke-sorban; a saját szám címkéje mellett a jel a dokumentum fajtáját mondja, nem hivatkozást,
 * kivéve az ERŐS hivatkozást: „eredeti számla”, „Bezug auf”, „zu Rechnung”, „helyesbített”). A KÉTÉRTELMŰSÉG: két különböző ismert szám nem
 * dönt, DE egy csak erős hivatkozásban álló szám nem számít bele (acrobot 48666): egy helyesbítő számla az eredetit mindig
 * megnevezi, és az is ismert. A gyenge jel („Hivatkozás:”) továbbra is kétértelművé tesz. A biztonságos irány a kimaradás: egy meg
 * nem kötött PDF egy embernél áll meg, egy rosszul kötött egy másik számla adatával megy tovább.
 */
export function knownNumberInText(
  lines: readonly string[],
  known: readonly KnownInvoiceNumber[],
  hints?: KnownNumberHints,
): KnownInvoiceNumber | null {
  const ours = ACROPORA_COMPANY.taxNumberBase;
  const named = hintWords(hints);
  // a dátum nem szám: egy 8 jegyű számlaszám a kelte számjegyeivel is egyezhet
  const words = lines.flatMap((line, index) =>
    line
      .split(/[\s|]+/)
      .filter((word) => !DATE_SHAPE.test(word.replace(/\.$/, "")))
      .map(compactNumber)
      .filter(Boolean)
      .map((word) => ({ word, line: index })),
  );
  // `present`: ami a kétértelműségbe számít: minden előfordulás, KIVÉVE ami csak ERŐS hivatkozásban áll (egy helyesbítő számla
  // „eredeti számla száma” sora nem teszi kétértelművé a saját számot, acrobot 48666); a gyenge jel („Hivatkozás:”) továbbra is számít.
  // `own`: ami legalább egyszer NEM hivatkozási sorban áll, csak ilyen lehet a dokumentum saját száma
  const present = new Set<string>();
  const own = new Set<string>();
  const add = (compact: string, ...lineIndexes: number[]) => {
    if (!lineIndexes.every((index) => strongReferenceLine(lines, index)))
      present.add(compact);
    if (!lineIndexes.every((index) => referenceLine(lines, index)))
      own.add(compact);
  };
  for (let i = 0; i < words.length; i++) {
    add(words[i]!.word, words[i]!.line);
    if (i + 1 < words.length)
      add(
        `${words[i]!.word}${words[i + 1]!.word}`,
        words[i]!.line,
        words[i + 1]!.line,
      );
  }
  const hits = new Map<string, KnownInvoiceNumber>();
  for (const candidate of known) {
    const compact = compactNumber(candidate.number);
    if (compact.length < KNOWN_NUMBER_SHORT_MIN || !/\d/.test(compact))
      continue;
    // a rövid számot a fájlnév vagy a tárgy is ki kell mondja
    if (compact.length < KNOWN_NUMBER_MIN && !named.has(compact)) continue;
    if (taxBase(candidate.supplierTaxNumber) === ours) continue;
    if (!present.has(compact)) continue;
    const seen = hits.get(compact);
    // ugyanaz a szám két szállítótól: nem dönthető el, kié
    if (
      seen &&
      taxBase(seen.supplierTaxNumber) !== taxBase(candidate.supplierTaxNumber)
    )
      hits.set(compact, { number: "", supplierTaxNumber: "" });
    else if (!seen) hits.set(compact, candidate);
  }
  const found = [...hits.values()];
  return found.length === 1 &&
    found[0]!.number &&
    own.has(compactNumber(found[0]!.number))
    ? found[0]!
    : null;
}

/**
 * A HIVATKOZÁS JELEI (kisbetűs részszövegként, nem `\b`-vel: a JS `\b` csak ASCII, és az ékezetes szó szélén hibázik). Német,
 * magyar és angol, a jóváírás, a helyesbítés, a sztornó és a „vonatkozó számla” alakjai. Egy sor hivatkozási, ha EGY jelet hord.
 */
const REFERENCE_MARKERS = [
  "bezug",
  "referenz",
  "zu rechnung",
  "zur rechnung",
  "gutschrift",
  "storno",
  "stornierung",
  "rechnungskorrektur",
  "korrektur",
  "hivatkoz",
  "helyesbít",
  "helyesbit",
  "sztornó",
  "sztorno",
  "jóváír",
  "jovair",
  "korrekció",
  "korrekcio",
  "eredeti számla",
  "eredeti szamla",
  "credit note",
  "original invoice",
  "related invoice",
  "corrected invoice",
  "with reference to",
];

/**
 * A SAJÁT SZÁM CÍMKÉJE (acrobot 48666, barracuda megjegyzése a #2458-on): egy helyesbítő számla vagy egy jóváírás SAJÁT száma
 * gyakran a címsorában áll („Helyesbítő számla sorszáma: …”, „Gutschrift Nr. …”). A jel ott a DOKUMENTUM FAJTÁJÁT mondja, nem
 * hivatkozást; a címke mellett ezért a sor nem hivatkozási.
 */
const OWN_NUMBER_LABELS = [
  "sorszám",
  "sorszam",
  "számlaszám",
  "szamlaszam",
  "nr.",
  "nr:",
  "nummer",
  "invoice number",
  "invoice no",
  "credit note number",
  "credit note no",
];

/**
 * AZ ERŐS HIVATKOZÁS: a címke mellett is hivatkozás marad („Az eredeti számla száma: …”, „Bezug auf Rechnung Nr. …”, „zu Rechnung
 * Nr. …”, „a helyesbített számla sorszáma: …”): ezek egy MÁSIK számla számát címkézik.
 */
const STRONG_REFERENCE_MARKERS = [
  // NOT the bare "eredeti": a Hungarian header says "Eredeti példány" on the document's OWN number line (barracuda, #2460)
  "eredeti számla",
  "eredeti szamla",
  // NOT the bare "bezug": "Bezugsquelle", "Bezugsnummer" are not references
  "bezug auf",
  "bezugnehmend",
  "in bezug",
  "zu rechnung",
  "zur rechnung",
  "helyesbített",
  "helyesbitett",
  "original invoice",
  "related invoice",
  "corrected invoice",
  "with reference to",
];

const lowered = (line: string) => line.toLocaleLowerCase("hu-HU");
const hasAny = (line: string, markers: readonly string[]) =>
  markers.some((marker) => lowered(line).includes(marker));

/** Egy sor hivatkozási: erős hivatkozás áll benne, VAGY hivatkozás-jel a saját szám címkéje nélkül. */
const isReferenceText = (line: string): boolean =>
  hasAny(line, STRONG_REFERENCE_MARKERS) ||
  (hasAny(line, REFERENCE_MARKERS) && !hasAny(line, OWN_NUMBER_LABELS));

/** A sor hivatkozási: maga az, vagy a fölötte álló, kettősponttal végződő címke-sor az („Bezug auf Rechnung:”). */
function referenceLine(lines: readonly string[], index: number): boolean {
  if (isReferenceText(lines[index] ?? "")) return true;
  const above = (lines[index - 1] ?? "").trim();
  return above.endsWith(":") && isReferenceText(above);
}

/** Ugyanez csak az ERŐS hivatkozásra: egy ilyen sor száma egy másik számláé, és nem teszi kétértelművé a dokumentum saját számát. */
function strongReferenceLine(lines: readonly string[], index: number): boolean {
  if (hasAny(lines[index] ?? "", STRONG_REFERENCE_MARKERS)) return true;
  const above = (lines[index - 1] ?? "").trim();
  return above.endsWith(":") && hasAny(above, STRONG_REFERENCE_MARKERS);
}

/**
 * Az olvasat kiegészítése az ismert számmal, ha a szöveg nem adott szállítói
 * adószámot. A címkézett, ELTÉRŐ szám nyer (a NAV-ág szabálya szerint): ott a
 * szövegben álló ismert szám egy hivatkozott másik számla.
 */
export function withKnownNumber(
  reading: InvoiceTextReading,
  lines: readonly string[],
  known: readonly KnownInvoiceNumber[],
  hints?: KnownNumberHints,
): InvoiceTextReading {
  /*
    AZ ADÓSZÁMNAK OLVASOTT ÉRTÉK EGY ISMERT SZÁMLASZÁM IS LEHET (acrobot 57891, 57900; a GLS: a számlaszáma `HU00956903`, HU + 8
    jegy, ami egy EU-s adószám alakja is). Ha az olvasat "adószáma" egy ismert számlaszám (NAV, feed, beszerzés), akkor az a
    dokumentum SZÁMA, nem a szállító adószáma: az olvasat nem marad meg, hanem az ismert szám és annak a sornak a szállítója dönt.
    A valódi EU-s adószám (ami nem ismert számlaszám) továbbra is az olvasaté marad.
  */
  const taxIsKnownNumber =
    Boolean(reading.supplierTaxNumber) &&
    known.some(
      (candidate) =>
        compactNumber(candidate.number) ===
        compactNumber(reading.supplierTaxNumber!),
    );
  if (reading.supplierTaxNumber && !taxIsKnownNumber) return reading;
  const hit = knownNumberInText(lines, known, hints);
  if (!hit) return reading;
  if (
    reading.numberFrom === "LABEL" &&
    compactNumber(reading.invoiceNumber ?? "") !== compactNumber(hit.number)
  )
    return reading;
  return {
    ...reading,
    invoiceNumber: hit.number,
    numberFrom: "NAV",
    supplierTaxNumber: hit.supplierTaxNumber,
  };
}

/**
 * A NAV NÉLKÜLI SZÁMLA ÉS A KÁRTYÁS FIZETÉS (acrobot 25666 és 25673, Balázs a
 * Hetznerről): a külföldi előfizetés számlája nincs a NAV-ban, és a kártyás
 * közlemény nem nevezi meg (`2026.09.06 ... HETZNER ONLINE GMBH 46,640EUR`).
 * A számla akkor tartozik egy fizetéshez, ha
 *
 *   - a fizetés partnernevének jellemző szava (az első legalább négybetűs,
 *     nem a mi nevünk) önálló szóként áll a szövegben, ÉS
 *   - a fizetés összege (a devizás eredeti, vagy a könyvelt forint) pénzösszegként
 *     áll a szövegben,
 *
 * és ez PONTOSAN EGY fizetésre igaz. Nem a végösszeget olvassuk ki (az
 * általános olvasó azt nem tudja, és a formák túl sokfélék), hanem azt nézzük,
 * hogy a fizetés összege szerepel-e. Mérve 2026-10-01 az exchange PDF-jein:
 * lásd a PR leírását.
 */
const OWN_NAME = /^acropora/;

/*
  AZ ELADÓ CÉGNEVE A SZÖVEGBŐL (t-20261202-javasolt-67-atnezes; mérve 13 élő, a saját tartományról továbbított számlán: 11-ből
  pontosan egy, helyes név jön, a kettő üres: egy szöveg nélküli szkennelés és egy név nélküli „S.A.”). A Javasolt számlák lapján a
  továbbított soroknál eddig semmi nem mondta meg, ki a szállító (a feladó a saját címünk, a Supplier tábla 16 sora nem fedi őket).
  Cellánként (`|`) keres: a jogi forma a név után (EPODEX GmbH, Schutznetze24 GmbH, XL Commerce Europe B.V., „KOM-ÉP Forgács” Kft.)
  vagy előtte (DOO AQUADECOR BACKGROUNDS); a saját nevünk, és a cégjegyzék-, tőke- és banksorok kimaradnak. Csak ha a különböző
  nevek (kis- és nagybetűtől függetlenül) EGYET adnak ki; két cég (pl. egy szállítmányozó) mellett nem dönt.
*/
const SELLER_SUFFIX = String.raw`(?:GmbH(?:\s*&\s*Co\.?\s*KG)?|Kft\.?|Zrt\.?|Nyrt\.?|Bt\.?|AG|S\.A\.S?\.?|SARL|S\.r\.l\.|SRL|B\.V\.?|N\.V\.?|d\.o\.o\.|Ltd\.?|Limited|LLC|Inc\.?|sp\.\s*z\s*o\.o\.|s\.r\.o\.|ApS|Oy)`;
// a szó nagybetűvel vagy számmal kezdődik, vagy kisbetűvel, ha nagybetű is van benne (vidaXL Commerce Europe B.V., eBay)
const SELLER_WORD = String.raw`[„“”"']?(?:[\p{Lu}0-9]|\p{Ll}+\p{Lu})[\p{L}\p{N}&.\-]*[„“”"']?`;
const SELLER_AFTER = new RegExp(
  String.raw`(?<![\p{L}\p{N}])((?:${SELLER_WORD}\s+){1,4}${SELLER_SUFFIX})(?![\p{L}\p{N}])`,
  "gu",
);
const SELLER_BEFORE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])((?:DOO|SIA|UAB|OOO)\s+(?:\p{Lu}[\p{L}\p{N}&.\-]*\s*){1,4})`,
  "gu",
);
const NOT_SELLER = /acropora|capital|court|register|gericht|bank/iu;

export function sellerName(lines: readonly string[]): string | null {
  const names = new Map<string, string>();
  for (const line of lines)
    for (const cell of line.normalize("NFC").split("|")) {
      // whose address it is, not who sells (Tesla Hrvatska d.o.o., c/o a law firm)
      if (/^\s*c\/o(?![\p{L}])/iu.test(cell)) continue;
      for (const rx of [SELLER_AFTER, SELLER_BEFORE])
        for (const m of cell.matchAll(rx)) {
          const name = m[1]!
            .replace(/[„“”"']/gu, "")
            .replace(/\s+/gu, " ")
            .replace(/[,\s]+$/gu, "")
            .trim();
          if (NOT_SELLER.test(name)) continue;
          const key = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
          if (key && !names.has(key)) names.set(key, name);
        }
    }
  return names.size === 1 ? [...names.values()][0]! : null;
}

/** Az eladó neve az olvasatba, ha a szöveg egyértelműen megnevezi, és nincs még szállítónév (a Számlázz.hu-é erősebb). */
export function withSellerName(
  reading: InvoiceTextReading,
  lines: readonly string[],
): InvoiceTextReading {
  if (reading.supplierName || reading.sellerName) return reading;
  const name = sellerName(lines);
  return name ? { ...reading, sellerName: name } : reading;
}

/** A szöveg pénzösszeg-alakú számai, értékként (két tizedesre kerekítve, centben). */
export function moneyValues(text: string): Set<number> {
  const values = new Set<number>();
  const token =
    /(?<![\d.,])(\d{1,3}(?:[ \u00a0.,]\d{3})+(?:[.,]\d{1,4})?|\d+(?:[.,]\d{1,4})?)(?![\d])/g;
  for (const match of text.matchAll(token)) {
    const raw = match[1]!.replace(/[ \u00a0]/g, "");
    // az utolsó elválasztó tizedesjel, ha nem pontosan három jegy követi
    const last = Math.max(raw.lastIndexOf("."), raw.lastIndexOf(","));
    const decimals = last >= 0 ? raw.length - last - 1 : 0;
    const normalized =
      last >= 0 && decimals !== 3
        ? `${raw.slice(0, last).replace(/[.,]/g, "")}.${raw.slice(last + 1)}`
        : raw.replace(/[.,]/g, "");
    const value = Number(normalized);
    if (Number.isFinite(value)) values.add(Math.round(value * 100));
  }
  return values;
}

/** A pénzösszeg a sorban: a szám és a pénznem jele UGYANABBAN a sorban, egymás mellett. */
const CURRENCY = String.raw`HUF|Ft\.?|EUR|€|USD|\$|GBP|£`;
const AMOUNT = String.raw`\d{1,3}(?:[ \u00a0.,]\d{3})+(?:[.,]\d{1,4})?|\d+(?:[.,]\d{1,4})?`;
const MONEY = new RegExp(
  String.raw`(?:(${CURRENCY})[ \t\u00a0]*(${AMOUNT})(?![\d])|(?<![\d.,])(${AMOUNT})[ \t\u00a0]*(${CURRENCY}))`,
  "gu",
);
const CURRENCY_CODE: Record<string, string> = {
  "€": "EUR",
  Ft: "HUF",
  "Ft.": "HUF",
  $: "USD",
  "£": "GBP",
};

export function amountValue(raw: string): number {
  const compact = raw.replace(/[ \u00a0]/g, "");
  const last = Math.max(compact.lastIndexOf("."), compact.lastIndexOf(","));
  const decimals = last >= 0 ? compact.length - last - 1 : 0;
  return Number(
    last >= 0 && decimals !== 3
      ? `${compact.slice(0, last).replace(/[.,]/g, "")}.${compact.slice(last + 1)}`
      : compact.replace(/[.,]/g, ""),
  );
}

/**
 * A SZÁMLA VÉGÖSSZEGE: a legnagyobb, pénznemmel jelölt összeg (acrobot 25691:
 * a végösszeg soha nem kisebb egy tételnél). Pénznem nélküli szám nem számít:
 * a Kia Charge számláján a „34,625 kWh” nagyobb lenne a végösszegnél.
 */
export function largestMoney(
  text: string,
): { cents: number; currency: string } | null {
  let best: { cents: number; currency: string } | null = null;
  for (const m of text.matchAll(MONEY)) {
    const symbol = (m[1] ?? m[4])!;
    const cents = Math.round(amountValue((m[2] ?? m[3])!) * 100);
    if (Number.isFinite(cents) && (!best || cents > best.cents))
      best = { cents, currency: CURRENCY_CODE[symbol] ?? symbol };
  }
  return best;
}

/*
  A CÍMKÉS VÉGÖSSZEG (kártya 37b8643d, mérve 2026-10-06 élesen, a NAV-val
  összevont 249 dokumentumon, ahol a NAV bruttója a helyes válasz): 118 helyes,
  15 nem döntött (több különböző címkés érték), 109-ben nincs címke, 7 eltér.
  Az eltérő hétből öt a „Fizetendő” kerekítése (legfeljebb 2 Ft: a fizetendő
  összeg, nem a bruttó), kettő pedig egy MÓDOSÍTÓ számla, amit az olvasó rossz
  NAV-sorral vont össze (a `REFERENCE_BEFORE` javítja): ott a címkés összeg volt
  a helyes. Ezért: az előjel marad (a módosító negatív), több különböző érték
  esetén nem döntünk, és pénznem nélkül sem (a HUF alapérték devizás számlán
  hamis bruttót adna).
*/
/*
  ÚJ CÍMKÉK A JAVASOLT SZÁMLÁK „AZ ÖSSZEG NEM OLVASHATÓ” SORAIBÓL (task t-20261202-osszeg-nem-olvashato; Balázs 2026-12-02,
  mérve élesen 16 dokumentum szövegén, acrobot 64743): a Kia Charge és az EPODEX „Teljes (bruttó) összeg”, az IONITY „Total
  invoice amount”, a Tessie „Esedékes összeg” (számla) és „Kifizetett összeg” (nyugta, a Budapest Airport parkolása is),
  egy Stripe-nyugta „Amount paid”, a Waterro „Total with discount” (a csupasz „Total :” ott a kedvezmény ELŐTTI összeg), a
  Schutznetze „Total, no tax” (a „Subtotal, no tax” nem az: előtte betű nem állhat). A három magyar címke után betű nem
  állhat (t-20261202-nulla-osszegu-szamla): a Google-számla mondata, „…az esedékes összeget…”, különben címke lett, és a
  következő sor első száma („1.”) végösszegnek látszott.
*/
const TOTAL_LABEL =
  /(v[ée]g[öo]sszeg|fizetend[őo]|brutt[óo]\s+[öo]sszesen|[öo]sszesen\s+fizetend[őo]|sz[áa]mla\s+[öo]sszege|teljes\s+(?:brutt[óo]\s+)?[öo]sszeg(?!\p{L})|esed[ée]kes\s+[öo]sszeg(?!\p{L})|kifizetett\s+[öo]sszeg(?!\p{L})|total\s+(amount|due|to\s+pay)|total\s+invoice\s+amount|total\s+with\s+discount|(?<!\p{L})total,\s*no\s+tax|amount\s+due|amount\s+paid|grand\s+total|invoice\s+total|gesamtbetrag|rechnungsbetrag|endbetrag|zu\s+zahlen|totale\s+(fattura|da\s+pagare)|montant\s+total)/iu;
/*
  A CSUPASZ „TOTAL” A SOR ELEJÉN (Hetzner, kártya f7ece26b; mérve a 2026-08-05 és 2026-09-05 számlán): az összesítő sor
  „Total | € nettó | € ÁFA | € bruttó”, és a sor utolsó értéke a bruttó. Csak a sor elején, és csak ha utána elválasztó,
  pénznem, szám vagy semmi áll: a „Total (excl. VAT)”, a „Total VAT” és a „Total net” így nem címke.

  CSAK TARTALÉK, HA NINCS MÁS CÍMKE (murena mérése, #2486): egy „Total exc. VAT / Total VAT / Total” táblázatú kiállító
  szövegrétege több „Total | <összeg>” sort ad (a nettót, az ÁFA-t és a bruttót külön), és ezek a már jól olvasott
  címkés bruttó mellé eltérő értékeket tettek: a döntetlen két helyes bruttót ürített ki. Ezért a csupasz „Total”
  sorokat csak akkor nézzük, ha a fenti címkék közül egy sem adott értéket.
*/
// a pénznem zárójelben is állhat („Total (€)”, „Total (RSD)”, DOO Aquadecor), de csak pénznem: a „Total (net)” nem címke.
// A MAGYAR TÁBLÁZAT „ÖSSZESEN” SORA ugyanez (vidaXL, Murexin; t-20261202-osszeg-nem-olvashato, acrobot 64767): „Összesen | nettó |
// áfa | bruttó”, a sor utolsó értéke a bruttó, és ugyanúgy csak tartalék, ha más címke nem adott értéket
const BARE_TOTAL_LABEL =
  /^\s*(?:total|[öo]sszesen)(?=\s*(?:[|:€$£\d]|(?:HUF|EUR|USD|GBP|Ft)(?!\p{L})|\(\s*(?:[€$£]|HUF|EUR|USD|GBP|Ft|RSD|CHF|PLN|CZK|RON)\s*\)|$))/iu;
const SIGNED_AMOUNT =
  /(?<![\d.,])([-\u2212]\s?)?(\d{1,3}(?:[ \u00a0.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?!\d)/gu;
// a kód nem lehet egy szó része (az „EUROPA” nem euró): előtte, utána nem állhat betű
const TOTAL_CURRENCY = /(?<!\p{L})(HUF|Ft\.?|EUR|USD|GBP)(?!\p{L})|([€$£])/u;

function currencyIn(text: string): string | null {
  const m = TOTAL_CURRENCY.exec(text);
  const symbol = m ? (m[1] ?? m[2])! : null;
  return symbol ? (CURRENCY_CODE[symbol] ?? symbol) : null;
}

/** A dokumentum egyetlen pénzneme, ha csak egy fajta áll benne. */
export function onlyCurrency(lines: readonly string[]): string | null {
  const found = new Set<string>();
  const all = new RegExp(TOTAL_CURRENCY.source, "gu");
  for (const line of lines)
    for (const m of line.matchAll(all)) {
      const symbol = (m[1] ?? m[2])!;
      found.add(CURRENCY_CODE[symbol] ?? symbol);
    }
  return found.size === 1 ? [...found][0]! : null;
}

/**
 * A CÍMKE EGYEDÜL ÁLL-E A SORÁBAN, vagyis a következő sor hozhatja-e az értékét. NEM, ha a címke után egy MONDAT áll
 * (niceshops R49010000026240667, acrobot 49361): „A számla összege előreutalással ki lett fizetve.” után a következő
 * sor a cím volt („Saaz 99, 8341 Paldau”), az a második, eltérő címkés érték lett, és a valódi végösszeg
 * (338 018 Ft) a döntetlen miatt elveszett.
 *
 * A MONDAT ISMÉRVE A MONDAT, NEM A SZÓ HOSSZA (barracuda, #2484): egy táblázat fejléce is hordhat hosszú szót a
 * címke után („Fizetendő végösszeg”, „Rechnungsbetrag brutto”, „Gesamtbetrag in Euro”), és ott az érték a következő
 * sorban áll. Mondat az, ami kisbetűs, legalább négybetűs szóval és ponttal zárul („fizetve.”; a „USt.” rövidítés
 * nem), vagy legalább három négybetűs szót visz. A zárójeles rész nem számít („Végösszeg (bruttó)”), és a
 * kettősponttal záruló rész mindig címke („inkl. USt.:”).
 */
function labelStandsAlone(rest: string): boolean {
  if (/:\s*\|?\s*$/u.test(rest)) return true;
  const outside = rest.replace(/\([^)]*\)/gu, " ");
  const sentenceEnd = /\p{Ll}{4,}\.\s*\|?\s*$/u.test(outside);
  const words = outside.match(/\p{L}{4,}/gu)?.length ?? 0;
  return !sentenceEnd && words < 3;
}

/** A címke utáni összeg (vagy a következő soré, ha a címke egyedül áll), előjellel; a sor utolsó összege. */
export function labelledTotal(
  lines: readonly string[],
): { gross: string; currency: string } | null {
  const labelled = labelHits(lines, TOTAL_LABEL);
  const hits = labelled.length ? labelled : bareTotalHits(lines);
  if (hits.length === 0) return zeroTotal(lines);
  const distinct = [...new Set(hits.map((h) => h.value))];
  if (distinct.length !== 1) return null;
  const currency =
    hits.find((h) => h.currency)?.currency ?? onlyCurrency(lines);
  return currency ? { gross: String(distinct[0]), currency } : null;
}

/**
 * A NULLA ÖSSZEGŰ SZÁMLA (t-20261202-nulla-osszegu-szamla, acrobot 64793): a Google Payments havi számlája „teljes összeg ebben
 * a pénznemben: USD 0,00” (ingyenes kvóta). A címkés olvasó a nullát szándékosan elejti (egy kifizetett számla „Fizetendő: 0”
 * sora ne üsse ki a végösszeget), ezért eddig ezek „az összeg nem olvasható” sorok voltak. Csak akkor hívódik, ha sem címkés,
 * sem csupasz végösszeg-sor nem adott nem nulla értéket: egy valódi végösszeg mellett a nulla soha nem dönt. Nulla, ha legalább
 * egy végösszeg-címke sorában nulla áll. A pénznem a címke soráé, vagy a dokumentum egyetlen pénzneme.
 */
function zeroTotal(
  lines: readonly string[],
): { gross: string; currency: string } | null {
  let currency: string | null = null;
  let zero = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.normalize("NFC");
    const label = TOTAL_LABEL.exec(line);
    if (!label) continue;
    const place = line.slice(label.index + label[0].length);
    const values = [...place.matchAll(SIGNED_AMOUNT)].map((m) =>
      amountValue(m[2]!),
    );
    if (values.length === 0) continue;
    zero = true;
    currency ??= currencyIn(place) ?? currencyIn(line);
  }
  currency ??= onlyCurrency(lines);
  return zero && currency ? { gross: "0", currency } : null;
}

/**
 * A CSUPASZ „TOTAL” SOROK, és ha eltérnek, csak a NÁLUNK ISMERT pénznemű (DOO Aquadecor, 72/26, 67/26, 68/26: „Total € |
 * 30.908,00” és „Total RSD | 3.627.294,88”; a dinár-átszámítás nem a mi összegünk, és a döntetlen az eurót is elvitte).
 * Csak akkor szűr, ha van pénznem nélküli és pénznemes találat is: ha mind ismert pénznemű, a döntetlen marad.
 */
function bareTotalHits(
  lines: readonly string[],
): { value: number; currency: string | null }[] {
  const bare = labelHits(lines, BARE_TOTAL_LABEL);
  const hits = bare.length ? bare : headerTotalHits(lines);
  if (new Set(hits.map((h) => h.value)).size <= 1) return hits;
  const known = hits.filter((h) => h.currency);
  return known.length && known.length < hits.length ? known : hits;
}

/**
 * A „TOTAL” MINT TÁBLÁZAT-FEJLÉC (Trotec 47458815, t-20261202-osszeg-nem-olvashato): „Net amount | HUF | Freight | Sum tax |
 * Total | HUF”, az értékek a KÖVETKEZŐ sorban, és a sor utolsó értéke a „Total” oszlopé. Csak ha a „Total” cella után már
 * csak pénznem (vagy üres) cella áll, vagyis a Total a táblázat utolsó érték-oszlopa; a pénznem a fejlécé. Több ilyen fejléc
 * közül az utolsó (az összesítő táblázat) dönt, mert a tételtáblázat fejlécében is állhat „Total”. Az utolsó tartalék:
 * címke és csupasz „Total”/„Összesen” sor híján.
 */
function headerTotalHits(
  lines: readonly string[],
): { value: number; currency: string | null }[] {
  const hits: { value: number; currency: string | null }[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const cells = lines[i]!.split("|").map((cell) => cell.trim());
    // „Total -” is (Trotec: a kötőjel a fejléc-cella része)
    const at = cells.findIndex((cell) => /^total(?:\s*[-:])?$/iu.test(cell));
    if (at <= 0) continue;
    const after = cells.slice(at + 1);
    if (
      !after.every((cell) => /^(?:HUF|EUR|USD|GBP|Ft\.?|[€$£])?$/u.test(cell))
    )
      continue;
    const values = [...lines[i + 1]!.matchAll(SIGNED_AMOUNT)]
      .map((m) => (m[1] ? -1 : 1) * amountValue(m[2]!))
      .filter((v) => Number.isFinite(v) && v !== 0);
    if (values.length === 0) continue;
    hits.push({
      value: values[values.length - 1]!,
      currency: currencyIn(after.join(" ")),
    });
  }
  // a tételtáblázatnak is lehet „Total” oszlopa (Trotec: a tétel sora előbb áll): az UTOLSÓ, az összesítő táblázat dönt
  return hits.slice(-1);
}

/** Egy címke-fajta találatai: a címke utáni (vagy, ha a címke egyedül áll, a következő sor) utolsó összege. */
function labelHits(
  lines: readonly string[],
  labelRule: RegExp,
): { value: number; currency: string | null }[] {
  const hits: { value: number; currency: string | null }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.normalize("NFC");
    const label = labelRule.exec(line);
    if (!label) continue;
    const scan = (text: string) =>
      [...text.matchAll(SIGNED_AMOUNT)]
        .map((m) => (m[1] ? -1 : 1) * amountValue(m[2]!))
        .filter((v) => Number.isFinite(v) && v !== 0);
    let place = line.slice(label.index + label[0].length);
    let values = scan(place);
    // a NULLA ÉRTÉK IS ÉRTÉK A SORBAN (t-20261202-nulla-osszegu-szamla): a Google-számla „teljes összeg ...: USD 0,00” sora
    // eddig üresnek látszott, és a következő sor egy idegen száma (ügyfél-azonosító, dátum) lett a végösszeg-jelölt
    const hasZero = [...place.matchAll(SIGNED_AMOUNT)].length > 0;
    if (
      values.length === 0 &&
      !hasZero &&
      i + 1 < lines.length &&
      labelStandsAlone(place)
    ) {
      place = lines[i + 1]!;
      values = scan(place);
    }
    if (values.length === 0) continue;
    hits.push({
      value: values[values.length - 1]!,
      currency: currencyIn(place) ?? currencyIn(line),
    });
  }
  return hits;
}

/**
 * A címkés végösszeg az olvasatba, ha a bruttó máshonnan nem jön: a kártyás
 * fizetés összege a terhelésé, a meglévő bruttó (Számlázz.hu) a forrásé, és
 * mindkettő erősebb a szövegnél.
 */
export function withLabelledTotal(
  reading: InvoiceTextReading,
  lines: readonly string[],
): InvoiceTextReading {
  if (reading.cardPayment || reading.gross != null) return reading;
  const total = labelledTotal(lines);
  return total
    ? { ...reading, gross: total.gross, currency: total.currency }
    : reading;
}

/** Legfeljebb `max` elemű, nem üres részhalmazok. */
function smallSubsets<T>(items: readonly T[], max: number): T[][] {
  const out: T[][] = [];
  const walk = (start: number, picked: T[]) => {
    if (picked.length) out.push(picked);
    if (picked.length === max) return;
    for (let i = start; i < items.length; i++)
      walk(i + 1, [...picked, items[i]!]);
  };
  walk(0, []);
  return out;
}

const DAY_MS = 86_400_000;
/** a számla kelte körül ennyi napon belül könyvelt fizetés illhet hozzá */
const SET_WINDOW = { before: 15, after: 45 };
const SET_MAX = 3;

export function cardPaymentMatch(
  lines: readonly string[],
  debits: readonly CardDebit[],
  distinctiveWord: (name: string) => string | null,
  /** a számla kelte, vagy ha az nincs meg, a levél érkezése (ÉÉÉÉ-HH-NN) */
  invoiceDate?: string,
): CardPaymentMatch | null {
  const text = lines.join("\n");
  const values = moneyValues(text);
  const matches: CardPaymentMatch[] = [];
  const partnerOf = (debit: CardDebit) => {
    const word = distinctiveWord(debit.counterpartyName);
    if (!word || OWN_NAME.test(word)) return null;
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<!\\p{L})${escaped}(?!\\p{L})`, "iu").test(text)
      ? word
      : null;
  };
  for (const debit of debits) {
    if (!partnerOf(debit)) continue;
    const amounts = [
      ...(debit.original ? [debit.original] : []),
      { amount: debit.amount, currency: debit.currency },
    ];
    const hit = amounts.find((a) =>
      values.has(Math.round(Number(a.amount) * 100)),
    );
    if (hit)
      matches.push({
        amount: hit.amount,
        currency: hit.currency,
        partner: debit.counterpartyName,
        debitIds: [debit.id],
      });
  }
  if (matches.length === 1) return matches[0]!;
  /*
    AZ ISMÉTLŐDŐ, AZONOS ÖSSZEGŰ ELŐFIZETÉS (acrobot 49566, TypeSafe AI havi 28,05 EUR): a partner-szó és az összeg
    minden hónap fizetésére illik, tehát több találat van, és eddig egyik sem kötött. A számla napjához (vagy a levél
    érkezéséhez) legfeljebb `NEAREST_PAYMENT_DAYS` napra LEGKÖZELEBBI fizetés köt, de csak ha az összeg a számla
    végösszege, és ha egyértelmű: két egyformán közeli fizetés közül nem választunk.
  */
  if (matches.length > 1 && invoiceDate) {
    // csak a számla VÉGÖSSZEGÉRE (a legnagyobb pénznemes összeg): egy havidíj-sor vagy a legnagyobb tétel több hónap
    // fizetésére is illik, de az nem a számla összege (Kia július, Parkl augusztus)
    const total = largestMoney(text);
    const onTotal = total
      ? matches.filter(
          (m) =>
            Math.round(Number(m.amount) * 100) === total.cents &&
            m.currency === total.currency,
        )
      : [];
    // és csak ha MINDEN találat a végösszegre szól (azonos havi díj): ha más összegű is van, a halmaz-út dönt, mint eddig.
    // Ha mind a végösszegre szól, a halmaz-út sem dönthet jobban: egy elemű halmazként a SZOMSZÉD hónap fizetését adná
    // (barracuda, #2494: hiányzó júniusi fizetés mellett a júliusi a június 1-jei számlát is kötné), ezért ott a
    // legközelebbi-szabály dönt egyedül, és ha az nem talál, nincs kötés.
    if (onTotal.length === matches.length)
      return nearestPayment(onTotal, debits, invoiceDate);
  }
  if (!invoiceDate) return null;
  return (
    cardPaymentSet(text, debits, partnerOf, invoiceDate) ??
    foreignCurrencyPayment(text, debits, partnerOf, invoiceDate)
  );
}

/**
 * MÁS DEVIZÁJÚ SZÁMLA, MÁS DEVIZÁJÚ FIZETÉS (acrobot 49581, TypeSafe AI): a Stripe-számla USD-ben szól (31,75), a
 * kártya EUR-ban terhel (28,05EUR, forintra váltva), tehát az összeg egyik devizában sem egyezik, és árfolyam nincs a
 * kézben. Utolsó út, ha az összeg-utak semmit nem adtak: a partner szava a szövegben, a fizetés legfeljebb
 * `NEAREST_PAYMENT_DAYS` napra a számla napjától, a fizetés eredeti devizája és a forint is más, mint a számláé, és a
 * két összeg aránya józan (fele és kétszerese között: egy 300 dolláros számla nem egy 28 eurós fizetésé). Csak ha
 * EGYETLEN ilyen fizetés van.
 */
function foreignCurrencyPayment(
  text: string,
  debits: readonly CardDebit[],
  partnerOf: (debit: CardDebit) => string | null,
  invoiceDate: string,
): CardPaymentMatch | null {
  const total = largestMoney(text);
  if (!total) return null;
  const day = Date.parse(`${invoiceDate}T00:00:00Z`);
  const invoiceAmount = total.cents / 100;
  const fits = debits.filter((debit) => {
    if (!debit.original || !partnerOf(debit)) return false;
    if (
      debit.original.currency === total.currency ||
      debit.currency === total.currency
    )
      return false;
    const distance = Math.abs(
      (Date.parse(`${debit.bookingDate}T00:00:00Z`) - day) / DAY_MS,
    );
    if (distance > NEAREST_PAYMENT_DAYS) return false;
    const ratio = invoiceAmount / Number(debit.original.amount);
    return ratio >= FOREIGN_RATIO.min && ratio <= FOREIGN_RATIO.max;
  });
  if (fits.length !== 1) return null;
  return {
    amount: invoiceAmount.toFixed(2),
    currency: total.currency,
    partner: fits[0]!.counterpartyName,
    debitIds: [fits[0]!.id],
  };
}

/** A más devizájú számla és a fizetés eredeti összegének józan aránya (a fő devizák között jóval belül). */
const FOREIGN_RATIO = { min: 0.5, max: 2 };

/**
 * Az ismétlődő előfizetés számlája és a terhelése között legfeljebb ennyi nap lehet: a Stripe-számla a terhelés
 * napján kel, a levél aznap vagy másnap érkezik (TypeSafe: 09-28 a levél, 09-29 a terhelés).
 */
const NEAREST_PAYMENT_DAYS = 3;

/** A számla napjához legfeljebb `NEAREST_PAYMENT_DAYS` napra, egyértelműen legközelebbi egyfizetéses találat, vagy `null`. */
function nearestPayment(
  matches: readonly CardPaymentMatch[],
  debits: readonly CardDebit[],
  invoiceDate: string,
): CardPaymentMatch | null {
  const day = Date.parse(`${invoiceDate}T00:00:00Z`);
  const ranked = matches
    .map((match) => {
      const debit = debits.find((d) => d.id === match.debitIds[0])!;
      const offset =
        (Date.parse(`${debit.bookingDate}T00:00:00Z`) - day) / DAY_MS;
      return { match, offset, distance: Math.abs(offset) };
    })
    // SZŰK TÁVOLSÁG, nem a gyűjtő teljes ablaka (barracuda, #2494): egy havi előfizetésnél az ablakban a SZOMSZÉD
    // hónap fizetése is benne van, és egy hiányzó havi fizetés mellett a következő hónapé két számlát kötne
    .filter((r) => r.distance <= NEAREST_PAYMENT_DAYS)
    .sort((a, b) => a.distance - b.distance);
  if (ranked.length === 0) return null;
  if (ranked.length > 1 && ranked[1]!.distance === ranked[0]!.distance)
    return null;
  return ranked[0]!.match;
}

/**
 * MÁSODIK ÚT (acrobot 25691, Kia Charge): ha az első út nem talált egyértelmű
 * fizetést, a számla VÉGÖSSZEGÉHEZ (`largestMoney`) keresünk egy fizetést vagy
 * legfeljebb három fizetésből álló halmazt, ugyanattól a partnertől, a számla
 * kelte körül, aminek az összege centre egyezik. Csak egyértelmű halmaz számít:
 * ha két különböző is kiadja, nem döntünk.
 *
 *   Kia július: a havi díj (1518) egy másik hónap fizetése is, az első út
 *     kettőt talál; a végösszeg (9125) egy fizetés.
 *   Kia augusztus: 40 086 = 21 279 + 18 807, két fizetés.
 */
function cardPaymentSet(
  text: string,
  debits: readonly CardDebit[],
  partnerOf: (debit: CardDebit) => string | null,
  invoiceDate: string,
): CardPaymentMatch | null {
  const total = largestMoney(text);
  if (!total) return null;
  const day = Date.parse(`${invoiceDate}T00:00:00Z`);
  const byPartner = new Map<string, { debit: CardDebit; cents: number }[]>();
  for (const debit of debits) {
    const word = partnerOf(debit);
    if (!word) continue;
    const offset =
      (Date.parse(`${debit.bookingDate}T00:00:00Z`) - day) / DAY_MS;
    if (offset < -SET_WINDOW.before || offset > SET_WINDOW.after) continue;
    const amount = [
      ...(debit.original ? [debit.original] : []),
      { amount: debit.amount, currency: debit.currency },
    ].find((a) => a.currency === total.currency);
    if (!amount) continue;
    const list = byPartner.get(word) ?? [];
    list.push({ debit, cents: Math.round(Number(amount.amount) * 100) });
    byPartner.set(word, list);
  }
  const fits: { debit: CardDebit; cents: number }[][] = [];
  for (const list of byPartner.values())
    for (const set of smallSubsets(list.slice(0, 20), SET_MAX))
      if (set.reduce((sum, item) => sum + item.cents, 0) === total.cents)
        fits.push(set);
  if (fits.length !== 1) return null;
  const set = fits[0]!;
  return {
    amount: (total.cents / 100).toFixed(2),
    currency: total.currency,
    partner: set[0]!.debit.counterpartyName,
    debitIds: set.map((item) => item.debit.id),
  };
}
