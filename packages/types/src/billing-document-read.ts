import type {
  BillingDocumentStatus,
  BillingDocumentType,
  BillingEmailStatus,
  InvoiceFormat,
} from "./billing-document.js";
import type { DecimalText } from "./billing-document-amounts.js";
import type { BillingPaymentState } from "./billing-payment-state.js";

/**
 * A SZÁMLÁZÁS OLVASÓ OLDALA DRÓTON: a lista, a részletek bővítése és a
 * kiküldés bemenete (Számlázás v0.1). A szerződés:
 * `agents/nautilus/megosztas/szamlazas-kiallitas-lista-reszletek-vegpontok.md`.
 * A végpontok nautilusé, a felület murenáé; ez a fájl az, amire mindkettő köt,
 * hogy az alakot ne kelljen kétszer leírni.
 */

/** A lista lapmérete: alapértelmezés és felső határ (szerződés, lista). */
export const BILLING_DOCUMENT_LIST_PAGE_SIZE = {
  default: 25,
  max: 100,
} as const;

/** `GET /billing/documents` lekérdezés-paraméterei, már értelmezve. */
/** Egy számlaszám-előtag a szűrő választékában. */
export interface BillingNumberPrefixFacet {
  prefix: string;
  count: number;
}

export interface BillingDocumentListQuery {
  /** 1-től; alapértelmezés 1. */
  page?: number;
  /** 1..100; alapértelmezés 25. */
  pageSize?: number;
  /**
   * Bizonylatszám, vevő neve, hivatkozás vagy belső azonosító; részleges
   * egyezés, a kis- és nagybetű mindegy.
   */
  q?: string;
  documentType?: BillingDocumentType;
  invoiceFormat?: InvoiceFormat;
  status?: BillingDocumentStatus;
  emailStatus?: BillingEmailStatus;
  /**
   * Honnan jön a bizonylat: a mieink (OWN), a Számlázz.hu-ból kapott külsők
   * (EXTERNAL); hiányzó: mind (Balázs szűrője, acrobot 25812).
   */
  origin?: BillingDocumentOrigin;
  /**
   * A KIÁLLÍTÁS NAPJA (kelt) `YYYY-MM-DD`, mindkét vég benne, budapesti naptári napokkal (Luca, 2026-11-04: a
   * bejövő listához hasonló szűrő). A vázlatnak nincs kiállítási napja, ezért dátum-szűrővel nem jelenik meg.
   */
  from?: string;
  to?: string;
  /**
   * A fizetési mód szövege, ahogy a bizonylaton áll („Átutalás”); kis- és nagybetű mindegy, pontos egyezés. A
   * választék a válasz `facets.paymentMethods` listája.
   */
  paymentMethod?: string;
  /**
   * A KIFIZETETTSÉG SZŰRŐJE (Balázs, 2026-11-04: „Fizetve, Nincs fizetve szűrés”): `PAID` a fizetett sorok, `UNPAID` a
   * nem fizetettek, ide ESIK A RÉSZBEN FIZETETT is (a lista külön jelöli, de a kérdés „kifizették-e”). Amiről nincs adat
   * (`UNKNOWN`, vagy a saját számla forrás nélkül: `null`), egyik szűrőbe sem kerül, a „mind” mutatja.
   */
  paymentState?: BillingListPaymentFilter;
  /**
   * A SZÁMLASZÁM ELŐTAGJA (Luca, 2026-12-16): vesszővel elválasztott előtagok (`ACRW,E-CRPR`), többes választás. Az előtag a szám elején álló
   * betűcsoport, a kötőjellel kapcsolt betűcsoportokkal együtt (`ACRW-2026/00515` → `ACRW`, `E-CRPR-2026-7` → `E-CRPR`); a választék a válasz
   * `facets.numberPrefixes` listája (a meglévő sorokból gyűjtve, nincs beégetve). A szám nélküli sor (vázlat) előtag-szűrővel nem jön.
   */
  numberPrefix?: string;
  /** A rendezett oszlop és az irány (`BILLING_LIST_SORT_FIELDS`); nélkülük az eddigi sorrend (kelt szerint csökkenő, a vázlat elöl). */
  sort?: BillingListSortField;
  direction?: "asc" | "desc";
}

/**
 * A NYUGTA-LISTA RENDEZHETŐ OSZLOPAI (Balázs kérése, kártya 2f6369a4): a lista egy nap nyugtáit mutatja, 50-esével lapozva, ezért a rendezés
 * szerveroldali, az egy tábla közvetlen oszlopaira (a fizetési mód és az állapot számolt, azok nem). Az alap: kelt szerint csökkenő.
 */
export const CASH_REGISTER_RECEIPT_SORT_FIELDS = [
  "issuedAt",
  "total",
  "receiptNumber",
] as const;
export type CashRegisterReceiptSortField =
  (typeof CASH_REGISTER_RECEIPT_SORT_FIELDS)[number];

/**
 * A KIMENŐ LISTA RENDEZHETŐ OSZLOPAI (Balázs kérése, kártya 2f6369a4): a lista KÉT forrásból áll össze (a saját `Invoice` és a Számlázz.hu
 * feedje), mindkettő az adatbázisban rendez, és az összefésülés ugyanazzal a szabállyal fésül. Ezért csak olyan mező szerepelhet itt, ami
 * MINDKÉT táblában ugyanaz a szám vagy nap: a kiállítás napja, a határidő és a bruttó összeg. A szöveges oszlopok (vevő, bizonylatszám,
 * fizetési mód) nem: a két tábla szövegét a Postgres kollációja rendezné, az összefésülés JS-ben másként, és a lista rossz sorrendet
 * mutatna. Azok egy egységes lekérdezést kérnek, külön munka.
 */
export const BILLING_LIST_SORT_FIELDS = [
  "issueDate",
  "dueDate",
  "grossAmount",
] as const;
export type BillingListSortField = (typeof BILLING_LIST_SORT_FIELDS)[number];

/** A kimenő lista fizetés-szűrőjének két értéke; hiányzó: mind. */
export const BILLING_LIST_PAYMENT_FILTERS = ["PAID", "UNPAID"] as const;
export type BillingListPaymentFilter =
  (typeof BILLING_LIST_PAYMENT_FILTERS)[number];

/**
 * A BIZONYLAT EREDETE. A külső a Számlázz.hu-ból kapott kimenő számla (egy
 * másik számlázóban készült, a Számlázz.hu csak továbbította): csak olvasható,
 * PDF nincs hozzá (acrobot 25812).
 */
export const BILLING_DOCUMENT_ORIGINS = ["OWN", "EXTERNAL"] as const;
export type BillingDocumentOrigin = (typeof BILLING_DOCUMENT_ORIGINS)[number];

/**
 * A TIG-SZÁMLA PISZKOZAT HELYE (Luca kérése, acrobot 61225; KT-2026-009): a lista a piszkozatot a számlázás saját vázlatai mellett
 * mutatja, de a sora a szerviz munka (`serviceJobId`, `jobKind`) vagy a megrendelés (`partnerOrderId`) lapjára visz, mert a tétel az
 * igazolásból jön, nem szerkeszthető, és ott van a "Piszkozat törlése" és az újra elkészítés.
 */
export interface BillingMaintenanceDraftLink {
  serviceJobId: string | null;
  /** `MAINTENANCE` a karbantartási lapnak, `REPAIR` a hibajegynek; a megrendeléses TIG-nél `null`. */
  jobKind: "MAINTENANCE" | "REPAIR" | null;
  partnerOrderId: string | null;
  certificateNumber: string;
}

/**
 * A sor kattintásának célja (brief 24. pont): vázlatnál a szerkesztő, minden
 * más állapotban a részletek.
 */
export type BillingDocumentListTarget =
  | "EDITOR"
  | "DETAIL"
  /** A külső bizonylat csak olvasható adatlapja (acrobot 25812). */
  | "EXTERNAL_DETAIL";

/**
 * A SZÁMLÁZÁS LISTA ÚTVONALAI, EGY HELYEN (T2.2): a lista soraira és a globális keresés találataira
 * ugyanaz a szabály vezet. Eddig a webes lista és a kereső két külön helyen írta volna le; egy új
 * állapot (`opens`) ott dőlne el, ahol éppen nézik. A szerver mondja meg, mire nyílik a sor
 * (`opens`), az útvonal ebből következik.
 */
export const BILLING_LIST_PATH = "/penzugy/szamlazas";

export function billingDocumentPath(item: {
  id: string;
  opens: BillingDocumentListTarget;
  maintenanceDraft?: BillingMaintenanceDraftLink | null;
  stornoOf?: string | null;
}): string {
  // a saját sztornónak nincs saját lapja: az eredeti számla lapja mutatja (a sztornót és a PDF-jét)
  if (item.stornoOf) return `${BILLING_LIST_PATH}/${item.stornoOf}`;
  // a TIG piszkozat NEM számlázási szerkesztő-vázlat: a tétele az igazolásból jön, ezért a saját panelje (a szerviz munka vagy a
  // megrendelés lapja) a hely, ahol törölhető és újra elkészíthető
  const draft = item.maintenanceDraft;
  if (draft?.partnerOrderId) return `/megrendelesek/${draft.partnerOrderId}`;
  if (draft?.serviceJobId)
    return draft.jobKind === "MAINTENANCE"
      ? `/szerviz/karbantartas/${draft.serviceJobId}`
      : `/szerviz/hibajegyek/${draft.serviceJobId}`;
  if (item.opens === "EDITOR")
    return `${BILLING_LIST_PATH}/${item.id}/szerkesztes`;
  // a Számlázz.hu-ból kapott külső bizonylat: csak olvasható adatlap (acrobot 25812)
  if (item.opens === "EXTERNAL_DETAIL")
    return `${BILLING_LIST_PATH}/kulso/${item.id}`;
  return `${BILLING_LIST_PATH}/${item.id}`;
}

/** A bejövő számla adatlapja (a lista sorának azonosítója, `IncomingBillingDocument.id`). */
export function incomingDocumentPath(id: string): string {
  return `${BILLING_LIST_PATH}/bejovo/${id}`;
}

export interface BillingDocumentListItem {
  /** Az `Invoice.id`, a megnyitás kulcsa. */
  id: string;
  documentType: BillingDocumentType;
  /** `null`, ahol a formátum nem értelmezett (a cellában "—"). */
  invoiceFormat: InvoiceFormat | null;
  /** Vázlatnál `null`. */
  documentNumber: string | null;
  /** Kiállított sornál a vevő-pillanatképből, vázlatnál a partner mai nevéből. */
  customerName: string;
  /**
   * A NÉV A WEBSHOP-RENDELÉSBŐL JÖTT (Balázs, 2026-10-02 11:16 UTC): a külső,
   * adószám nélküli (magánszemélyes) számlán a feed a nevet elrejti, a
   * rendelés-tükör (`SalesOrder.buyerName`) viszont ismeri. Csak akkor `true`.
   */
  customerNameFromOrder?: boolean;
  /** `YYYY-MM-DD`; vázlatnál `null`. */
  issueDate: string | null;
  /** `YYYY-MM-DD` */
  dueDate: string | null;
  /** Tizedes szöveg; HUF-nál a Számlázz.hu egész forintja. */
  grossAmount: DecimalText;
  /**
   * A NETTÓ ÉS AZ ÁFA A BRUTTÓ MELLETT (Luca, 2026-11-04): a bejövő listával azonos hármas. Kiállított sornál a
   * tárolt érték, vázlatnál a tételekből a bruttóval azonos szabállyal számolt; `null`, ha nem számolható.
   */
  netAmount: DecimalText | null;
  vatAmount: DecimalText | null;
  /** A fizetési mód szövege, ahogy a bizonylaton áll; `null`, ha nincs megadva. */
  paymentMethod: string | null;
  currency: string;
  status: BillingDocumentStatus;
  emailStatus: BillingEmailStatus | null;
  /** A legutóbbi sikeres kiküldés ideje (ISO; kártya ac1ac9b8); a külső soron és kiküldés nélkül hiányzik vagy `null`. */
  emailSentAt?: string | null;
  /** The last send got no answer: `emailStatus` is FAILED, but the letter may have arrived. */
  emailUnanswered?: true;
  /** A saját sztornó során az eredeti számla (`Invoice.id`): a sor annak a lapjára nyit. Máshol hiányzik. */
  stornoOf?: string | null;
  opens: BillingDocumentListTarget;
  /** Csak a TIG-számla piszkozatán: hová vigyen a sor (lásd `BillingMaintenanceDraftLink`); a többi soron hiányzik. */
  maintenanceDraft?: BillingMaintenanceDraftLink | null;
  origin: BillingDocumentOrigin;
  /**
   * Külső bizonylatnál a Számlázz.hu bizonylattípusának felirata (Számla,
   * Sztornó számla, ...), ismeretlen kódnál maga a kód; a mieinknél `null`.
   */
  externalKindLabel: string | null;
  /**
   * Külső bizonylatnál honnan jött: a Számlázz.hu feedjéből vagy az OTP eBIZ
   * szinkronjából (2026-10-02); a mieinknél hiányzik vagy `null`.
   */
  externalSource?: ExternalBillingSource | null;
  /**
   * A KIFIZETETTSÉG (Balázs, GLS szál, 2026-10-01), a bejövő listával azonos
   * mezőnevekkel és számítással (`paymentStateOf`). `null`: nincs forrásunk
   * rá (a saját bizonylat), vagy nem fizetendő (sztornózott számla).
   */
  paymentState: BillingPaymentState | null;
  /** A kifizetések összege; `paymentState` `null`-jánál `null`. */
  paidAmount: DecimalText | null;
  /** `YYYY-MM-DD`, a legkésőbbi kifizetés. */
  lastPaymentDate: string | null;
  /**
   * HONNAN TUDJUK (acrobot 25938): `SZAMLAZZ` = a Számlázz.hu kifizetés-adata
   * (vagy kimenőn a hiánya, átutalásnál); `CARD_AT_ORDER` / `CASH_AT_ORDER` =
   * kártyával vagy készpénzzel fizetve a rendeléskor, a Számlázz.hu-ban nincs
   * rögzítve. `null`, ahol a `paymentState` is az, vagy ismeretlen.
   */
  paymentSource: BillingPaymentSource | null;
  /**
   * A saját számla sztornózva van: az OS-ben (kiállított sztornó) vagy a
   * Számlázz.hu felületén (a feed ikre mondja). A külső sornál hiányzik.
   */
  cancelled?: boolean;
  /**
   * MEGVAN-E A PDF (Balázs, 2026-10-21: „látszódjon, hogy megvan a pdf”), ugyanúgy, ahogy a havi
   * könyvelői csomag látja: a saját számlánál a tárolt PDF, a külsőnél a feed-sor PDF-je (a Számlázz.hu
   * letöltés vagy az eBIZ szinkron tölti). `null`: nem kiállított bizonylat, PDF nem várható.
   */
  pdf: BillingDocumentPdfState | null;
  /**
   * „PAPÍRON MEGVAN” (Balázs, 2026-11-03): a számla papíron is megvan, ezért a PDF-je nem kerül a havi
   * kimenő csomagba. Kézzel jelölt, visszavonható; csak `true`-ként áll.
   */
  paperOriginal?: boolean;
}

export interface BillingDocumentPdfState {
  available: boolean;
  /**
   * Ha nincs PDF: a letöltés hibakódja (pl. `SZAMLAZZ_PDF_REJECTED_7`), saját számlánál
   * `OWN_PDF_NOT_STORED`; `null`, ha a letöltés még nem próbálta meg.
   */
  missingReason: string | null;
}

/**
 * HONNAN TUDJUK A KIFIZETÉST: a Számlázz.hu rögzítette; a vevő a rendeléskor
 * kártyával vagy készpénzzel fizetett; vagy a SimplePay elszámolás-sora mondja
 * meg (a rendelésszám szerint), és ha abban visszatérítés is van, azt jelöljük
 * (acrobot 25979).
 */
/**
 * Egy külső kimenő bizonylat forrása. A `NAV` a NAV Online Számla kimenő lekérdezéséből jött sor (kártya 785dfea6): csak a számla
 * LÉTEZÉSÉT tudjuk belőle (szám, kelt, összeg, vevő), fizetést és PDF-et nem; a Számlázz.hu és az eBIZ átveszi, ha ugyanazt hozza.
 */
export type ExternalBillingSource = "SZAMLAZZ" | "EBIZ" | "NAV";

export type BillingPaymentSource =
  | "SZAMLAZZ"
  /** Az OTP eBIZ saját fizetési állapota (2026-10-02). */
  | "EBIZ"
  | "CARD_AT_ORDER"
  | "CASH_AT_ORDER"
  /** ajándékkártyával fizetve a rendeléskor: nem bankkártya, banki tétel nem tartozik hozzá (kártya 50df4bfe) */
  | "GIFT_CARD_AT_ORDER"
  | "SIMPLEPAY"
  | "SIMPLEPAY_REFUNDED"
  // a saját, a Számlázz.hu-ba beírt jelölésünk (OutgoingPaymentMark), amíg a
  // feed nem hozza a fizetést (acrobot 26027)
  | "MARK_GLS_COD"
  | "MARK_SIMPLEPAY"
  | "MARK_FOXPOST"
  /** a kimenő számla oldalán kézzel rögzített kifizetés (2026-11-04) */
  | "MARK_MANUAL"
  /** egy banki jóváírás több saját számlára, a közleményből (kártya aeddb2c3) */
  | "MARK_BANK_TRANSFER"
  /** a webshop kártyás (Stripe) fizetése, a Stripe-elszámolás feloldott sorából (E8, acrobot 77664) */
  | "MARK_STRIPE"
  /** Bejövő számla: a Hiányzó számlák banki párosítása (acrobot 25988). */
  | "BANK_PAIRING"
  /**
   * Bejövő számla: a futár (Foxpost, GLS) levonta a díjszámláját az utánvét-utalásból (acrobot 58315, 58343): a díjszámlához nincs banki terhelés,
   * a kifizetettséget az elszámolás és a hozzá tartozó jóváírás adja.
   */
  | "CARRIER_SETOFF"
  /**
   * Bejövő számla: a számlán álló fizetési mód pontosan „Fizetve” (a kiállító állítása, ma csak a SimplePay díjszámlái), és a Számlázz.hu nem ismer fizetést
   * (acrobot 58529, 58530). A kifizetés napja nem ismert.
   */
  | "ISSUER_PAID";

/**
 * EGY SAJÁT KIFIZETETT-JELÖLÉS, AMIT A SZÁMLÁZZ.HU ELFOGADOTT (acrobot 26027).
 * Az adatlap mindig mutatja; ha a feed már kifizetettet mond, kiegészítő adat.
 */
export interface BillingOwnPaymentMark {
  source:
    "GLS_COD" | "SIMPLEPAY" | "FOXPOST" | "MANUAL" | "BANK_TRANSFER" | "STRIPE";
  /** `YYYY-MM-DD`, a kifizetés napja, ahogy a Számlázz.hu-ba került. */
  date: string;
  amount: DecimalText;
}

/** Egy külső bizonylat tétele, ahogy a számlán áll (szamla.xsd `tetel`). */
export interface BillingExternalDocumentLine {
  name: string;
  quantity: DecimalText;
  unit: string;
  unitNet: DecimalText;
  /** A kulcs, ahogy a számlán áll: 27, 5, AAM, TAM, ... */
  vatRate: string;
  netAmount: DecimalText;
  vatAmount: DecimalText;
  grossAmount: DecimalText;
}

/** `GET /billing/external-documents/:id`: a külső bizonylat, csak olvasásra. */
export interface BillingExternalDocumentDetail {
  id: string;
  source: ExternalBillingSource;
  /** Van-e letölthető PDF (`GET .../:id/pdf`); eBIZ-nél a szinkron tölti le. */
  pdfAvailable: boolean;
  /** Ha a letöltés megpróbálta és nem sikerült: a hibakód; különben `null`. */
  pdfMissingReason: string | null;
  /** „Papíron megvan” (Balázs, 2026-11-03): a PDF nem kerül a havi kimenő csomagba. */
  paperOriginal: boolean;
  kindCode: string;
  kindLabel: string;
  documentNumber: string;
  invoiceFormat: InvoiceFormat;
  issueDate: string;
  fulfillmentDate: string | null;
  dueDate: string | null;
  paymentMethod: string | null;
  currency: string;
  customer: {
    name: string;
    taxNumber: string | null;
    address: string | null;
    /** Lásd `BillingDocumentListItem.customerNameFromOrder`. */
    nameFromOrder?: boolean;
  };
  lines: BillingExternalDocumentLine[];
  totals: {
    netAmount: DecimalText;
    vatAmount: DecimalText;
    grossAmount: DecimalText;
  };
  /** A Számlázz.hu szerint sztornózott. */
  cancelled: boolean;
  /** Lásd `BillingDocumentListItem.paymentState`. */
  paymentState: BillingPaymentState | null;
  paidAmount: DecimalText | null;
  lastPaymentDate: string | null;
  paymentSource: BillingPaymentSource | null;
  /** Küldött-e a Számlázz.hu kifizetés-adatot (a bejövő adatlapé szerint). */
  paymentsKnown: boolean;
  /** A kifizetések a számla sorrendjében; `title` a jogcím. */
  payments: {
    date: string;
    title: string;
    amount: DecimalText;
    note: string | null;
  }[];
  /** A saját, a Számlázz.hu-ba beírt kifizetett-jelölések, napjuk szerint. */
  ownPaymentMarks: BillingOwnPaymentMark[];
  /** `alap.rendelesszam`: a webshop rendelésszáma; `null`, ha nincs. */
  orderNumber: string | null;
  /** `alap.fizmodunified`: a Számlázz.hu egységesített fizetési módja. */
  paymentMethodUnified: string | null;
  /** Hány változat érkezett; a lap a legkésőbbit mutatja. */
  versionCount: number;
  /** A mutatott változat érkezése (ISO időbélyeg). */
  receivedAt: string;
}

/**
 * A SZŰRT LISTA ÖSSZESÍTÉSE PÉNZNEMENKÉNT (Luca, 2026-12-04, kártya 3f5291c5): a lista alján a szűrés összes találatának nettó és
 * bruttó összege, nem csak a látható oldalé. Pénznemenként külön sor: az EUR és a HUF nem adódik össze.
 * AZ ÖSSZEG ELŐJELES, ahogy a sorokon áll: a sztornózott eredeti sor („sztornózott” jelzéssel) a saját pozitív összegével szerepel, a
 * Számlázz.hu-ból érkező sztornó számla külső sora pedig negatív összeggel, tehát a kettő együtt nullát ad. A saját sztornó sor nem
 * kerül a listára (nincs forrás-típusa), ezért az összesítésbe sem.
 */
export interface BillingListCurrencyTotal {
  /** Nagybetűs pénznemkód (HUF, EUR). */
  currency: string;
  /** A pénznem sorainak száma a szűrt találatok között (nem a lapé). */
  count: number;
  /** A pénznem tizedeseivel (HUF: egész). */
  grossAmount: DecimalText;
  /** A nettók összege; `null`, ha egy sorban sincs nettó. */
  netAmount: DecimalText | null;
  /** `true`, ha néhány sorban nincs nettó: a nettó összeg ekkor csak az ismert sorokból áll. */
  netIncomplete: boolean;
}

export interface BillingDocumentListResponse {
  items: BillingDocumentListItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
  /**
   * A szűrő választéka: a mieink és a külsők fizetési módjai együtt, egyszer (kis- és nagybetű szerint
   * összevonva), ábécében.
   */
  facets: {
    paymentMethods: string[];
    /** A számlaszámok előtagjai és darabszámuk (a saját és a külső sorok együtt, az ikerszám egyszer), ábécében. */
    numberPrefixes: BillingNumberPrefixFacet[];
  };
  /** A szűrt találatok összesítése pénznemenként (lásd `BillingListCurrencyTotal`); a lap és a rendezés nem hat rá. */
  totals: BillingListCurrencyTotal[];
}

/**
 * Honnan jön a részletek vevő-blokkja: vázlatnál a partner MAI adata,
 * kiállított bizonylatnál a kiállításkor elküldött pillanatkép (brief 15.
 * pont). Egy kiállított bizonylat soha nem a partner mai adatát mutatja.
 */
export const BILLING_CUSTOMER_SOURCES = [
  "DRAFT_PARTNER",
  "ISSUED_SNAPSHOT",
] as const;
export type BillingCustomerSource = (typeof BILLING_CUSTOMER_SOURCES)[number];

/** A kiállítás nyoma a Számlázz.hu felé. */
export interface BillingDocumentSzamlazzInfo {
  documentNumber: string | null;
  issueState: BillingDocumentStatus;
  /** `szamlaKulsoAzon`, ami mindig az `Invoice.id`. */
  externalId: string;
  issueAttemptCount: number;
  /** `ISSUE_FAILED` vagy ismeretlen kimenet oka; egyébként `null`. */
  lastError: string | null;
  /**
   * A bizonylat a Számlázz.hu vevői fiókjában (`vevoifiokurl`), ha a
   * Számlázz.hu adott ilyet; a kiküldés `{document_link}`-je is ez.
   */
  documentUrl: string | null;
}

/** Csak `ISSUED`-nél `true`, és csak ha a tárolt PDF megvan. */
export interface BillingDocumentPdfInfo {
  available: boolean;
}

export const BILLING_DELIVERY_OUTCOMES = [
  "SENT",
  "FAILED",
  "INDETERMINATE",
] as const;
export type BillingDeliveryOutcome = (typeof BILLING_DELIVERY_OUTCOMES)[number];

export interface BillingEmailRecipients {
  to: string[];
  cc: string[];
  bcc: string[];
}

export interface BillingDocumentDeliveryInfo {
  status: BillingEmailStatus | null;
  lastAttempt: {
    recipients: BillingEmailRecipients;
    outcome: BillingDeliveryOutcome;
    /** ISO időbélyeg */
    at: string;
    error: string | null;
  } | null;
  /** A felület csak akkor kínálja fel a kiküldés gombját, ha `true`. */
  canResend: boolean;
}

/**
 * EGY SZÁMLASOR KÉSZLETHATÁSA a kiállításkor (Balázs kérése, 2026-09-30). A
 * felület soronként kiírja, hogy a sor levont-e készletet, és ha nem, miért.
 *
 * - `MOVED`: levonva az OS-ben (UNAS-terméknél a UNAS felé is sorba állítva);
 * - `NOT_STOCKED`: egyedi tétel, szolgáltatás vagy kedvezmény-sor;
 * - `NOT_A_STOCK_DOCUMENT`: díjbekérő, előleg vagy szállítólevél;
 * - `MOVED_BY_SOURCE`: a forrás (webshop-rendelés, POS) már levonta;
 * - `VARIANT_NOT_CHOSEN`: a terméknek több változata van, a sor nem mondja meg,
 *   melyik; vagy a sor változata nem a termék aktív változata;
 * - `NO_VARIANT`: a terméknek nincs aktív változata;
 * - `PACKAGE_UNRESOLVED`: csomagtermék, amelynek összetevői nem oldhatók fel.
 */
export const BILLING_LINE_STOCK_OUTCOMES = [
  "MOVED",
  "NOT_STOCKED",
  "NOT_A_STOCK_DOCUMENT",
  "MOVED_BY_SOURCE",
  "VARIANT_NOT_CHOSEN",
  "NO_VARIANT",
  "PACKAGE_UNRESOLVED",
] as const;
export type BillingLineStockOutcome =
  (typeof BILLING_LINE_STOCK_OUTCOMES)[number];

/**
 * A kiküldés módja. `SEND` az első kiküldés, `RETRY` egy bukott után,
 * `RESEND` egy sikeres után, kifejezett kérésre.
 */
export const BILLING_EMAIL_MODES = ["SEND", "RETRY", "RESEND"] as const;
export type BillingEmailMode = (typeof BILLING_EMAIL_MODES)[number];

/**
 * `POST /billing/documents/:id/email` törzse.
 *
 * A tárgy és a törzs NYERS szöveg, egy kapcsos zárójeles változókkal
 * (`{customer_name}`, `{document_number}`, ...): a szerver helyettesít be a
 * küldés pillanatában. Ismeretlen vagy érték nélküli változónál a szerver
 * nem küld, hanem 400-at ad.
 */
export interface BillingDocumentEmailInput {
  /** UUID a klienstől: ugyanazzal a `requestId`-val egy kézbesítés lesz. */
  requestId: string;
  mode: BillingEmailMode;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  /**
   * FORMÁZOTT TÖRZS (Balázs kérése a stage-en, 2026-09-30 20:26 UTC, acrobot
   * 25346): ha megvan, a levél ebből megy, tisztított HTML-ként és belőle
   * készült szöveges alternatívával; a `body` akkor nem számít.
   */
  bodyHtml?: string | null;
}

/**
 * Melyik kiküldési mód illik a bizonylat mostani állapotára; `null`, ha most
 * semmilyen (nem kiállított bizonylat, vagy épp fut egy küldés).
 *
 * A felület ebből választja a gomb módját, a szerver ugyanezzel ellenőrzi a
 * kérést (rossz mód: 409). Egy helyen áll, hogy a kettő ne térhessen el.
 */
export function billingEmailModeFor(
  status: BillingDocumentStatus,
  emailStatus: BillingEmailStatus | null,
): BillingEmailMode | null {
  if (status !== "ISSUED") return null;
  switch (emailStatus) {
    case null:
    case "NOT_REQUIRED":
    case "PENDING":
      return "SEND";
    case "FAILED":
      return "RETRY";
    case "SENT":
      return "RESEND";
    case "SENDING":
      return null;
  }
}

/** The `code` of a failed send's answer: the status alone does not say whether the letter went out. */
export const BILLING_MAIL_NOT_SENT = "MAIL_NOT_SENT";
export const BILLING_MAIL_OUTCOME_UNKNOWN = "MAIL_OUTCOME_UNKNOWN";

/** The last send got no answer: FAILED is what is stored, but the letter may have arrived. */
export function billingEmailUnanswered(
  emailStatus: string | null,
  lastOutcome: string | null | undefined,
): boolean {
  return emailStatus === "FAILED" && lastOutcome === "INDETERMINATE";
}
