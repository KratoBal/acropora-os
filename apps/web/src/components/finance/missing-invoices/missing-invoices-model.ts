import type {
  MissingInvoiceAction,
  MissingInvoiceCandidate,
  MissingInvoiceCategory,
  MissingInvoiceDocumentSource,
  MissingInvoiceItemState,
  MissingInvoiceMonthStatus,
  MissingInvoiceSortField,
  MissingInvoiceTab,
} from "@acropora/types";
import {
  formatMoney,
  MISSING_INVOICE_CATEGORY_LABELS,
  MISSING_INVOICE_SOURCE_LABELS,
  MISSING_INVOICE_STATE_LABELS,
} from "@acropora/types";
import type { PilotBadgeVariant } from "@acropora/ui";

/**
 * HIÁNYZÓ SZÁMLÁK: A FELÜLET NÉZET-MODELLJE (Balázs briefje, 2026-09-30).
 *
 * A KULCSNEVEK nautilus szerződéséből jönnek
 * (`agents/nautilus/megosztas/hianyzo-szamlak-vegpontok.md`), de a drót-típusok
 * NEM itt állnak: azokat ő írja a `packages/types`-ba a háttérrel együtt (a
 * számlázásnál is így volt, #1281), és két példány elcsúszna. A felület ezekre a
 * megjelenítési alakokra épül; a bekötés egy vékony átalakító.
 *
 * AZ ÁLLAPOTOK ÉS A FÜLEK VISZONYA (acrobot 25261, a Figma számaiból mérve:
 * augusztusban 15 nem párosodott + 25 nincs számla = "1–7 / 40 hiányzó
 * terhelés"):
 *   Hiányzik      = Nem párosodott + Nincs számla + Nem a cégre szól + Csak díjbekérő
 *                   + Eredeti hiányzik (acrobot 25328: csak NAV-adat, eredeti nincs;
 *                   a Figmában nincs, ÖTÖDIK csempe)
 *   Nincs számla  csempe: a Nem a cégre szól és a Csak díjbekérő is ide számít
 *   Terhelések    a Nem kell számla NÉLKÜL (27 + 15 + 25 = 67)
 */
export type ChargeInvoiceState = MissingInvoiceItemState;

/**
 * A HÓNAP ÁLLAPOTA. A negyedik (Részleges kivonat) a Figmában nincs, acrobot
 * döntése hozza (25265): az egyik bankszámlához van kivonat, a másikhoz nincs.
 */
export type MonthState = MissingInvoiceMonthStatus;

export type ChargeTab = MissingInvoiceTab;

export type InvoiceSource = MissingInvoiceDocumentSource;

export type ChargeCategory = MissingInvoiceCategory;

/** A „Mit kell tenni” szöveg kulcsa; a szerver az állapotból adja. */
export type ItemAction = MissingInvoiceAction;

export interface MonthRow {
  /** "2026-08" */
  month: string;
  state: MonthState;
  counts: {
    /** A Nem kell számla NÉLKÜL. */
    charges: number;
    found: number;
    notMatched: number;
    noInvoice: number;
    /** Csak NAV-adat van, eredeti (PDF vagy papír) nincs (acrobot 25328). */
    originalMissing: number;
  };
  /** Forint, tizedes szöveg. */
  missingAmountHuf: string;
  /** A bankszámlák neve, amelyekhez erre a hónapra nincs kivonat. */
  missingStatementAccounts: string[];
}

export interface BankAccountOption {
  id: string;
  name: string;
  hasStatement: boolean;
}

export interface ChargeRow {
  id: string;
  /** "2026-08-03" */
  date: string;
  account: { id: string; name: string };
  /** A kivonat nyers partner-neve; lehet, hogy a bank nem ad ilyet. */
  partner: string | null;
  narrative: string;
  /** A könyvelt összeg a bankszámla pénznemében, előjel nélkül. */
  amount: string;
  currency: string;
  /** A kártyás devizás vásárlás eredeti összege. */
  original: { amount: string; currency: string } | null;
  category: ChargeCategory;
  /** A besorolást döntő szabály mondata. */
  categoryRule: string;
  categoryOverridden: boolean;
  state: ChargeInvoiceState;
  document: { number: string; source: InvoiceSource } | null;
  matchedBy: "RULE" | "MANUAL" | null;
  /** Minden párosított számla száma (több számla egy utalásban). */
  documentNumbers: string[];
  /** Hány illő dokumentum vár a Javasolt számlák között (kártya 3e166786); hiányzik vagy 0: nincs jelzés. */
  pendingSuggestionCount?: number;
  /** A megnevezett, de hiányzó számlák név szerint (acrobot 25610). */
  missingNumbers: string[];
  /** A terhelés mínusz a számlák összege, ha a tűrésen túl eltér. */
  amountDifference: { amount: string; currency: string } | null;
  /** Sztornózott vásárlás: a várt (vagy megjött) visszatérítés (acrobot 25933). */
  refund: {
    amount: string;
    currency: string;
    creditNoteNumber: string;
    due: string;
    receivedOn: string | null;
  } | null;
  comment: string | null;
  /** Az eredeti papíron megvan (kézi jelölés, nautilus #1303; vagy a számlán álló). */
  paperOriginal: boolean;
  /** A jelölés a terhelésen áll (itt visszavonható); hamis, ha csak a számlán. */
  paperOriginalMarkedHere: boolean;
}

/**
 * A drawer jelöltje: a közös típus (nautilus #1303). A `gross` `null`, ahol a
 * forrás nem ad bruttót; a `hasOriginal` hamis, ha csak a NAV-adat van meg.
 */
export type CandidateInvoice = MissingInvoiceCandidate;

/** Az állapot felirata: a hiánylistával (xlsx) közös szó (nautilus #1308). */
export const CHARGE_STATE_LABELS: Readonly<Record<ChargeInvoiceState, string>> =
  MISSING_INVOICE_STATE_LABELS;

export const CHARGE_STATE_BADGES: Record<
  ChargeInvoiceState,
  PilotBadgeVariant
> = {
  FOUND: "success",
  NOT_MATCHED: "amber",
  NO_INVOICE: "danger",
  NOT_COMPANY: "danger",
  PROFORMA_ONLY: "amber",
  DOUBLE_PAID: "danger",
  ORIGINAL_MISSING: "amber",
  NO_INVOICE_NEEDED: "grey",
  REFUND_EXPECTED: "grey",
  REFUND_MISSING: "danger",
  AWAITING_COLLECTOR: "grey",
  PDF_MISSING: "amber",
};

export const MONTH_STATE_LABELS: Record<MonthState, string> = {
  READY: "Kész a könyvelőnek",
  INCOMPLETE: "Hiányos",
  STATEMENT_MISSING: "Kivonat hiányzik",
  STATEMENT_PARTIAL: "Részleges kivonat",
};

export const MONTH_STATE_BADGES: Record<MonthState, PilotBadgeVariant> = {
  READY: "success",
  INCOMPLETE: "amber",
  STATEMENT_MISSING: "grey",
  STATEMENT_PARTIAL: "grey",
};

export const INVOICE_SOURCE_LABELS: Readonly<Record<InvoiceSource, string>> =
  MISSING_INVOICE_SOURCE_LABELS;

/**
 * A RENDEZHETŐ OSZLOPOK (Balázs, 2026-11-02 12:49 UTC): minden adat-oszlop, a
 * táblázat oszlop-azonosítójával, a szerver rendezési mezőjére képezve. A
 * „Művelet” oszlop (…) nem rendezhető.
 */
export const SORT_FIELD_OF_COLUMN: Readonly<
  Record<string, MissingInvoiceSortField>
> = {
  date: "date",
  partner: "partner",
  category: "category",
  amount: "amount",
  invoice: "invoice",
  source: "source",
  state: "state",
};

/** A kategória felirata, szintén a közös helyről (nautilus #1308). */
export const CATEGORY_LABELS: Readonly<Record<ChargeCategory, string>> =
  MISSING_INVOICE_CATEGORY_LABELS;

/**
 * A SZŰRŐ KATEGÓRIÁI (brief 8. pont). A Nem kell számla kategóriái (adó, bér,
 * bank, belső, kölcsön) a saját fülükön állnak, nem a szűrőben.
 */
export const FILTER_CATEGORIES: readonly ChargeCategory[] = [
  "DOMESTIC_SUPPLIER",
  "FOREIGN_SUPPLIER",
  "CARD_SUBSCRIPTION",
  "INSURANCE",
  "UNCERTAIN",
];

export const CHARGE_TABS: ReadonlyArray<{ key: ChargeTab; label: string }> = [
  { key: "MISSING", label: "Hiányzik" },
  { key: "NOT_MATCHED", label: "Nem párosodott" },
  { key: "FOUND", label: "Megvan" },
  { key: "NO_INVOICE_NEEDED", label: "Nem kell számla" },
  { key: "ALL", label: "Mind" },
];

/** Melyik állapotok tartoznak egy fülhöz. A szűrés a szerveren fut; ez a szabály. */
export const TAB_STATES: Record<ChargeTab, readonly ChargeInvoiceState[]> = {
  MISSING: [
    "NOT_MATCHED",
    "NO_INVOICE",
    "NOT_COMPANY",
    "PROFORMA_ONLY",
    "DOUBLE_PAID",
    "ORIGINAL_MISSING",
    // az elmaradt visszatérítés nem marad csendben (acrobot 25933)
    "REFUND_MISSING",
    // a számla megvan, de a PDF-je hiányzik (Balázs, 2026-12-01)
    "PDF_MISSING",
  ],
  NOT_MATCHED: ["NOT_MATCHED"],
  FOUND: ["FOUND"],
  // a várt visszatérítés a Nem kell számla mellé számít (acrobot 25933)
  NO_INVOICE_NEEDED: ["NO_INVOICE_NEEDED", "REFUND_EXPECTED"],
  ALL: [
    "FOUND",
    "NOT_MATCHED",
    "NO_INVOICE",
    "NOT_COMPANY",
    "PROFORMA_ONLY",
    "DOUBLE_PAID",
    "ORIGINAL_MISSING",
    "NO_INVOICE_NEEDED",
    "REFUND_EXPECTED",
    "REFUND_MISSING",
    "AWAITING_COLLECTOR",
    "PDF_MISSING",
  ],
};

/**
 * MIT KELL TENNI (brief 11. pont), a szerver kulcsa szerint. A cég neve
 * paraméter: a szerver konfigurációjából jön, nem ebből a fájlból (brief 4.
 * pont).
 */
export function whatToDo(
  action: ItemAction,
  companyName: string | null,
): string | null {
  switch (action) {
    case "PROVIDE_ORIGINAL":
      // nautilus javaslata (25334), a szerver kulcsa #1303
      return "A számla megvan a NAV-ban; az eredeti (PDF vagy papír) kell a könyvelőnek.";
    case "REQUEST_INVOICE":
      return "Kérd el a számlát a partnertől.";
    case "PROVIDE_PREMIUM_NOTICE":
      // biztosítás: a díjértesítő érvényes bizonylat (a 2026-09-30-i döntés c pontja)
      return "Biztosítás: töltsd fel a díjértesítőt (Díjértesítő típussal), vagy ha a biztosító számlát állított ki, azt.";
    case "REQUEST_REISSUE_TO_COMPANY":
      // A cég neve a szerver konfigurációjából jön; amíg nincs, a mondat
      // nem találja ki (brief 4. pont).
      return companyName
        ? `A számla a magánszemély nevére szól: kérd újra az ${companyName} nevére.`
        : "A számla a magánszemély nevére szól: kérd újra a cég nevére.";
    case "REQUEST_FINAL_INVOICE":
      return "Díjbekérő van, a végszámla hiányzik.";
    case "CHECK_DOUBLE_PAYMENT":
      // acrobot 25636: a Sopro-számlát két terheléssel fizettük ki
      return "Ugyanez a számla egy másik terheléshez is párosítva van. Ha kétszer fizettük, kérd vissza az egyiket; ha két külön számla, töltsd fel a másikat.";
    case "CHASE_REFUND":
      // acrobot 25933: a sztornózott vásárlás pénze nem jött vissza
      return "A vásárlást sztornózták, de a visszatérítés a határidőig nem jött meg: kérd vissza az eladótól, vagy kártyás vásárlásnál a banktól.";
    case "CHECK_AMOUNT_CANDIDATES":
      return "A partnertől nincs számla, de a javasolt számlák közül egynek az összege pontosan egyezik: ha az ennek a fizetésnek a számlája (a kiállító neve a közvetítő vagy a bolt miatt más lehet), párosítsd. Ha egyik sem, kérd el a számlát a partnertől.";
    case "PAIR_OR_UPLOAD":
      return "Van számla ettől a partnertől, de egyik sem egyezik ezzel a terheléssel: párosítsd a javasolt számlák közül, vagy töltsd fel a hiányzót.";
    case "ATTACH_PDF":
      return "A számla megvan és párosítva van, de a PDF-je hiányzik: csatold a PDF-et.";
    case "NONE":
      return null;
    default:
      // EGY MÉG NEM ISMERT KULCS (például az Eredeti hiányzik sajátja, amíg
      // nautilus nem küldi a nevét): a felület nem talál ki mondatot.
      return null;
  }
}

const MONTH_NAMES = [
  "január",
  "február",
  "március",
  "április",
  "május",
  "június",
  "július",
  "augusztus",
  "szeptember",
  "október",
  "november",
  "december",
];

/** "2026-08" -> "2026. augusztus" */
export function formatMonth(month: string): string {
  const [year, number] = month.split("-");
  const name = MONTH_NAMES[Number(number) - 1];
  return name ? `${year}. ${name}` : month;
}

/** "2026-08-03" -> "2026. 08. 03." */
export function formatDay(day: string): string {
  const [year, month, date] = day.split("-");
  return `${year}. ${month}. ${date}.`;
}

/**
 * Forint egészre, más deviza két tizedesre, a magyar számformával: a közös formázó
 * (`@acropora/types`, T1.5), a lap hívói a megszokott néven érik el.
 */
export { formatMoney as formatAmount } from "@acropora/types";

/**
 * A SOR OSSZEGE, AHOGY A LAPON ALL (kartya a116ec70, Balazs 2026-11-05 09:07 UTC: "negativ elojel kell", acrobot IGEN, 2026-11-06).
 * A lap terheleseket listaz, az `amount` elojel nelkul all, es minden sor pozitivnak latszik. Egy VEVOI VISSZATERITES
 * (`CUSTOMER_REFUND`: a vevonek visszautalt penz, a sztornozott szamla osszege) viszont a penz VISSZAMENESE, ezert csak
 * ennel a besorolasnal jelenik meg negativ osszeggel; a tobbi terheles valtozatlanul elojel nelkul. Nulla osszegnel nincs
 * elojel (nem "-0"). A sorrend es a hiany-osszegek nem erintettek: ez csak a megjelenites.
 */
export function chargeAmountText(
  row: Pick<ChargeRow, "amount" | "currency" | "category">,
): string {
  const abs = Math.abs(Number(row.amount));
  if (row.category !== "CUSTOMER_REFUND" || !Number.isFinite(abs) || abs === 0)
    return formatMoney(row.amount, row.currency);
  return formatMoney(-abs, row.currency);
}

/**
 * A HÓNAP-LISTA RENDEZÉSE (Balázs kérése, kártya 2f6369a4): a táblázat oszlop-azonosítója -> a rendezési érték. A lista minden hónapot
 * betölt, ezért a böngészőben rendezünk (`sortRows`). A kivonat nélküli hónap számai ISMERETLENEK (a cella "—"), ezért az értékük `null`,
 * és a rendezésben mindkét irányban a végén állnak, nem 0-ként elöl. A hiányzó összeg decimális szöveg: `Number()`-rel megy be.
 * Nem rendezhető: az "Állapot" (a kijelzett felirat nem az állapot sorrendje).
 */
export const MONTH_SORT_COLUMNS = {
  month: "month",
  charges: "charges",
  found: "found",
  unmatched: "unmatched",
  noInvoice: "noInvoice",
  originalMissing: "originalMissing",
  missingAmount: "missingAmount",
} as const;

const monthUnknown = (row: MonthRow) => row.state === "STATEMENT_MISSING";

export const MONTH_SORT_GETTERS: Readonly<
  Record<
    keyof typeof MONTH_SORT_COLUMNS,
    (row: MonthRow) => string | number | null
  >
> = {
  month: (row) => row.month,
  charges: (row) => (monthUnknown(row) ? null : row.counts.charges),
  found: (row) => (monthUnknown(row) ? null : row.counts.found),
  unmatched: (row) => (monthUnknown(row) ? null : row.counts.notMatched),
  noInvoice: (row) => (monthUnknown(row) ? null : row.counts.noInvoice),
  originalMissing: (row) =>
    monthUnknown(row) ? null : row.counts.originalMissing,
  missingAmount: (row) =>
    monthUnknown(row) ? null : Number(row.missingAmountHuf),
};
