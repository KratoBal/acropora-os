/**
 * HIÁNYZÓ SZÁMLÁK: a drót-típusok (nautilus, a felület murenáé, 25263). Ez a
 * fájl szeletenként bővül; most a kivonat-feltöltés válasza áll benne.
 */

/** `POST /missing-invoices/bank-statements` válasza. */
export interface BankStatementImportResult {
  importId: string;
  fileName: string;
  /** Az olvasható sorok száma a fájlban. */
  rowCount: number;
  /** Ennyi sor lett új; a többi már korábbi feltöltésből megvolt. */
  createdCount: number;
  skippedCount: number;
  /**
   * A kihagyottak közül ennyit ismert fel a rendszer ugyanazon fizetés újraexportjaként MÁS közleménnyel (új kulccsal):
   * ezek nem a pontosan ismert sorok. Ha egy valódi fizetés mégis elnyelődne, itt látszik (task bank-dupla-import).
   */
  reexportedCount: number;
  /** Az olvashatatlan sorok (az első tíz), sorszámmal és okkal. */
  rejected: { line: number; reason: string }[];
  rejectedCount: number;
  /**
   * A függő kártyás tételek (az első tíz): a bank még nem könyvelte, dátumuk
   * nincs, a következő kivonatban jönnek. Nem hiba (acrobot 25637).
   */
  pending: {
    line: number;
    partner: string | null;
    amount: string;
    currency: string;
  }[];
  pendingCount: number;
  /** A fájlban szereplő bankszámlák. */
  accounts: { accountNumber: string; currency: string }[];
  /** A fájl könyvelési hónapjai, `ÉÉÉÉ-HH` alakban, növekvően. */
  months: string[];
}

export const MISSING_INVOICE_ITEM_STATES = [
  "FOUND",
  /** Párosítva, de csak NAV-adat van: az eredeti (PDF vagy papír) kell. */
  "ORIGINAL_MISSING",
  "NOT_MATCHED",
  "NO_INVOICE",
  "NOT_COMPANY",
  "PROFORMA_ONLY",
  /**
   * Ugyanaz a számla (azonos fájl vagy azonos számlaszám) két terheléshez is
   * párosítva: valószínűleg kétszer fizettük (acrobot 25636). Egyik sem Megvan.
   */
  "DOUBLE_PAID",
  "NO_INVOICE_NEEDED",
  /**
   * SZTORNÓZOTT VÁSÁRLÁS (acrobot 25933): a partner jóváírót adott ki a teljes
   * összegre, számla nem kell, a visszatérítés még a határidőn belül van. A
   * Nem kell számla mellé számít.
   */
  "REFUND_EXPECTED",
  /**
   * Sztornózva, de a visszatérítés a jóváíró keltétől 30 napig nem jött meg:
   * a Nincs számla mellé kerül, hogy ne maradjon csendben.
   */
  "REFUND_MISSING",
  /**
   * GYŰJTŐSZÁMLÁRA VÁR (Balázs, 2026-11-15): kártyás fizetés egy olyan
   * partnernek, akinek a havi gyűjtőszámlája egy korábbi hónapban már
   * párosodott, és a vásárlás hónapjának számlája a határidején (a következő
   * hónap 5-e) belül még jöhet. Nem hiány, de a hónap sem kész.
   */
  "AWAITING_COLLECTOR",
  /**
   * A SZÁMLA MEGVAN ÉS A BANKKAL PÁROSÍTVA, DE A PDF-JE HIÁNYZIK (Balázs, 2026-12-01 07:53 UTC, OS szál; acrobot 64088): a könyvelői csomagban a
   * számla fájlja nem szerepel (nincs fájl, nem PDF, vagy a feed csak az adatsort hozta). A hónap lapja SZÁMOLJA, a Hiányzik fülön áll, és ugyanazt a
   * csomag-mérést használja, mint a sárga sáv: a kettő nem térhet el. A párosító nem adja; a hónap lapja a Megvan sorból képezi.
   */
  "PDF_MISSING",
] as const;
export type MissingInvoiceItemState =
  (typeof MISSING_INVOICE_ITEM_STATES)[number];

/**
 * AZ ÁLLAPOT FELIRATA: a felület és a hiánylista (xlsx) ugyanazt a szót
 * mutatja, ezért egy helyen áll.
 */
export const MISSING_INVOICE_STATE_LABELS: Readonly<
  Record<MissingInvoiceItemState, string>
> = {
  FOUND: "Megvan",
  ORIGINAL_MISSING: "Eredeti hiányzik",
  NOT_MATCHED: "Nem párosodott",
  NO_INVOICE: "Nincs számla",
  NOT_COMPANY: "Nem a cégre szól",
  PROFORMA_ONLY: "Csak díjbekérő",
  DOUBLE_PAID: "Kétszer fizetett számla",
  NO_INVOICE_NEEDED: "Nem kell számla",
  REFUND_EXPECTED: "Sztornózva, visszatérítés várható",
  REFUND_MISSING: "Visszatérítés elmaradt",
  AWAITING_COLLECTOR: "Gyűjtőszámlára vár",
  PDF_MISSING: "PDF hiányzik",
};

export const MISSING_INVOICE_MONTH_STATUSES = [
  "READY",
  "INCOMPLETE",
  "STATEMENT_MISSING",
  "STATEMENT_PARTIAL",
] as const;
export type MissingInvoiceMonthStatus =
  (typeof MISSING_INVOICE_MONTH_STATUSES)[number];

export const MISSING_INVOICE_CATEGORIES = [
  "INTERNAL_TRANSFER",
  "BANK_FEE",
  "TAX",
  "PAYROLL",
  "LOAN",
  "CASH_WITHDRAWAL",
  "CUSTOMER_REFUND",
  "INSURANCE",
  "CARD_SUBSCRIPTION",
  "FOREIGN_SUPPLIER",
  "DOMESTIC_SUPPLIER",
  "UNCERTAIN",
] as const;
export type MissingInvoiceCategory =
  (typeof MISSING_INVOICE_CATEGORIES)[number];

/** A kategória felirata, ugyanúgy közösen (lásd az állapotét). */
export const MISSING_INVOICE_CATEGORY_LABELS: Readonly<
  Record<MissingInvoiceCategory, string>
> = {
  DOMESTIC_SUPPLIER: "Magyar szállító",
  FOREIGN_SUPPLIER: "Külföldi szállító",
  CARD_SUBSCRIPTION: "Kártyás előfizetés",
  INSURANCE: "Biztosítás",
  UNCERTAIN: "Bizonytalan",
  TAX: "Adó",
  PAYROLL: "Munkabér",
  BANK_FEE: "Banki díj",
  INTERNAL_TRANSFER: "Belső átvezetés",
  LOAN: "Kölcsön",
  CASH_WITHDRAWAL: "Készpénzfelvétel",
  CUSTOMER_REFUND: "Vevői visszatérítés",
};

export const MISSING_INVOICE_TABS = [
  "MISSING",
  "NOT_MATCHED",
  "FOUND",
  "NO_INVOICE_NEEDED",
  "ALL",
] as const;
export type MissingInvoiceTab = (typeof MISSING_INVOICE_TABS)[number];

export type MissingInvoiceDocumentSource =
  | "NAV"
  | "MAILBOX"
  | "UPLOAD"
  | "DRIVE"
  | "SETTLEMENT"
  | "PREMIUM_NOTICE"
  /** A Számlázz.hu bejövő számla-továbbítása (acrobot 25686). */
  | "SZAMLAZZ";

export interface MissingInvoiceMonth {
  /** `ÉÉÉÉ-HH` */
  month: string;
  /** Terhelések, a Nem kell számla nélkül. */
  debitCount: number;
  found: number;
  /** Eredeti hiányzik: a számla ismert, az eredeti PDF vagy a papír kell. */
  originalMissing: number;
  notMatched: number;
  /** Nincs számla + Nem a cégre szól + Csak díjbekérő. */
  noInvoice: number;
  noInvoiceNeeded: number;
  /**
   * A Nem párosodott és a Nincs számla sorok HUF-összege, tizedes szöveg. Az
   * Eredeti hiányzik NEM számít bele: ott a számla ismert, csak az eredeti kell.
   */
  missingAmountHuf: string;
  status: MissingInvoiceMonthStatus;
  /** A bankszámlák neve, amelyekhez erre a hónapra nincs kivonat. */
  missingStatementAccounts: string[];
}

export interface MissingInvoiceMonthsResponse {
  company: { name: string; taxNumber: string };
  /** A legújabb elöl. */
  months: MissingInvoiceMonth[];
}

export interface MissingInvoiceItem {
  id: string;
  /** `ÉÉÉÉ-HH-NN` */
  bookingDate: string;
  account: { id: string; name: string };
  partner: string | null;
  narrative: string;
  /** A könyvelt összeg, előjel nélkül, a bankszámla pénznemében. */
  amount: string;
  currency: string;
  original: { amount: string; currency: string } | null;
  category: MissingInvoiceCategory;
  categoryRule: string;
  categoryOverridden: boolean;
  state: MissingInvoiceItemState;
  document: {
    id: string;
    number: string;
    source: MissingInvoiceDocumentSource;
  } | null;
  matchedBy: "RULE" | "MANUAL" | null;
  /**
   * MINDEN párosított számla száma (a `document` csak az első). Több számla egy
   * utalásban, ha a közlemény megnevezi őket (acrobot 25610).
   */
  documentNumbers: string[];
  /**
   * Hány, ehhez a terheléshez illő dokumentum vár a Javasolt számlák között (kártya 3e166786): a sor jelzése. Csak párosítatlan
   * terhelésnél, és csak a havi listán; hiányzik, ha nem számolták.
   */
  pendingSuggestionCount?: number;
  /**
   * A közlemény által megnevezett, de hiányzó számlák NÉV SZERINT (Balázs: „ki
   * kellene írni melyik hiányzik”): aminek nincs eredetije, vagy semmilyen
   * dokumentuma. Ha nem üres, a tétel nem Megvan.
   */
  missingNumbers: string[];
  /**
   * A terhelés mínusz a párosított számlák összege, ha a kerekítési tűrésen túl
   * eltér (előjeles: negatív, ha a számlák többet tesznek ki). A párosítás áll.
   */
  amountDifference: { amount: string; currency: string } | null;
  /**
   * SZTORNÓZOTT VÁSÁRLÁS (acrobot 25933): a várt visszatérítés összege, a
   * jóváíró száma, a határidő, és ha megjött, a jóváírás napja. Csak a
   * jóváíróval párosított terhelésnél.
   */
  refund: {
    amount: string;
    currency: string;
    creditNoteNumber: string;
    /** `ÉÉÉÉ-HH-NN` */
    due: string;
    /** `ÉÉÉÉ-HH-NN`, vagy `null`, amíg nem jött meg. */
    receivedOn: string | null;
  } | null;
  comment: string | null;
  /**
   * Az eredeti papíron megvan (acrobot 25322): a terhelésen álló kézi jelölés,
   * VAGY a párosított bejövő számlán álló jelölés (Balázs, 2026-11-02).
   */
  paperOriginal: boolean;
  /**
   * A jelölés a TERHELÉSEN áll, tehát itt visszavonható. Hamis, ha csak a
   * párosított számlán áll: azt a Bejövő számlák oldalon lehet visszavonni.
   */
  paperOriginalMarkedHere: boolean;
}

/** A „Mit kell tenni” szöveg kulcsa, az állapotból. */
export const MISSING_INVOICE_ACTIONS = [
  "NONE",
  "PROVIDE_ORIGINAL",
  "PAIR_OR_UPLOAD",
  "REQUEST_INVOICE",
  "REQUEST_REISSUE_TO_COMPANY",
  "REQUEST_FINAL_INVOICE",
  "CHECK_DOUBLE_PAYMENT",
  /** Biztosításnál: díjértesítő (vagy a biztosító számlája) kell (barracuda, 2. csoport). */
  "PROVIDE_PREMIUM_NOTICE",
  /** Sztornózott vásárlás: a visszatérítés elmaradt, vissza kell kérni (acrobot 25933). */
  "CHASE_REFUND",
  /**
   * Nincs a partnertől számla, de az ÖSSZEGE egyezik néhány számláéval (a kiállító neve nem: közvetítőn át fizetés,
   * kártyás vásárlás): előbb azokat kell megnézni, utána kérni a számlát (acrobot 58107 a).
   */
  "CHECK_AMOUNT_CANDIDATES",
  /** A számla megvan és párosított, de a PDF-je hiányzik: csatolni kell (Balázs, 2026-12-01). */
  "ATTACH_PDF",
] as const;
export type MissingInvoiceAction = (typeof MISSING_INVOICE_ACTIONS)[number];

export interface MissingInvoiceCandidate {
  documentId: string;
  number: string;
  /** `ÉÉÉÉ-HH-NN` */
  date: string;
  /** `null`, ahol a forrás nem ad bruttót (hazai postafiók-számla). */
  gross: string | null;
  currency: string;
  source: MissingInvoiceDocumentSource;
  payee: "COMPANY" | "NOT_COMPANY" | "UNKNOWN";
  hasOriginal: boolean;
  /**
   * Igaz, ha a jelölt csak az ÖSSZEG miatt szerepel (a kiállító neve nem egyezik a terhelés partnerével, például
   * kártyás fizetésnél a kereskedő neve): kézi választásra, nem ajánlás.
   */
  amountOnly?: true;
}

/**
 * A párosított számla, amelynek vevőjét kézzel lehet (vagy kellett) jelölni:
 * a szövegréteg nélküli PDF vevője UNKNOWN (acrobot 25633).
 */
export interface MissingInvoicePayeeDocument {
  documentId: string;
  number: string;
  payee: "COMPANY" | "NOT_COMPANY" | "UNKNOWN";
  /** Kézzel jelölték (és ezért kézzel át is jelölhető). */
  marked: boolean;
}

/**
 * AZ EGY DOKUMENTUM ELLENI JELÖLT-VIZSGÁLAT (task os-hianyzo-szamlak-unpaid, a niceshops-eset: egy tárolt számla nem jelent
 * meg jelöltként). Csak olvas: egy terhelésre és egy dokumentum-azonosítóra megmondja, a keresés miért (nem) hozza a dokumentumot.
 * `loaded: false`: a dokumentum a párosítás bemenetében sincs (a betöltés kiszűrte: fizetési emlékeztető vagy egyéb dokumentum
 * fájlneve, a betöltött időtartományon kívüli dátum, olvasat nélküli begyűjtött fájl, a Jev javaslata, egy másik példány ugyanazzal
 * a tartalommal). Egyébként a `checks` mondja meg, melyik feltétel bukik.
 */
export interface MissingInvoiceCandidateDiagnosis {
  loaded: boolean;
  /** Igaz, ha az azonosító egy összevont jelölt MÁSIK azonosítója volt (a jelölt `documentId`-ja más). */
  viaAlias: boolean;
  /**
   * Igaz, ha az azonosító egy BEJÖVŐ SZÁMLA SORÁNAK azonosítója volt (például a csomagellenőrzés `unpaid` listájáé: az
   * `id` ott a sor azonosítója, NEM a tárolt dokumentumé), és a sor forrás-dokumentumára oldódott fel.
   */
  viaBillingRow: boolean;
  /**
   * Miért nincs betöltve (`null`, ha be van töltve): `NO_SUCH_ID` az azonosító sem tárolt dokumentum, sem számlasor;
   * `BILLING_ROW_WITHOUT_SOURCE_DOCUMENT` számlasor, de nincs forrás-dokumentuma; `DOCUMENT_NOT_LOADED` az azonosító egy
   * tárolt dokumentumot (vagy egy sor forrás-dokumentumát) nevez, és az nincs a párosítás bemenetében (a betöltés kiszűrte,
   * lásd fent).
   */
  reason:
    | "NO_SUCH_ID"
    | "BILLING_ROW_WITHOUT_SOURCE_DOCUMENT"
    | "DOCUMENT_NOT_LOADED"
    | null;
  /**
   * A `DOCUMENT_NOT_LOADED` PONTOS OKA: melyik betöltő-feltétel (a lekérdezés szűrője vagy a betöltő) zárta ki a tárolt
   * dokumentumot. Kódok: `AWAITING_REVIEW` (emberi döntésre vár: `reviewState`), `NOT_A_CANDIDATE_KIND` (sem az olvasott
   * ág, sem az eredet nem teszi jelöltté), `UPLOAD_OF_UNPOSTED_PURCHASE`, `COLLECTED_COPY_OF_OTHER_PATH` (ugyanez a fájl
   * más úton is megvan, és az az út esett ki másért), `NO_DATE`, `NO_READING`, `OUT_OF_WINDOW`, `REMINDER_FILE_NAME`,
   * `OTHER_DOCUMENT_FILE_NAME`, `NOT_BOOKABLE_MARK` (a „Nem könyvelendő” jelölés, `detail`: `sourceDocumentId`, `key` vagy
   * `sameKeyAsMarked`). `null`: be van töltve, vagy az ok nem állapítható meg (a dokumentum átment a szűrőkön).
   */
  loaderReason: { code: string; detail: string | null } | null;
  document: {
    documentId: string;
    number: string;
    source: MissingInvoiceDocumentSource;
    date: string;
    gross: string | null;
    currency: string;
    supplierName: string;
    kind: "INVOICE" | "PROFORMA" | "PREMIUM_NOTICE";
    /**
     * A dokumentum azonosságai a párosításban: `sha:<fájl-lenyomat>` és `inv:<számlaszám|szállító>` kulcsok, az
     * összevonás után (a kézzel párosított feltöltés lenyomata is rajta van). A kettős fizetés jelzés két párosítás KÖZÖS
     * azonosságán áll; ez a mező mutatja meg, melyiken. Csak olvas, a fájl tartalma nincs benne.
     */
    identities: string[];
    /** Az összevont jelölt többi azonosítója (a NAV-sor mögötti továbbított számla, a beolvadt feltöltés). */
    aliasIds: string[];
    /**
     * Az összevont jelölt tagjai (a dokumentum, az aliasai, az eredetije) eredettel és `sha256` tartalom-lenyomattal, tartalom
     * és fájlnév nélkül: melyik tag hozta a közös `sha:` azonosságot.
     */
    members: { id: string; origin: string; sha256: string }[];
  } | null;
  checks: {
    /** A számla kelte a fizetés előtti 4 hónap és a következő hónap 15-e között van. */
    inWindow: boolean;
    /** A kiállító neve a terhelés partnerével egyezik (a név szerinti jelölt feltétele). */
    nameMatches: boolean;
    /** A számla pénzneme összevethető a terhelésével (vagy a terhelés eredeti devizájával). */
    currencyComparable: boolean;
    /** Az összeg egyezik (HUF-ban 1 Ft, devizában 5 cent), ha összevethető. */
    amountExact: boolean;
    /** A számlának ismert a bruttó összege. */
    grossKnown: boolean;
    /** Számla (nem díjbekérő vagy díjértesítő): a párosítás a díjbekérőt csak tartalékként használja. */
    isInvoice: boolean;
    /** Más terhelések, amelyeknek a párosításában a dokumentum már szerepel (a szabad jelöltek között nem jelenik meg). */
    pairedWith: string[];
  } | null;
}

/**
 * A JAVASOLT SZÁMLÁK KÖZÖTT VÁRÓ DOKUMENTUM (kártya 3e166786, J1): a begyűjtés eltárolta, de ember még nem hagyta jóvá, ezért NEM jelölt.
 * A Hiányzó számlák sor csak megmutatja, hol vár; az elfogadás a Javasolt számlák lapon történik.
 */
export interface MissingInvoicePendingSuggestion {
  documentId: string;
  /** `UNASSIGNED`: semmi nem kötötte; `SUGGESTED`: a Jev javasolta. */
  state: "UNASSIGNED" | "SUGGESTED";
  fileName: string;
  sender: string | null;
  /** ISO: a levél érkezése (ennek híján a tárolás ideje). */
  receivedAt: string;
  gross: string | null;
  currency: string | null;
  /** `AMOUNT`: a bruttó a terhelés (könyvelt vagy eredeti) összege; `SENDER`: a partner neve a feladó tartományában áll. */
  match: "AMOUNT" | "SENDER";
}

export interface MissingInvoiceItemDetail extends MissingInvoiceItem {
  /** A Javasolt számlák között váró, ehhez a terheléshez illő dokumentumok (kártya 3e166786): jelzés, nem jelölt. */
  pendingSuggestions: MissingInvoicePendingSuggestion[];
  /** A partner ablakba eső, még nem párosított számlái (a drawer jelöltjei). */
  candidates: MissingInvoiceCandidate[];
  /** A párosított számlák közül a kézzel jelölhető vevőjűek. */
  payeeDocuments: MissingInvoicePayeeDocument[];
  action: MissingInvoiceAction;
  /** A „Hiányzó számlák” Drive-mappa, ha a szerveren be van állítva. */
  driveFolderUrl: string | null;
  /**
   * A többi terhelés, amelyhez ugyanez a számla párosítva van (Kétszer
   * fizetett számla, acrobot 25636).
   */
  doublePaidWith: {
    id: string;
    bookingDate: string;
    amount: string;
    currency: string;
  }[];
  /**
   * A TERHELÉS KÉZI PÁROSÍTÁSAI, DOKUMENTUMONKÉNT (Niceshops, acrobot 48739): egy rossz sorra feltöltött fájl egyenként
   * levehető (`DELETE items/:id/match/:documentId`), a többi párosítás marad. A `number` a jelölt-összerakó száma (egy
   * összevont dokumentumnál a közös szám), a `fileName` a feltöltött vagy begyűjtött fájl neve, ha van.
   */
  manualDocuments: {
    documentId: string;
    documentSource: string;
    number: string;
    fileName: string | null;
    pairedAt: string;
  }[];
}

export interface MissingInvoiceMatchInput {
  documentId: string;
}
export interface MissingInvoiceCommentInput {
  comment: string | null;
}
export interface MissingInvoiceCategoryInput {
  /** `null`: a szabály dönt. */
  category: MissingInvoiceCategory | null;
}
export interface MissingInvoicePaperOriginalInput {
  marked: boolean;
}
/**
 * DUPLIKÁTUM-JELÖLÉS (task bank-dupla-import): egy bank-sor az ugyanazon fizetés második példánya
 * (az import dupla tétele). `PUT /missing-invoices/items/:id/duplicate`. A jelölt sort a Hiányzó számlák
 * listái és összegzései kihagyják; a jelölés visszavonható.
 */
export interface MissingInvoiceDuplicateInput {
  marked: boolean;
  /** Melyik sor a pár (nem kötelező; ugyanazon fizetés másik sora). */
  duplicateOfId?: string | null;
}
export interface MissingInvoiceDuplicateResult {
  id: string;
  duplicate: boolean;
}
/** Egy duplikátumnak jelölt sor a visszavonáshoz. */
export interface MissingInvoiceDuplicateItem {
  id: string;
  /** `ÉÉÉÉ-HH-NN` */
  bookingDate: string;
  amount: string;
  currency: string;
  partner: string | null;
  narrative: string;
  /** Mikor jelölték (ISO). */
  markedAt: string;
  /** A pár (ugyanazon fizetés másik sora), ha megadták. */
  duplicateOfId: string | null;
}
export interface MissingInvoiceDuplicatesResponse {
  items: MissingInvoiceDuplicateItem[];
}
export interface MissingInvoicePayeeInput {
  payee: "COMPANY" | "NOT_COMPANY";
}

export interface MissingInvoiceMonthDetail {
  month: string;
  status: MissingInvoiceMonthStatus;
  accounts: {
    id: string;
    name: string;
    accountNumber: string;
    currency: string;
    hasStatement: boolean;
  }[];
  tiles: {
    found: number;
    originalMissing: number;
    notMatched: number;
    noInvoice: number;
    noInvoiceNeeded: number;
    /** Gyűjtőszámlára vár: nem hiány, de a hónap nem kész (Balázs, 2026-11-15). */
    awaitingCollector: number;
    /** Megvan terhelés, aminek a csomagbeli PDF-je hiányzik (a sárga sáv mérése); nincs a Megvan csempében. */
    pdfMissing: number;
  };
  /**
   * A GYŰJTŐSZÁMLÁRA VÁRÓ TÉTELEK PARTNERENKÉNT (Balázs, 2026-11-15, acrobot
   * 53030): hány tétel vár, melyik partnertől, mennyi összegben (HUF-sorok
   * összege, tizedes szöveg). A legtöbb tételes partner elöl.
   */
  awaitingCollector: { partner: string; count: number; amountHuf: string }[];
  items: MissingInvoiceItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

/**
 * A LISTA RENDEZÉSE (Balázs, 2026-11-02 12:49 UTC: „akármelyik szűrésben az
 * oszlopok nevére kattintva lehessen rendezni”). Az oszlopok a képernyőn: Dátum,
 * Partner, Kategória, Összeg, Számla, Forrás, Állapot. A szerver rendez, a lapozás
 * ELŐTT, mert a lista lapozott: a kliens csak a látható oldalt rendezhetné.
 */
export const MISSING_INVOICE_SORT_FIELDS = [
  "date",
  "partner",
  "category",
  "amount",
  "invoice",
  "source",
  "state",
] as const;
export type MissingInvoiceSortField =
  (typeof MISSING_INVOICE_SORT_FIELDS)[number];

export const MISSING_INVOICE_SORT_DIRECTIONS = ["asc", "desc"] as const;
export type MissingInvoiceSortDirection =
  (typeof MISSING_INVOICE_SORT_DIRECTIONS)[number];

/** A számla forrásának felirata, közösen (a rendezés a látott szó szerint megy). */
export const MISSING_INVOICE_SOURCE_LABELS: Readonly<
  Record<MissingInvoiceDocumentSource, string>
> = {
  NAV: "NAV",
  MAILBOX: "Postafiók",
  UPLOAD: "Feltöltés",
  DRIVE: "Drive",
  SETTLEMENT: "Elszámolás",
  PREMIUM_NOTICE: "Díjértesítő",
  SZAMLAZZ: "Számlázz.hu",
};

/**
 * EGY SZÁMLA SORSA A KÖNYVELŐI CSOMAGBAN, ahogy a hónap lapja látja: ugyanabból
 * a döntésből, mint a csomag PDF-je. A lap CSAK A FÁJL FEJLÉCÉT nézi (`%PDF-`),
 * ezért a nem olvasható PDF (UNREADABLE) itt `ATTACHED`: azt csak a csomag
 * építése deríti ki.
 */
export const MISSING_INVOICE_PACKAGE_PDF = [
  "ATTACHED",
  "PAPER",
  "NOT_PDF",
  "NO_FILE",
  "PDF_MISSING",
] as const;
export type MissingInvoicePackagePdf =
  (typeof MISSING_INVOICE_PACKAGE_PDF)[number];

/** Amikor a csomagban a számla PDF-je nem szerepel és papíron sem megvan. */
export const MISSING_INVOICE_PACKAGE_PDF_LACKING: ReadonlySet<MissingInvoicePackagePdf> =
  new Set(["NOT_PDF", "NO_FILE", "PDF_MISSING"]);

/** A csomagellenőrzés egy sora: a hónap egy Megvan terhelése. */
export interface MissingInvoicePackageCheckItem {
  /** A banki terhelés azonosítója (a lista sora). */
  id: string;
  pdf: MissingInvoicePackagePdf;
  /**
   * Hová csatolható a hiányzó PDF: a bejövő számla sorára (`ROW`, a számlák
   * oldalának végpontja) vagy a terhelés fiókjába (`BANK`).
   */
  attach: { kind: "ROW" | "BANK"; id: string };
}

/** A hónap ki nem fizetett bejövő számlája a csomag szerint. */
export interface MissingInvoicePackageUnpaidInvoice {
  /** A bejövő számla sorának azonosítója (PDF-csatolásra). */
  id: string;
  number: string;
  supplier: string;
  /** Tizedes szöveg. */
  amount: string;
  currency: string;
  /** A számla kelte, `ÉÉÉÉ-HH-NN`. */
  date: string;
  pdf: MissingInvoicePackagePdf;
}

/** `GET /missing-invoices/months/:month/package-check` */
export interface MissingInvoicePackageCheck {
  month: string;
  /**
   * Hány csomag-tételnek hiányzik a PDF-je (Megvan terhelés és ki nem fizetett
   * számla együtt): ugyanaz a szám, amit a csomag borítója „PDF hiányzik”,
   * „nem PDF” és „nincs tárolt fájl” sorként mutat.
   */
  lackingCount: number;
  items: MissingInvoicePackageCheckItem[];
  unpaid: MissingInvoicePackageUnpaidInvoice[];
  /**
   * A banki terhelés nélkül rendezett számlák (nulla összeg, jóváíró, utánvét-levonás, a számlán „Fizetve”), amelyeknek a PDF-je
   * hiányzik a csomagból: a `lackingCount` ezeket is számolja, és enélkül egyik listán sem látszanának.
   */
  settledLacking: MissingInvoicePackageUnpaidInvoice[];
}

export interface MissingInvoiceMonthQuery {
  /** `MISSING`: csak azok a tételek, amelyeknek a csomagból hiányzik a PDF-je. */
  packagePdf?: "MISSING";
  tab?: MissingInvoiceTab;
  q?: string;
  category?: MissingInvoiceCategory;
  accountId?: string;
  page?: number;
  pageSize?: number;
  /** Nincs rendezés megadva: az eddigi sorrend marad. */
  sort?: MissingInvoiceSortField;
  /** Rendezésnél az alap növekvő. */
  direction?: MissingInvoiceSortDirection;
}

/**
 * A Jev párosítási javaslata egy terheléshez (`GET .../items/:id/jev-suggestion`).
 * Csak javaslat: az elfogadás a kézi párosítás (`POST .../items/:id/match`).
 */
export interface MissingInvoiceJevSuggestion {
  /** `false`: ki van kapcsolva vagy leállt; a drawer ne kérdezzen többet. */
  enabled: boolean;
  /** A javasolt jelölt `documentId`-je, CSAK látható javaslatnál; különben `null`. */
  documentId: string | null;
  /** A Jev bizonyossága (0..1), csak látható javaslatnál. */
  confidence: number | null;
}

/**
 * A JEV JAVASLATA A BEGYŰJTÉSBŐL (levél-válogatás terv, 4. szelet; acrobot
 * 25803): egy illesztő nélküli levél PDF-je, amit a Jev bejövő számlának látott.
 * Amíg ember nem fogadja el, NEM jelölt a Hiányzó számlák között.
 */
export interface InvoiceCollectionSuggestion {
  documentId: string;
  /**
   * SUGGESTED: a Jev bejövő számlának látta (van bizonyossága). UNASSIGNED: számlának
   * ítélt fájl, amit semmi nem kötött (nincs bizonyosság). Mindkettő döntésre vár.
   */
  state: "SUGGESTED" | "UNASSIGNED";
  fileName: string;
  sender: string | null;
  subject: string | null;
  receivedAt: string | null;
  /**
   * Igaz, ha a `UNASSIGNED` fájl a figyelmeztetési határnál régebben vár
   * döntésre (acrobot 35565). A kor a fájl BEÉRKEZÉSÉTŐL számít (`receivedAt`),
   * és csak annak hiányában a tárolástól: egy újraolvasás a régi fájlt újra
   * tárolja. A Jev javaslata nem lehet régi ebben az értelemben.
   */
  stale: boolean;
  /** A levél feladóját semmi nem igazolja: elfogadás előtt a feladót is nézze meg, aki dönt. */
  senderNotVerified: boolean;
  /** A Jev bizonyossága, 0..1, két tizedesre kerekítve. */
  confidence: number | null;
  decisionRunId: string | null;
  /** Az általános olvasó eredménye, ha volt (számlaszám, szállító, bruttó). */
  invoiceNumber: string | null;
  supplierName: string | null;
  gross: string | null;
  currency: string | null;
  createdAt: string;
  /**
   * MIÉRT MARADT EMBERRE, HA EGY SZÁLLÍTÓI SZABÁLY ILLESZKEDETT (kártya e09190c8): az ok és a szabály neve, a begyűjtés (vagy az
   * újraolvasás) idején. `null`: egy szabály kulcsa sem illeszkedett.
   */
  ruleRefusal: {
    reason: SupplierRuleRefusalCode;
    ruleLabel: string | null;
  } | null;
  /** Az ugyanazon számlaszámú és feladó-tartományú, többször érkezett példányok (egy számlaszám egy sor): a sor "N másolat" jelzése. */
  copies: InvoiceCollectionSuggestionAttachment[];
  /** A számlájához kötött nyugták (nem külön sorok). */
  receipts: InvoiceCollectionSuggestionAttachment[];
  /** A nyitott terhelés, aminek ez a párja (a lista elején), vagy null. */
  debitPair: InvoiceCollectionSuggestionDebitPair | null;
  /** The one open debit whose AMOUNT is this invoice's to the cent, when the supplier could not be recognised (a forwarded mail): a hint, not a pair. */
  amountPair: InvoiceCollectionSuggestionDebitPair | null;
  /** Ha nincs pár (és `amountPair` sem): miért nem. */
  pairNote: InvoiceCollectionSuggestionPairNote | null;
}

/**
 * A SZÁLLÍTÓI SZABÁLY ILLESZKEDETT, DE NEM FOGADOTT EL (kártya e09190c8):
 * - `SENDER_MISMATCH`: más feladótól jött, mint a szabályé;
 * - `UNTRUSTED_NAME_SENDER`: név-szabály, de a PDF a saját továbbítónkon át jött (a név-szabályhoz a szállító saját feladója kell);
 * - `NOT_AUTHENTICATED`: a feladó tartománya nem hitelesített (nincs `dmarc=pass` a Gmail fejlécében, vagy Drive-fájl);
 * - `NEW_CURRENCY`: ebben a pénznemben a szabály még nem fogadott el számlát;
 * - `OUTLIER`: az összeg több, mint az eddig elfogadott legnagyobb háromszorosa;
 * - `NO_AMOUNT`: az összeg nem olvasható;
 * - `SAME_NUMBER`: ugyanilyen számú dokumentum már tárolva van.
 */
export type SupplierRuleRefusalCode =
  | "SENDER_MISMATCH"
  | "UNTRUSTED_NAME_SENDER"
  | "NOT_AUTHENTICATED"
  | "NEW_CURRENCY"
  | "OUTLIER"
  | "NO_AMOUNT"
  | "SAME_NUMBER";

/**
 * A "NEM SZÁMLA" KUPAC OKA (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures): amiért egy begyűjtött PDF nem a Javasolt számlák listára kerül. A tartalom
 * megmarad (visszaállítható); az oka a soron MAGYARUL áll, hogy egy pillantásból látsszon, miért ott van.
 */
export type SuggestionNotInvoiceReason =
  | "ORDER_CONFIRMATION"
  | "PROFORMA"
  | "LEGAL"
  | "OTHER_DOCUMENT"
  | "REMINDER"
  | "UNREADABLE"
  /** Egy elvetett számla másolata vagy nyugtája: nem törlődik, a kupacba kerül, visszaállítható (barracuda, #3133). */
  | "REJECTED_WITH_MAIN"
  /** Egy elvetett számla-javaslat maga: nem törlődik, a kupacba kerül, visszaállítható (Balázs 2026-12-05, t-20261205-nem-szamla-kupac). */
  | "REJECTED"
  /** Nulla végösszegű számla (Google Payments ingyenes kvóta, t-20261202-nulla-osszegu-szamla): nincs mit párosítani. */
  | "ZERO_TOTAL"
  /** Értesítő, munkalap vagy űrlap (GLS kompenzációs értesítő, PO-kérelem munkalappal, bankgarancia-űrlap; t-20261202-javasolt-67-atnezes). */
  | "NOTICE"
  /** A teszt szerver próbacímre terített levele (`[eredeti: ...]` tárgy, t-20261202-teritett-teszt-level): TESZT-számla, soha nem szállítói. */
  | "TEST_REDIRECT";

export const SUGGESTION_NOT_INVOICE_LABELS: Record<
  SuggestionNotInvoiceReason,
  string
> = {
  ORDER_CONFIRMATION: "Rendelés-visszaigazolás",
  PROFORMA: "Díjbekérő",
  LEGAL: "Jogi tájékoztató",
  OTHER_DOCUMENT: "Ajánlat vagy szerződés",
  REMINDER: "Fizetési emlékeztető",
  UNREADABLE: "Olvashatatlan (nincs számlaszám)",
  REJECTED_WITH_MAIN: "Elvetett számla másolata vagy nyugtája",
  REJECTED: "Elvetett számla-javaslat",
  TEST_REDIRECT: "A teszt szerver levele (próbacímre terítve)",
  ZERO_TOTAL: "Nulla összegű számla",
  NOTICE: "Értesítő, munkalap vagy űrlap",
};

/** Egy elem a "Nem számla" kupacban. */
export interface InvoiceCollectionNotInvoice {
  documentId: string;
  fileName: string;
  sender: string | null;
  subject: string | null;
  receivedAt: string | null;
  reason: SuggestionNotInvoiceReason;
  invoiceNumber: string | null;
  gross: string | null;
  currency: string | null;
}

export interface InvoiceCollectionNotInvoiceResponse {
  items: InvoiceCollectionNotInvoice[];
}

/** Egy melléklet a javasolt számla során: a nyugta, vagy az ugyanazon számlaszámú másolat. */
export interface InvoiceCollectionSuggestionAttachment {
  documentId: string;
  fileName: string;
  subject: string | null;
  receivedAt: string | null;
}

/**
 * A TERHELÉS, AMELYNEK A JAVASLAT A PÁRJA (acrobot 64552): a javaslat szállítója ÉS összege egy nyitott (`NOT_MATCHED`) banki terheléssel egyezik. A lista az ilyen sort
 * ELÖL mutatja, jelölve, és a terhelés során a J1 jelzés egy kattintással elfogadhatóvá teszi. A kézi elfogadás elve marad.
 */
export interface InvoiceCollectionSuggestionDebitPair {
  itemId: string;
  month: string;
  bookingDate: string;
  partner: string | null;
  amount: string;
  currency: string;
}

/** Miért NEM párosodott egy javaslat nyitott terheléssel (a sor megmondja): a lap magyarul írja ki. */
export type InvoiceCollectionSuggestionPairNote =
  "NO_OPEN_DEBIT" | "AMOUNT_DIFFERS" | "SEVERAL_AMOUNTS" | "NO_AMOUNT";

export interface InvoiceCollectionSuggestionsResponse {
  items: InvoiceCollectionSuggestion[];
  /** Hány dokumentum áll a "Nem számla" kupacban (a lap füle ezt mutatja). */
  notInvoiceCount: number;
  /** Ennyi napja vár döntésre egy `UNASSIGNED` fájl, mire a lista figyelmeztet. */
  staleAfterDays: number;
  /** Hány `UNASSIGNED` fájl vár a határnál régebben döntésre (a napi számla-ellenőrzés ezt olvassa). */
  staleCount: number;
  /**
   * AZ ISMERT SZÁLLÍTÓ SZABÁLYAINAK KAPCSOLÓJA A FELÜLETNEK (nautilus 58009): a lap a szabály-felületet csak `live` mellett mutatja.
   * `live`: az `INVOICE_SUPPLIER_RULES=live` fut; `amountlessAccepted`: az összeg nélküli PDF-et is elfogadja a szabály.
   */
  supplierRules: { live: boolean; amountlessAccepted: boolean };
}

/**
 * AZ ISMERT SZÁLLÍTÓ SZABÁLYA (PDF-javaslatok 2. útja; acrobot 57881, 57884). Egy szállítót egy ember fogad el egyszer, és a
 * szállító következő PDF-jét a begyűjtés magától elfogadja (naplózva, visszavonhatóan). `TAX`: a PDF-ből kiolvasott
 * adószám/EU-adószám; `NAME`: a szállító jellemző neve a PDF szövegében, csak külső feladóval.
 */
export type SupplierRuleKind = "TAX" | "NAME";

export interface SupplierRuleView {
  id: string;
  kind: SupplierRuleKind;
  /** a szállító neve a lapon: amit az ember beírt, vagy az adószám */
  label: string;
  /** TAX: a normalizált adószám; NAME: a jellemző szavak */
  key: string;
  /** a feladó tartománya, vagy null: megbízott továbbítótól jött (csak TAX) */
  senderDomain: string | null;
  /** pénznemenként a legnagyobb elfogadott bruttó, centben */
  grossCeilings: Record<string, number>;
  acceptedCount: number;
  createdAt: string;
  /** null: él; különben mikor kapcsolták ki */
  disabledAt: string | null;
}

/** Mit tehet az ember egy döntésre váró PDF-fel a szabály létrehozásához (`GET suggestions/:id/rule-preview`). */
export interface SupplierRulePreview {
  documentId: string;
  /** a PDF-ből olvasható normalizált adószám, vagy null: nincs (név alapú szabály kell) */
  taxKey: string | null;
  /** igaz, ha a feladó külső (nem a begyűjtött postafiókunk tartománya): név alapú szabály csak ilyennel él */
  externalSender: boolean;
  senderDomain: string | null;
  /** ugyanattól a külső feladótól álló függő PDF-ek KÜLÖNBÖZŐ adószámot hordoznak: valószínűleg olvasó-hiba, név alapú szabály javasolt */
  taxLooksUnstable: boolean;
  /** hány MÁSIK függő PDF fogadódna el azonnal, ha a szabály létrejönne (a mai szabály-egyeztetéssel) */
  pendingCount: Record<SupplierRuleKind, number>;
  /**
   * Melyik szabály hozható létre ebből a PDF-ből (a szerver döntése, a kliens nem számolja újra): TAX kell hozzá olvasható adószám ÉS
   * ismert, szabályos feladó-tartomány; NAME csak külső feladóval él (saját továbbítótól érkezett PDF-hez csak adószám-szabály lehet).
   */
  canCreate: Record<SupplierRuleKind, boolean>;
}

export interface AcceptWithRuleInput {
  kind: SupplierRuleKind;
  /** a szállító neve a PDF-en: a NAME kulcs forrása (kötelező), TAX-nál a lapon látszó név */
  vendorName?: string;
  /** a függő, a szabály alá eső többi PDF-et is elfogadja (az ember megerősítésével) */
  alsoPending?: boolean;
}

export interface AcceptWithRuleResult {
  ruleId: string;
  /** hamis: már élt ugyanilyen szabály, azt használtuk */
  created: boolean;
  /** hány további függő PDF fogadódott el a szabály alapján */
  alsoAccepted: number;
}

/** Egy, a szabály nevén elfogadott PDF a visszavonás listájához. */
export interface AutoAcceptedView {
  documentId: string;
  fileName: string;
  sender: string | null;
  receivedAt: string | null;
  acceptedAt: string;
  ruleId: string;
  invoiceNumber: string | null;
  gross: string | null;
  currency: string | null;
  /** true: the collector accepted it by itself (no user); false: a person confirmed it in a rule's batch (task os-gyujto-di-szabalyok). */
  automatic: boolean;
}

/** A visszavonás eredménye: UNDONE, vagy IN_USE (közben párosult/csatolták: előbb azt kell visszavonni). */
export type AutoAcceptUndoResult = "UNDONE" | "IN_USE";

/** A javaslat sorsa: elfogadva jelölt lesz, elvetve a dokumentum törlődik. */
export type InvoiceCollectionSuggestionDecision = "ACCEPT" | "REJECT";

/**
 * A BANKI ADAT ELŐTT ÉRKEZETT JAVASLATOK (task os-javaslat-tomeges-elvetes, acrobot 70057): az első banki terhelés hónapjának első napja
 * (`YYYY-MM-DD`, vagy `null`, ha nincs banki adat), és hány döntésre váró (`UNASSIGNED`) javaslat érkezett előtte. Azokhoz terhelés soha nem
 * párosodhat: Balázs a 2026-08-ig tartó hónapokat lezártnak mondta (2026-10-01).
 */
export interface InvoiceCollectionBeforeBankData {
  before: string | null;
  count: number;
}

/** Az elvetés dátuma: az ennél korábban érkezett javaslatok mennek a „Nem számla” kupacba. */
export interface InvoiceCollectionRejectBeforeInput {
  before: string;
}

export interface InvoiceCollectionRejectBeforeResult {
  /** ennyi került a kupacba (egyenként visszaállítható) */
  rejected: number;
  /** ennyiről közben már döntöttek: kimaradt */
  skipped: number;
}

/**
 * A GYŰJTŐ ÍTÉLETEI (acrobot 35522, J55388): amit a levélgyűjtő egy fájlra
 * döntött. A tartalom nem szerepel benne, és a nem tárolt fájloké (UNMATCHED,
 * NOT_INVOICE, ...) nincs is meg az adatbázisban: csak az ítélet marad.
 *
 *   STORED       tárolva, jelölt a párosításhoz
 *   SUGGESTED    tárolva, a Jev bejövő számlának látta, döntésre vár
 *   UNMATCHED    számlának látszik, de semmi nem kötötte; újraolvasódik
 *   NOT_INVOICE  nem számla (nincs számla-szó, emlékeztető, szerződés, ajánlat)
 *   OWN_INVOICE  a saját kimenő számlánk
 *   DUPLICATE    azonos tartalom már tárolva van
 *   TOO_LARGE    a melléklet a méretkorlát felett van
 *   UNREADABLE   nem PDF, vagy a szövege nem olvasható ki
 */
export const INVOICE_COLLECTION_ITEM_VERDICTS = [
  "STORED",
  "SUGGESTED",
  "UNMATCHED",
  "NOT_INVOICE",
  "OWN_INVOICE",
  "DUPLICATE",
  "TOO_LARGE",
  "UNREADABLE",
] as const;
export type InvoiceCollectionItemVerdict =
  (typeof INVOICE_COLLECTION_ITEM_VERDICTS)[number];

export const INVOICE_COLLECTION_ITEM_SOURCES = [
  "INFO_MAIL",
  "BALAZS_MAIL",
  "DRIVE",
] as const;
export type InvoiceCollectionItemSource =
  (typeof INVOICE_COLLECTION_ITEM_SOURCES)[number];

/**
 * AZ ÍTÉLET OKA (task os-hianyzo-szamlak-unpaid): melyik feltétel döntött. UNMATCHED mellett:
 *   NO_TEXT_LAYER           szkennelt PDF, nincs szövegrétege (a fájlnév vagy a tárgy mondja, hogy számla)
 *   NO_NUMBER_READ          a szövegből nem olvasható ki számlaszám
 *   NUMBER_NOT_KNOWN        van olvasott szám, de nem ismert (NAV, Számlázz.hu feed, beszerzés), és nincs banki hivatkozás vagy kártyás fizetés
 *   NUMBER_NOT_CORROBORATED az ismert szám áll a szövegben, de a második jel (összeg, szállító neve, feladó) hiányzik
 *   SENDER_NOT_VERIFIED     magától kötődne, de a levél feladóját semmi nem igazolja: ember dönt (Javasolt számlák)
 * Más ítéletek mellett:
 *   NOT_PDF_FILE, PDF_TEXT_FAILED                  (UNREADABLE)
 *   NO_INVOICE_WORDS, REMINDER, OTHER_DOCUMENT     (NOT_INVOICE)
 *   OWN_ACCOUNT_IN_TEXT                            (OWN_INVOICE)
 *   SAME_CONTENT                                   (DUPLICATE)
 */
export const INVOICE_COLLECTION_REASONS = [
  "NO_TEXT_LAYER",
  "NO_NUMBER_READ",
  "NUMBER_NOT_KNOWN",
  "NUMBER_NOT_CORROBORATED",
  "SENDER_NOT_VERIFIED",
  "NOT_PDF_FILE",
  "PDF_TEXT_FAILED",
  "NO_INVOICE_WORDS",
  "REMINDER",
  "OTHER_DOCUMENT",
  "OWN_ACCOUNT_IN_TEXT",
  "SAME_CONTENT",
] as const;
export type InvoiceCollectionReason =
  (typeof INVOICE_COLLECTION_REASONS)[number];

export interface InvoiceCollectionItemRow {
  id: string;
  source: InvoiceCollectionItemSource;
  /**
   * A Gmail-levél vagy a Drive-fájl azonosítója. `null`: a balazs@ postafiók NEM
   * tárolt fájljánál nem adjuk ki (barracuda #1827: a postafiók Balázs saját
   * levelezése, a jog `finance.view`, tehát egy nem számla melléklet neve és
   * levélazonosítója nem megy ki mindenkinek).
   */
  externalId: string | null;
  /** A fájl neve; `null` ugyanott, ahol az `externalId`. */
  fileName: string | null;
  verdict: InvoiceCollectionItemVerdict;
  /** Csak tárolt fájlnál (STORED, SUGGESTED). */
  documentId: string | null;
  /** Az ítélet oka; `null`: tárolt fájl, vagy az ok bevezetése előtti sor (a nap első futása újraírja az UNMATCHED-et). Nem tartalom: a balazs@ sornál is kimegy. */
  reason: InvoiceCollectionReason | null;
  createdAt: string;
}

/**
 * EGY BEGYŰJTŐ FUTÁS (acrobot 49579): a szabály-verzió emelése után ebből látszik, lefutott-e az újraolvasás, és mit
 * hozott. Csak az állapot és a darabszámok, tartalom nincs benne.
 */
export interface InvoiceCollectionRunRow {
  id: string;
  /** RUNNING, SUCCEEDED, FAILED (a szinkron-futások közös állapota) */
  status: string;
  /** SCHEDULED, MANUAL, ... */
  trigger: string;
  startedAt: string;
  completedAt: string | null;
  /** a futás szabály-változata (`INVOICE_COLLECTION_RULES_VERSION`); `null`: a mező bevezetése előtti futás */
  rulesVersion: string | null;
  errorCode: string | null;
  counts: {
    filesSeen: number;
    storedCount: number;
    notInvoiceCount: number;
    unmatchedCount: number;
    ownInvoiceCount: number;
    suggestedCount: number;
    duplicateCount: number;
    failedCount: number;
  };
}

/** `GET /missing-invoices/collection-runs` */
export interface InvoiceCollectionRunsResponse {
  items: InvoiceCollectionRunRow[];
  limit: number;
}

export interface InvoiceCollectionItemsResponse {
  items: InvoiceCollectionItemRow[];
  /** Ítéletenként a darabszám a kért forrásra, a verdikt-szűrőtől FÜGGETLENÜL. */
  counts: Record<InvoiceCollectionItemVerdict, number>;
  limit: number;
  /** Igaz, ha több sor van, mint amennyit a `limit` enged. */
  truncated: boolean;
  /** A következő oldal kezdete (`before=<ez>`), csonka listánál; `null` az utolsó oldalon. */
  nextBefore?: string | null;
}
