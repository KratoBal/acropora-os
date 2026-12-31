import type { DecimalText } from "./billing-document-amounts.js";
import type { InvoiceFormat } from "./billing-document.js";
import type {
  BillingListCurrencyTotal,
  BillingPaymentSource,
} from "./billing-document-read.js";

/**
 * A SZÁMLÁZÁS „BEJÖVŐ SZÁMLÁK” NÉZETE (Balázs újraterv-promptja, acrobot 25869):
 * a Számlázz.hu adatkapcsolatából érkezett beszállítói számlák, csak olvasásra.
 */

/**
 * A KIFIZETÉSI ÁLLAPOT, a Számlázz.hu kifizetés-adatából SZÁRMAZTATVA (a
 * kifizetések összege a bruttóhoz mérve). UNKNOWN: a Számlázz.hu nem küldött
 * kifizetés-adatot (az elem opcionális), ez NEM azonos a „nem fizetett”-tel.
 */
export const INCOMING_PAYMENT_STATES = [
  "PAID",
  "PARTIAL",
  "UNPAID",
  "UNKNOWN",
] as const;
export type IncomingPaymentState = (typeof INCOMING_PAYMENT_STATES)[number];

export const INCOMING_PAYMENT_STATE_LABELS: Readonly<
  Record<IncomingPaymentState, string>
> = {
  PAID: "Fizetve",
  PARTIAL: "Részben fizetve",
  UNPAID: "Nincs fizetve",
  UNKNOWN: "Nincs adat",
};

/**
 * A BANKI PÁROSÍTÁS, a Hiányzó számlák meglévő számításából (új logika nélkül).
 * NOT_TO_PAIR csak két esetben (acrobot 25879, Balázs 09-30-i döntése): a számla
 * nem a cégre szól, vagy díjbekérő. A harmadik, a nulla végösszegű számla
 * (kártya 847bca33, acrobot 34444) ennek technikai következménye: fizetés nincs.
 */
export const INCOMING_BANK_MATCH_STATES = [
  "PAIRED",
  "UNPAIRED",
  "NOT_TO_PAIR",
] as const;
export type IncomingBankMatchState =
  (typeof INCOMING_BANK_MATCH_STATES)[number];

export const INCOMING_BANK_MATCH_LABELS: Readonly<
  Record<IncomingBankMatchState, string>
> = {
  PAIRED: "Bankkal párosodott",
  UNPAIRED: "Nincs banki pár",
  NOT_TO_PAIR: "Nem párosítandó",
};

/**
 * A „nem párosítandó” okai. NOT_BOOKABLE: a számlát kézzel „Nem könyvelendő”-nek
 * jelölték (Balázs, 2026-10-26); ez nyer minden más ok előtt. CASH: a számla
 * fizetési módja készpénz (Balázs, 2026-12-03, kártya c25b21bf): banki tétel nem
 * lesz hozzá, a „Nincs banki pár” félrevezető volna.
 */
export type IncomingNotToPairReason =
  "NOT_BOOKABLE" | "NOT_COMPANY" | "PROFORMA" | "ZERO_TOTAL" | "CASH";

/** A „nem párosítandó” oka, a felületen kiírva. */
export const INCOMING_NOT_TO_PAIR_REASON_LABELS: Readonly<
  Record<IncomingNotToPairReason, string>
> = {
  NOT_BOOKABLE:
    "Nem könyvelendő: kézzel jelölt, nem kerül a könyvelői anyagba.",
  NOT_COMPANY: "A számla nem a cégre szól.",
  PROFORMA: "Díjbekérő, nem számla: nem kerül banki párosításra.",
  ZERO_TOTAL: "Nulla végösszegű számla, nincs fizetés.",
  CASH: "Készpénzben fizetve, nincs banki tétel.",
};

/** A lista rövid felirata: a készpénzes számla „Készpénzes”, minden más az állapot felirata. */
export const incomingBankMatchLabel = (match: {
  state: IncomingBankMatchState;
  reason: IncomingNotToPairReason | null;
}): string =>
  match.reason === "CASH"
    ? "Készpénzes"
    : INCOMING_BANK_MATCH_LABELS[match.state];

export interface IncomingBankMatch {
  state: IncomingBankMatchState;
  /** NOT_TO_PAIR oka. */
  reason: IncomingNotToPairReason | null;
  /** A párosított terhelések (egy számlát több terhelés is fizethet). */
  debits: { bookingDate: string; amount: DecimalText; currency: string }[];
}

/** A dátum-szűrő alapja (a prompt 6. pontja): kelt vagy teljesítés. */
export type IncomingDateBasis = "ISSUE" | "FULFILLMENT";

/** `GET /billing/incoming-documents` lekérdezése. */
/**
 * A BEJÖVŐ LISTA RENDEZHETŐ OSZLOPAI (Balázs kérése, kártya 2f6369a4): a szerver mezői. A lista a memóriában áll össze (a szűrés és a
 * lapozás is ott fut), ezért a rendezés a szűrés UTÁN, a lapozás ELŐTT megy, a megjelenített értékkel.
 */
export const INCOMING_SORT_FIELDS = [
  "documentNumber",
  "supplierName",
  "issueDate",
  "grossAmount",
] as const;
export type IncomingSortField = (typeof INCOMING_SORT_FIELDS)[number];

export interface IncomingDocumentListQuery {
  page?: number;
  pageSize?: number;
  /** Szállító neve vagy adószáma (részleges egyezés). */
  q?: string;
  /** `YYYY-MM-DD`, mindkét vég benne. */
  from?: string;
  to?: string;
  dateBasis?: IncomingDateBasis;
  paymentState?: IncomingPaymentState;
  /** A Számlázz.hu típuskódja (SZ, SS, JS, HS, ES, VS, D, SL). */
  kindCode?: string;
  currency?: string;
  bankMatch?: IncomingBankMatchState;
  /** csak az ellenőrizendő (vagy csak az ellenőrzött) postafiókos sorok */
  review?: IncomingReviewState;
  /** A rendezett oszlop és az irány; nélkülük az eddigi sorrend. */
  sort?: IncomingSortField;
  direction?: "asc" | "desc";
}

/**
 * PURCHASE: a rögzített beszerzési számla, amit más forrás nem ismer
 * (kártya 83f31a95); a sor azonosítója `purchase:` előtagú, amíg ellenőrizendő.
 */
export type IncomingDocumentOrigin = "SZAMLAZZ" | "MAILBOX" | "PURCHASE";

/**
 * A POSTAFIÓKOS (KÜLFÖLDI) SZÁMLA ELLENŐRZÉSE (kártya e4c3b0fb, Balázs
 * 2026-10-07 12:12 UTC). A levél PDF-jéből kinyert adat „Ellenőrizendő”, amíg
 * ember rá nem néz; jóváhagyás után rendes bejövő számla lesz (`VERIFIED`). A
 * Számlázz.hu-ból jött sornak nincs ilyen állapota (`null`).
 */
export const INCOMING_REVIEW_STATES = ["TO_REVIEW", "VERIFIED"] as const;
export type IncomingReviewState = (typeof INCOMING_REVIEW_STATES)[number];

export const INCOMING_REVIEW_LABELS: Readonly<
  Record<IncomingReviewState, string>
> = {
  TO_REVIEW: "Ellenőrizendő",
  VERIFIED: "Ellenőrzött",
};

/** A kinyert, javítható mezők, a megjelenítés sorrendjében. */
export const INCOMING_READING_FIELDS = [
  "supplierName",
  "supplierTaxNumber",
  "supplierEuTaxNumber",
  "documentNumber",
  "issueDate",
  "fulfillmentDate",
  "dueDate",
  "currency",
  "netAmount",
  "vatAmount",
  "grossAmount",
] as const;
export type IncomingReadingField = (typeof INCOMING_READING_FIELDS)[number];

export const INCOMING_READING_FIELD_LABELS: Readonly<
  Record<IncomingReadingField, string>
> = {
  supplierName: "Szállító",
  supplierTaxNumber: "Adószám",
  supplierEuTaxNumber: "Közösségi adószám",
  documentNumber: "Számlaszám",
  issueDate: "Kelt",
  fulfillmentDate: "Teljesítés",
  dueDate: "Fizetési határidő",
  currency: "Deviza",
  netAmount: "Nettó",
  vatAmount: "ÁFA",
  grossAmount: "Bruttó",
};

/**
 * A jóváhagyáshoz kötelező mezők: enélkül a sor nem lehet rendes bejövő
 * számla (a könyvelőnek ezek kellenek). A teljesítés és a határidő nem
 * kötelező: sok külföldi számlán nincs ilyen címke, és nem találjuk ki.
 */
export const INCOMING_READING_REQUIRED: readonly IncomingReadingField[] = [
  "supplierName",
  "documentNumber",
  "issueDate",
  "currency",
  "netAmount",
  "vatAmount",
  "grossAmount",
];

/**
 * Honnan jött egy mező: a beszállítói illesztőből (`ADAPTER`), a PDF
 * szövegéből (`TEXT`), a banki párosításból (`PAIRING`), vagy kézzel
 * (`MANUAL`).
 */
export type IncomingReadingSource =
  | "ADAPTER"
  | "TEXT"
  | "PAIRING"
  | "MANUAL"
  /** a rögzített beszerzési számlából (kártya 83f31a95) */
  | "PURCHASE"
  /** a NAV-adatból, az automatikus jóváhagyásnál (acrobot 34633) */
  | "NAV"
  /** a számlán álló fordított adózás JELÉBŐL: a 0 ÁFA, illetve a belőle (és a bruttóból) számolt nettó (kártya dbab22cd, barracuda #2468) */
  | "REVERSE_CHARGE"
  /** a szállító neve egy KORÁBBAN JÓVÁHAGYOTT számláról, ugyanazzal az adószámmal (kártya dbab22cd, harmadik kör) */
  | "KNOWN_SUPPLIER";

/** Honnan jött egy mező értéke, az ellenőrző lapon a mező mellett. */
export const INCOMING_READING_SOURCE_LABELS: Readonly<
  Record<IncomingReadingSource, string>
> = {
  ADAPTER: "PDF, beszállítói olvasó",
  TEXT: "PDF szövegéből",
  PAIRING: "Banki párosításból",
  MANUAL: "Kézi",
  PURCHASE: "Rögzített beszerzésből",
  NAV: "NAV-adatból",
  REVERSE_CHARGE: "Fordított adózás jeléből számolva",
  KNOWN_SUPPLIER: "Korábban jóváhagyott számláról, ugyanazzal az adószámmal",
};

export interface IncomingReadingValues {
  supplierName: string | null;
  supplierTaxNumber: string | null;
  supplierEuTaxNumber: string | null;
  documentNumber: string | null;
  /** YYYY-MM-DD */
  issueDate: string | null;
  fulfillmentDate: string | null;
  dueDate: string | null;
  currency: string | null;
  netAmount: DecimalText | null;
  vatAmount: DecimalText | null;
  grossAmount: DecimalText | null;
}

/** Egy postafiókos sor ellenőrző lapja (`GET .../incoming-documents/mailbox:<id>/review`). */
export interface IncomingDocumentReview {
  /** a listában álló sor, ahogy most látszik */
  item: IncomingDocumentListItem;
  state: IncomingReviewState;
  values: IncomingReadingValues;
  sources: Partial<Record<IncomingReadingField, IncomingReadingSource>>;
  /** magyar nyelvű figyelmeztetések, pl. ha a nettó és az ÁFA nem adja ki a bruttót */
  warnings: string[];
  /** volt-e a PDF-nek szövegrétege (szkennelt számlánál minden mező kézi) */
  hasText: boolean;
  /** mikor olvasta a rendszer; `null`, ha még nem */
  readAt: string | null;
}

/** A javított mezők (`PUT .../review`), és jóváhagyáskor ugyanez (`POST .../review/approve`). */
export type IncomingReviewInput = IncomingReadingValues;

/** Jóváhagyáskor a mezők mellett: a kolléga megnézte a hasonló számlát, és az egy másik (`POSSIBLE_DUPLICATE_CODE` után). */
export type IncomingApprovalInput = IncomingReviewInput & {
  confirmedNotDuplicate?: boolean;
};

/** A 409 kódja, ha a szám, az összeg és a pénznem egyezik egy bent lévő számláéval, a szállító azonosítója viszont nem. */
export const POSSIBLE_DUPLICATE_CODE = "possible_duplicate";

/** A 409 kódja, ha a szállító is egyezik: ugyanaz a számla másodszor. Jóvá nem hagyható, másolatként lezárható. */
export const SAME_INVOICE_CODE = "same_invoice";

/** `POST .../review/close-as-copy`: melyik bent lévő számla másolataként zárult le a sor. */
export interface IncomingClosedAsCopy {
  invoiceId: string;
  documentNumber: string;
  supplierName: string;
}

/** Egy átnézéskor másolatként lezárt dokumentum, a számla adatlapján (kártya 92b141d0). */
export interface IncomingClosedCopy {
  id: string;
  fileName: string;
  sender: string | null;
  receivedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
}

export interface IncomingDocumentListItem {
  id: string;
  /**
   * HONNAN ISMERJÜK (kártya 096607af, acrobot 26716): `SZAMLAZZ` a bejövő feed
   * sora; `MAILBOX` a feedben NEM szereplő, csak postafiókból (Drive-ról,
   * feltöltésből) ismert számla, amit a banki párosítás teljesen fizetettnek
   * talált (külföldi kiállító nem jelent a NAV-nak, így a Számlázz.hu sem
   * kapja meg). A postafiókos sornak nincs feed-adatlapja, és nincs nettó,
   * ÁFA és formátum adata.
   */
  origin: IncomingDocumentOrigin;
  documentNumber: string;
  kindCode: string;
  kindLabel: string;
  /** A postafiókos sornál `null`: a formátumot a feed adja. */
  invoiceFormat: InvoiceFormat | null;
  cancelled: boolean;
  supplierName: string;
  supplierTaxNumber: string | null;
  issueDate: string;
  /**
   * Az `issueDate` a levél beérkezésének (a fájl feltöltésének) napja, mert a számla keltét még nem ismerjük (kártya de3192b3). A rendezés és a
   * dátum-szűrő ezzel a nappal számol, a felület „Érkezett” felirattal írja ki. Hiányzik, ha a nap a kelt.
   */
  issueDateIsArrival?: true;
  fulfillmentDate: string | null;
  dueDate: string | null;
  paymentMethod: string | null;
  currency: string;
  exchangeRate: DecimalText | null;
  /** A postafiókos sornál `null`: a nettó és az ÁFA a feed adata. */
  netAmount: DecimalText | null;
  vatAmount: DecimalText | null;
  /** `null`, ha a postafiókos rekord bruttó nélküli (akkor a fizetett összeg a terhelésé). */
  grossAmount: DecimalText | null;
  /**
   * A KIFIZETETTSÉG (acrobot 25988): ahol a Számlázz.hu kifizetést küldött, az
   * nyer (`SZAMLAZZ`); ahol nem, de a Hiányzó számlák a számlát banki
   * terheléshez párosította, NÁLUNK fizetett (`BANK_PAIRING`). A Számlázz.hu-ba
   * nem írunk.
   */
  paymentState: IncomingPaymentState;
  paidAmount: DecimalText;
  lastPaymentDate: string | null;
  paymentSource: BillingPaymentSource | null;
  /**
   * ELTÉRÉS: a Számlázz.hu részben fizetettnek mondja, a banki párosítás
   * teljesnek. Az állapot a Számlázz.hu-é marad, a jelölés ezt mutatja.
   */
  paymentConflict: boolean;
  bankMatch: IncomingBankMatch;
  /**
   * Postafiókos sornál az ellenőrzés állapota: `TO_REVIEW`, amíg ember nem
   * hagyta jóvá (a sor azonosítója ilyenkor `mailbox:` előtagú), `VERIFIED`
   * utána. A Számlázz.hu-ból jött sornál `null`.
   */
  review: IncomingReviewState | null;
  /**
   * „NEM KÖNYVELENDŐ” (Balázs, 2026-10-26): kézzel jelölt számla; nem kerül a
   * könyvelői anyagba, a hiányzó számlák számításába és a kimutatásokba. Csak a
   * táblába írt soron lehet (a `mailbox:` és `purchase:` előtagú, még
   * jóvá nem hagyott soron nem), ott mindig `false`.
   */
  notBookable: boolean;
  /**
   * „PAPÍRON MEGVAN” (Balázs, 2026-11-02): a számlát papíron is megkapjuk, a
   * PDF-je nem kerül a könyvelői csomagba, a borítón „papíron megvan” áll.
   * IGAZ, ha a sort itt jelölték (`paperOriginalMarkedHere`), VAGY a számla
   * párosított banki terhelését a Hiányzó számlák során jelölték: ugyanaz az
   * adat, két helyről állítható.
   */
  paperOriginal: boolean;
  /**
   * A jelölés ITT, a soron áll (kikapcsolható). Hamis, ha csak a párosított
   * terhelésen áll: azt a Hiányzó számlák során kell visszavonni. Csak a
   * táblába írt soron jelölhető (a `mailbox:` és `purchase:` előtagún nem).
   */
  paperOriginalMarkedHere: boolean;
  /**
   * Letölthető-e a számla PDF-je: a Számlázz.hu küldte, vagy a begyűjtés hozta
   * (számlaszám és szállítói adószám-törzs szerint párosítva).
   */
  hasPdf: boolean;
}

export interface IncomingDocumentListResponse {
  items: IncomingDocumentListItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
  /** A szűrők választéka a meglévő sorokból (típus, pénznem). */
  facets: {
    kindCodes: { code: string; label: string }[];
    currencies: string[];
  };
  /** A szűrt találatok összesítése pénznemenként (a kimenő listával azonos alak); a lap és a rendezés nem hat rá. */
  totals: BillingListCurrencyTotal[];
}

export interface IncomingDocumentLine {
  name: string;
  quantity: DecimalText;
  unit: string;
  unitNet: DecimalText;
  vatRate: string;
  netAmount: DecimalText;
  vatAmount: DecimalText;
  grossAmount: DecimalText;
}

/**
 * A SZÁMLÁVAL EGY VÁRHATÓ BEÉRKEZÉSEN ÁLLÓ TÖBBI DOKUMENTUM (acrobot 35579): a
 * külföldi szállító díjbekérője és számlája a rendelésszám szerint egy várható
 * beérkezés (Várható beérkezések), és a postafiókból jóváhagyott sor adatlapján
 * ez a kapcsolat eddig nem látszott. Csak olvasható összefoglaló; a fájl
 * tartalma nem megy ki.
 */
export interface IncomingRelatedDocument {
  id: string;
  /** DIJBEKERŐ (PROFORMA) vagy SZÁMLA (INVOICE); `null`, ha a dokumentumot nem olvasták. */
  kind: "INVOICE" | "PROFORMA" | null;
  fileName: string;
  invoiceNumber: string | null;
  orderReference: string | null;
  receivedAt: string | null;
  /** A dokumentum állapota a beérkezésen (READ, DUPLICATE, SUPERSEDED, LATE_CORRECTION, FAILED, ...). */
  status: string;
}

export interface IncomingDocumentDetail extends IncomingDocumentListItem {
  /** A feed- vagy postafiókos sor dokumentumával egy várható beérkezésen álló többi dokumentum (díjbekérő, korábbi vagy javított számla); üres, ha nincs. */
  relatedDocuments: IncomingRelatedDocument[];
  /** Az átnézéskor ennek a számlának a másolataként lezárt dokumentumok; hiányzik, ha nincs. */
  closedCopies?: IncomingClosedCopy[];
  /**
   * Adatlapja a feed sorának van: ott a formátum és az összegek megvannak. A
   * jóváhagyott postafiókos sor is ide tartozik (`MAILBOX`, kártya e4c3b0fb).
   */
  origin: IncomingDocumentOrigin;
  invoiceFormat: InvoiceFormat;
  netAmount: DecimalText;
  vatAmount: DecimalText;
  grossAmount: DecimalText;
  exchangeBank: string | null;
  supplier: {
    name: string;
    address: string | null;
    taxNumber: string | null;
    euTaxNumber: string | null;
    bankAccount: string | null;
  };
  buyer: { name: string; taxNumber: string | null };
  lines: IncomingDocumentLine[];
  vatSummary: {
    vatRate: string;
    netAmount: DecimalText;
    vatAmount: DecimalText;
    grossAmount: DecimalText;
  }[];
  paymentsKnown: boolean;
  payments: {
    date: string;
    title: string;
    amount: DecimalText;
    note: string | null;
  }[];
  note: string | null;
  orderNumber: string | null;
  referencedInvoiceNumber: string | null;
  referencedProformaNumber: string | null;
  versionCount: number;
  receivedAt: string;
}

/**
 * `GET /billing/receipts` (a C szeletig): hány nyugta-üzenet érkezett. A sorok
 * mezőit az első valódi köteg auditja után képezzük le; addig nem találunk ki
 * mezőt (a prompt 10-14. pontja).
 */
export interface ReceiptsResponse {
  received: number;
  items: never[];
}
