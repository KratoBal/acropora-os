import type { DecimalText } from "./billing-document-amounts.js";
import { formatMoney } from "./number-format.js";

/**
 * LEJÁRÓ SZÁMLÁK (Balázs, Acropora OS szál, 2026-11-20 14:50 UTC; acrobot 58227): a bejövő számlák, amelyeket átutalással kell
 * fizetni, és még nincsenek (teljesen) kifizetve; a fizetési határidő szerint rendezve. Ez a lista az 1. szelet; a heti PDF és a
 * levél (2.), a beállítás (3.) külön szelet.
 */

/**
 * HONNAN VAN A SZÁLLÍTÓ SZÁMLASZÁMA A LEJÁRÓ LISTÁN (acrobot 58654, 58655, kártya 4900497b): `OWN` a számla saját adata (a feed); a többi PÓTLÁS, és a sor jelöli, mert az utalási jegyzékbe kerülő
 * számlaszám forrását látni kell. Soha nem találgat: egy különböző számlaszám kell, ellentmondásnál nincs adat.
 */
export type DueInvoiceAccountSource =
  | "OWN"
  /** a szállító (adószám szerint) másik bejövő számláján áll */
  | "OTHER_INVOICE"
  /** a szállító-törzsben áll */
  | "MASTER"
  /** a számla tárolt PDF-jéből kiolvasva */
  | "INVOICE_PDF"
  /** a szállító NAV-számlájához párosított korábbi terhelés partner-számlaszáma */
  | "PAIRED_DEBIT"
  /** a Pénzügy jogú felhasználó adta meg */
  | "MANUAL";

/** A sor megjegyzése a számlaszám alatt; a `OWN`-hoz nincs (az a számla saját adata). */
export const DUE_INVOICE_ACCOUNT_SOURCE_NOTES: Readonly<
  Record<Exclude<DueInvoiceAccountSource, "OWN">, string>
> = {
  OTHER_INVOICE: "a szállító másik számlájáról",
  MASTER: "a szállító-törzsből",
  INVOICE_PDF: "a számla PDF-jéből",
  PAIRED_DEBIT: "korábbi utalásból",
  MANUAL: "kézzel megadva",
};

/**
 * Egy tétel. A hiányzó adat NEM ejti ki a sort: a `missing` mondja meg, melyik mező hiányzik, és a felület „nincs adat”-ot ír
 * (Balázs jóváhagyta, 2026-11-20 14:51 UTC).
 */
/**
 * A CREDIT, STORNO OR CORRECTIVE DOCUMENT OF THE SUPPLIER (card 74aae2d1, slice 3; Számlázz.hu kinds JS, SS, HS). Its gross is negative
 * on the live data (measured 2026-12-12: four rows, all negative HUF).
 */
export interface DueInvoiceCredit {
  kindCode: string;
  documentNumber: string;
  /** `ÉÉÉÉ-HH-NN` */
  issueDate: string;
  /** the document's gross, as it stands (negative for a credit) */
  amount: DecimalText;
  currency: string;
  /** the invoice number it names (`hivszamlaszam`), as it stands; `null`: it names none */
  referencedInvoiceNumber: string | null;
}

export interface DueInvoiceItem {
  /** a bejövő számla sorának azonosítója (a Bejövő számlák listáé) */
  id: string;
  documentNumber: string;
  /** a cég, akinek fizetünk */
  supplierName: string;
  /** `ÉÉÉÉ-HH-NN`, vagy `null`, ha a számla nem hozott fizetési határidőt */
  dueDate: string | null;
  /** a határidő a mai nap előtt volt, és a számla nincs teljesen kifizetve */
  overdue: boolean;
  /** hány napja lejárt (csak lejártnál, különben `null`) */
  daysOverdue: number | null;
  /** a cég bankszámlaszáma, ahogy a számlán áll (vagy a `supplierBankAccountSource` szerinti forrásból); `null`: nincs adat */
  supplierBankAccount: string | null;
  /** honnan van a számlaszám: `OWN` a számla saját adata, a többi a pótlás forrása (a sor jelöli); `null`, ha nincs számlaszám */
  supplierBankAccountSource: DueInvoiceAccountSource | null;
  /** a HÁTRALÉK: a bruttó mínusz a kifizetett rész (a számla pénznemében) */
  outstanding: DecimalText;
  currency: string;
  /** a közlemény: alapból a számla száma */
  reference: string;
  /**
   * Igaz, ha a közlemény az alapértelmezés (a számla száma): a számla PDF-jének kért közleménye még nincs olvasatként az
   * adatban, ezért a sor ezt jelöli (Balázs kérése).
   */
  referenceIsDefault: boolean;
  /** a számlán álló fizetési mód, ahogy áll; `null`: nincs adat */
  paymentMethod: string | null;
  missing: {
    dueDate: boolean;
    supplierBankAccount: boolean;
    paymentMethod: boolean;
  };
  /**
   * The documents that REFERENCE this invoice (their `hivszamlaszam` is this number; same supplier and currency) and were SUBTRACTED
   * from `outstanding`. Absent or empty: none.
   */
  credits?: DueInvoiceCredit[];
  /**
   * The supplier's credit or corrective documents that NO row subtracted: those WITHOUT a reference (the MVM case: a -78 700 Ft
   * corrective next to two open invoices), and those whose reference meets no listed row (the original is paid, or not in the feed).
   * NOT subtracted; the row names them, so a person checks before paying. Absent or empty: none.
   */
  unappliedCredits?: DueInvoiceCredit[];
}

/**
 * A „VALÓSZÍNŰLEG NEM UTALANDÓ” SZAKASZ SORA (acrobot 58830, 58915; nautilus 58712 javaslata): a fizetési mód NÉLKÜLI sor, amelynek szállítójánál a MÁSIK számláit KÁRTYÁVAL fizettük (a számlához párosított banki
 * terhelés kártyás), és egyiket sem utalással, vagy amelyet a számlavezető bank maga állított ki, és a díját levonta. A sor NEM esik ki: külön szakaszban áll az okkal, hogy ha egy kártyás szállító mégis utalást kér, látszik. Ez a szállító múltjából következtetett VALÓSZÍNŰSÉG,
 * nem a számla szava (a számla PDF-jének fizetési módja erősebb jel, az külön lépés).
 */
export interface ProbablyNotTransferItem extends DueInvoiceItem {
  evidence: ProbablyNotTransferEvidence;
}

/**
 * MIÉRT KERÜLT A SZAKASZBA (két ok, mindkettő valószínűség, nem tény):
 * `CARD`: a szállító MÁSIK számláit kártyával fizettük (a számlához párosított terhelés kártyás), és egyiket sem utalással;
 * `BANK_DEDUCTION`: a számla kiállítója a számlavezető bank maga, és a bruttó összeggel azonos díj-levonás áll a kivonaton (acrobot 58915): a bank a saját díját levonta.
 */
export type ProbablyNotTransferEvidence =
  | {
      kind: "CARD";
      /** hány MÁSIK számláját fizettük a szállítónak kártyával */
      cardInvoices: number;
    }
  | {
      kind: "BANK_DEDUCTION";
      /** a levonás könyvelési napja, `ÉÉÉÉ-HH-NN` */
      bookingDate: string;
    };

/** A sor mellé írt ok, egy mondatban; a lista és a PDF ugyanezt mutatja. */
export function probablyNotTransferNote(
  evidence: ProbablyNotTransferEvidence,
): string {
  if (evidence.kind === "BANK_DEDUCTION")
    return `a bank a saját díját valószínűleg levonta (${evidence.bookingDate.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$1. $2. $3.")})`;
  return evidence.cardInvoices === 1
    ? "a szállító másik számláját kártyával fizettük"
    : `a szállító másik ${evidence.cardInvoices} számláját kártyával fizettük`;
}

const CREDIT_KIND_WORDS: Readonly<Record<string, string>> = {
  JS: "jóváíró",
  SS: "sztornó",
  HS: "helyesbítő",
};
const creditText = (credit: DueInvoiceCredit) =>
  `${CREDIT_KIND_WORDS[credit.kindCode.toUpperCase()] ?? credit.kindCode} ${credit.documentNumber} (${formatMoney(credit.amount, credit.currency)})`;

/**
 * The lines written under the supplier for the row's credit documents (card 74aae2d1); the list and the PDF show the same. The
 * subtracted ones are named as subtracted, the unreferenced ones as NOT subtracted, so a person checks them before paying.
 */
export function dueInvoiceCreditNotes(
  item: Pick<DueInvoiceItem, "credits" | "unappliedCredits">,
): string[] {
  return [
    ...(item.credits ?? []).map((credit) => `levonva: ${creditText(credit)}`),
    ...(item.unappliedCredits ?? []).map((credit) =>
      credit.referencedInvoiceNumber === null
        ? `hivatkozás nélküli ${creditText(credit)}, nincs levonva: utalás előtt ellenőrizd`
        : `${creditText(credit)} a listán nem szereplő ${credit.referencedInvoiceNumber} számlára hivatkozik, nincs levonva: utalás előtt ellenőrizd`,
    ),
  ];
}

export interface DueInvoicesResponse {
  /** a nap, amihez a „lejárt” mérve van (`ÉÉÉÉ-HH-NN`, Budapest) */
  asOf: string;
  /** lejárt, ki nem fizetett tétel elöl (a legrégebben lejárt legfelül), utána a határidő szerint növekvően, határidő nélkül a végén */
  items: DueInvoiceItem[];
  /**
   * A „VALÓSZÍNŰLEG NEM UTALANDÓ” szakasz: ugyanabban a sorrendben, mint az `items`. NINCS benne az `items` összegében és darabszámában (a főlista számai az UTALANDÓ tételekre
   * szólnak); a saját darabszáma és összege a `summary.probablyNotTransfer`-ben áll.
   */
  probablyNotTransfer: ProbablyNotTransferItem[];
  summary: {
    count: number;
    overdue: number;
    /** a sorok száma, amelyiknek hiányzik a határidő, a bankszámlaszám vagy a fizetési mód */
    withMissingData: number;
    /** pénznemenként a hátralék összege */
    totals: { currency: string; outstanding: DecimalText }[];
    /** a „valószínűleg nem utalandó” szakasz: a sorok száma és pénznemenként az összege (a fenti számokban NINCS benne) */
    probablyNotTransfer: {
      count: number;
      totals: { currency: string; outstanding: DecimalText }[];
    };
  };
}

/**
 * A HETI LEVÉL BEÁLLÍTÁSAI (Balázs, 2026-11-20; acrobot 58227, 58230, 58274): kinek megy, mikor, ki a feladó, és kikapcsolható. A küldési
 * szabályt lásd a szerver `decideDueInvoicesMail` függvényénél: a `earliest` csak a LEGKORÁBBI idő, a levél akkor indul, amikor aznap bejött
 * az első új banki betöltés, és legkésőbb a `latest`-kor megy.
 */
export interface DueInvoicesMailSettings {
  enabled: boolean;
  /** a címzettek (több cím), kisbetűsítve és egyedítve; üresen nem megy levél */
  recipients: string[];
  /** a feladó; `null`: a környezeti alapértelmezés (`defaultFromAddress`) */
  fromAddress: string | null;
  /** a hét napja, 1 = hétfő … 7 = vasárnap */
  weekday: number;
  /** `ÓÓ:PP`, budapesti fali idő: a legkorábbi küldési idő */
  earliest: string;
  /** `ÓÓ:PP`: a legkésőbbi küldési idő */
  latest: string;
}

export interface DueInvoicesMailSettingsView extends DueInvoicesMailSettings {
  /** a feladó, amikor a `fromAddress` üres (a környezetből; `null`, ha ott sincs: a levélküldő saját alapértelmezett feladója) */
  defaultFromAddress: string | null;
  /** az utolsó küldés nyoma; `null`, ha még nem ment levél */
  lastSent: { day: string; at: string; recipients: number } | null;
  /**
   * A FOGLALT, DE NEM KÜLDÖTT NAP (barracuda 58331): a nap a küldés előtt lefoglalódik, és ha a folyamat a foglalás után, a küldés előtt áll
   * le (újraindítás, telepítés), a nap foglalt marad, és aznap nem megy levél. Ez a nap (`ÉÉÉÉ-HH-NN`), ha az utolsó küldés ideje nem erre a napra esik;
   * `null`, ha nincs ilyen.
   */
  claimedWithoutSend: string | null;
}

export type DueInvoicesMailSettingsInput = DueInvoicesMailSettings;

/**
 * A SZÁLLÍTÓI BANKSZÁMLASZÁM KITÖLTÉS SZÁRAZ TERVE JSON-BAN (acrobot 70877, kártya 4900497b): ugyanaz a terv, amit a `billing:supplier-account-fill` parancs szárazon kiír, csak olvasó végponton
 * (`GET /billing/supplier-account-fill-plan`, `billing.view`), hogy az éles adatbázist ne egy kézi parancs olvassa. A számlaszámból csak az utolsó négy jegy jön; a PDF-ek szövege és a terhelések
 * azonosítói nem.
 */
export type SupplierAccountFillState =
  "WRITE" | "HOLD" | "HAS_ACCOUNT" | "CONFLICT" | "NONE";

export interface SupplierAccountFillPlanRow {
  supplierName: string;
  /** a szállító kulcsának fajtája: `hu` (adószám-törzs), `eu` (közösségi adószám) vagy `name` (csak a név) */
  keyKind: "hu" | "eu" | "name";
  /** a számlaszám nélküli, fizetendő sorok száma ennél a szállítónál */
  targetRows: number;
  state: SupplierAccountFillState;
  /** `HOLD`: miért nem ír az `--apply` (egy gyenge jelölt) */
  holdReason: "NAME_KEY" | "SINGLE_DEBIT" | "NOT_NAMED" | null;
  /** a szállító kulcsa (`hu:<adószám-törzs>`, `eu:<közösségi adószám>` vagy `name:<név>`): ezzel nevezhető meg az `--only` kapcsolóban */
  supplierKey: string;
  /** `WRITE` és `HOLD`: honnan jött a jelölt (a PDF is adta, különben a párosított terhelés) */
  candidateSource: "INVOICE_PDF" | "PAIRED_DEBIT" | null;
  /** `WRITE` és `HOLD`: a jelölt számlaszám utolsó négy jegye */
  candidateLast4: string | null;
  /** `HAS_ACCOUNT`: hány különböző meglévő számlaszáma van */
  existingDistinct: number | null;
  /** `CONFLICT`: hány különböző jelölt */
  conflictDistinct: number | null;
  /** a bizonyítékok darabszáma forrásonként, és hogy hány KÜLÖNBÖZŐ számlaszámot adnak együtt (a `HAS_ACCOUNT` sornál is megvan, de ott nem számít) */
  evidence: {
    pdf: number;
    manualPair: number;
    rulePair: number;
    distinctAccounts: number;
  };
}

export interface SupplierAccountFillPlanResponse {
  suppliers: number;
  write: number;
  hold: number;
  hasAccount: number;
  conflict: number;
  none: number;
  /** ennyi számlaszám nélküli sor kapna számlaszámot a `WRITE` ítéletű szállítóknál */
  rowsFilled: number;
  rows: SupplierAccountFillPlanRow[];
}
