export type PosPaymentMethod = "CASH" | "CARD" | "TRANSFER" | "CASH_DESK";

export type SalesOrderLineSyncStatus = "PENDING" | "OK" | "FAILED";

/** A till line as it is read: `NOT_APPLICABLE` had nothing to send to the old shop, `UNKNOWN` cannot be told either way. */
export type PosSaleLineSyncStatus =
  SalesOrderLineSyncStatus | "NOT_APPLICABLE" | "UNKNOWN";

/** A single product match returned by the POS search-as-you-type box. */
export interface PosProductSearchResult {
  variantId: string;
  /** The product the variant belongs to: the invoice line's product (cdc2771b). */
  productId: string;
  sku: string;
  productName: string;
  unit: string;
  /** VAT rate percentage, e.g. "27". Null when unknown (blocks checkout). */
  vatRate: string | null;
  /** Gross sell price today, a running sale included (UNAS mirror, or the OS's own for an Acropora product); prefills the cart line, editable. */
  grossPrice: string | null;
  /** Present while a sale runs: the regular gross price, which the till shows crossed out next to „Akciós”. */
  regularGrossPrice?: string;
  /** Best known current quantity (StockItem, falling back to the UNAS snapshot). */
  currentStock: string;
  /** Same UNAS snapshot flag used by POS sale stock-component resolution. */
  isPackageProduct: boolean;
  /**
   * `false`: a készlet nélküli, OS-ben felvett termék (vízmérés, ozmózisvíz; `Product.stockTracked`). Az eladás nem ír készletmozgást, és a
   * `currentStock` nem jelent semmit (a felület nem figyelmeztet). Hiányzó = készletkezelt.
   */
  stockTracked?: boolean;
  /**
   * Jelen van, ha a termék a pénztárban nem adható el, és megmondja, mi hiányzik (saját ár, ÁFA-kulcs). Az eladás a szerveren is
   * elutasítja.
   */
  unsellableReason?: string;
  /**
   * `true`: a beírt (vagy a magyar kiosztásból visszafordított) szöveg PONTOSAN ennek a változatnak a cikkszáma vagy vonalkódja, vagyis a pénztár olvasója (QR-lap, vonalkód) találta el, nem a keresés tippje.
   * A felület az egyetlen ilyen találatot rögtön a kosárba teszi.
   */
  exactSku?: boolean;
}

/**
 * A KÉZI TÉTEL (hétfői lista M3): megnevezés, darabszám, bruttó ár, KÉSZLET
 * NÉLKÜL. Nincs mögötte termék, tehát se készletmozgás, se UNAS-szinkron; a
 * végösszegben és a számlán viszont benne van. A cikkszám helyén ez a jel áll.
 */
export const POS_MANUAL_LINE_SKU = "KÉZI";

/** A kézi tétel választható ÁFA-kulcsai; az első az alapértelmezés. */
export const POS_MANUAL_VAT_RATES = [27, 18, 5] as const;

/**
 * Egy kosársor: VAGY termék (`variantId`), VAGY kézi tétel (`description` és
 * `vatRatePercent`). A kettő együtt, vagy egyik sem, hiba.
 */
export interface CreatePosSaleLineInput {
  variantId?: string;
  /** Kézi tétel megnevezése. */
  description?: string;
  /** Kézi tétel ÁFA-kulcsa, `POS_MANUAL_VAT_RATES` közül. */
  vatRatePercent?: number;
  quantity: number;
  /** Gross unit price actually charged; defaults from grossPrice but overridable per line. */
  unitGross: number;
  /** Percentage discount applied to this cart line before the order discount. */
  discountPercent?: number;
}

/** A kasszán beváltott pont egy eladásra: a `key` a fizetési kísérlet azonosítója (a kliens adja), az ismétlés ugyanazt a beváltást adja. */
export interface PosLoyaltyRedeemInput {
  points: number;
  key: string;
}

/** The key of one request at the till; the same key again gives the record that is already there, not a second one. */
export const POS_REQUEST_KEY_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export interface CreatePosSaleInput {
  /** `POS_REQUEST_KEY_PATTERN`; absent from a till page opened before the key existed, and then a repeat is not recognised. */
  key?: string;
  paymentMethod: PosPaymentMethod;
  customerId?: string | null;
  /** Hűségpont beváltása az eladásra (vevő kell hozzá); a `totalGross` marad az áru értéke, a fizetési mód a maradékra szól. */
  loyaltyRedeem?: PosLoyaltyRedeemInput;
  /** Percentage discount applied to the line-discounted order total. */
  discountPercent?: number;
  lines: CreatePosSaleLineInput[];
}

export interface PosSaleLineDetail {
  id: string;
  variantId: string | null;
  sku: string;
  productName: string;
  quantity: string;
  unit: string;
  unitNet: string;
  taxRate: string;
  lineGross: string;
  discountPercent: string | null;
  syncStatus: PosSaleLineSyncStatus;
  syncError: string | null;
}

export interface PosSaleDetail {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: PosPaymentMethod | null;
  customerName: string | null;
  soldByName: string | null;
  currency: string;
  totalNet: string;
  totalTax: string;
  totalGross: string;
  discountPercent: string | null;
  /** A hűségponttal kiegyenlített rész (e295215d, 4. szelet); nincs, ha nem volt beváltás. */
  loyaltyRedeemedPoints?: number | null;
  loyaltyRedeemedHuf?: string | null;
  createdAt: string;
  completedAt: string | null;
  lines: PosSaleLineDetail[];
}

export interface PosSaleListItem {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: PosPaymentMethod | null;
  customerName: string | null;
  soldByName: string | null;
  totalGross: string;
  /** The money given back for what came back of the sale; `null`: nothing came back. `totalGross` stays what was sold. */
  returnedGross: string | null;
  /** The points that went back with it, where the sale was partly paid with points. */
  returnedPoints: number;
  lineCount: number;
  createdAt: string;
}

export interface PosSaleListResponse {
  items: PosSaleListItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

export interface PosSaleStockWarning {
  sku: string;
  productName: string;
  resultingQty: string;
}

/**
 * A BOLTI ELADÁS HŰSÉGPONTJA (e295215d, 3. szelet): hol tart a jóváírás, amikor az eladás megvan. `ACCRUED`: a webshop főkönyvében
 * a sor. `PENDING`: még nem ment át (a webshop nem érhető el), az ütemező újrapróbálja, az eladás attól kész. `SKIPPED`: nem jár
 * vagy nem írható jóvá, az `reason` mondja meg, a POS ki is írja az eladónak.
 */
/**
 * A bolti pont állapota. A UNAS-egyenlegre írás (c6607f50, `POS_LOYALTY_UNAS`) két továbbit hoz: `DIVERGED` (a visszaolvasott
 * egyenleg más, ember dönt) és `DRY_RUN` (az írás kapcsolója ki van: a kassza azt mondja, mi történt volna).
 */
export type PosLoyaltyState =
  "ACCRUED" | "PENDING" | "SKIPPED" | "DIVERGED" | "DRY_RUN";

export type PosLoyaltySkipReason =
  | "ACCRUAL_OFF"
  | "BELOW_ONE_POINT"
  | "NO_EMAIL"
  | "LINK_CONFLICT"
  | "NO_MEDUSA_CUSTOMER"
  | "GAVE_UP"
  // a UNAS-egyenleg útja (c6607f50)
  | "NO_UNAS_ACCOUNT"
  | "UNAS_AMBIGUOUS"
  | "BALANCE_UNKNOWN"
  | "WRITE_OFF"
  | "WRITE_NO_APPROVAL"
  | "READBACK_MISMATCH"
  | "BALANCE_MOVED";

export interface PosSaleLoyalty {
  state: PosLoyaltyState;
  /** A jóváírandó (vagy jóváírt) egész pont; 0, ha nem jár. */
  points: number;
  reason: PosLoyaltySkipReason | null;
}

/** A beváltás szabályai a kasszán: a webshopé (ponttérték, minimumok, plafon), és az, hogy a bolti beváltás be van-e kapcsolva (e295215d, 4. szelet). */
export interface PosRedemptionRules {
  /** Ft egy pontért. */
  pointValueHuf: number;
  /** Ennyi pontnál kevesebb nem váltható be. */
  minPoints: number;
  /** Ennél kisebb fizetendőnél nincs beváltás. */
  minOrderHuf: number;
  /** A fizetendő legfeljebb ennyi százaléka fizethető pontból. */
  maxPercent: number;
}

/** A POS vevő-mező találata: egy vevőszám szerint (a QR is ezt hordozza). */
export interface PosCustomerLookup {
  id: string;
  customerNumber: string;
  name: string;
  /** Nélküle nincs webshop-kötés, tehát nincs jóváírás; a POS ezt jelzi. */
  email: string | null;
  /** A webshop főkönyvéből; `null`, ha a vevőnek még nincs kötése vagy a webshop nem érhető el. */
  loyaltyBalance: number | null;
  /** A beváltás szabályai, ha a bolti beváltás BE van kapcsolva és a webshop beváltása is él; különben `null` (nincs beváltás-mező). */
  redemption: PosRedemptionRules | null;
}

export interface PosSaleResult {
  detail: PosSaleDetail;
  /** A vevőhöz rögzített eladás hűségpontja; nincs vevő: nincs mező. */
  loyalty?: PosSaleLoyalty;
  /** Lines where the resulting stock went below zero; informational only, never blocks the sale. */
  stockWarnings: PosSaleStockWarning[];
  successCount: number;
  failedCount: number;
}

/// POS összesítő: fizetési módonként. `UNKNOWN`: a fizetési mód nélküli régi
/// eladások (a `SalesOrder.paymentMethod` oszlop nullable).
export type PosPaymentSummaryKey = PosPaymentMethod | "UNKNOWN";

export interface PosPaymentSummaryCell {
  count: number;
  /** Decimal string, gross HUF. */
  totalGross: string;
}

export interface PosPaymentSummaryDay {
  /** Budapest calendar day, `YYYY-MM-DD`. */
  date: string;
  byMethod: Partial<Record<PosPaymentSummaryKey, PosPaymentSummaryCell>>;
  total: PosPaymentSummaryCell;
  /**
   * The money given back on this day (card 0beddccf), by how it was given back; only the methods that were used are present. It is
   * NOT taken off `byMethod` and `total`: those stay the day's sales, and a return never changes the day of its sale.
   */
  returned: {
    byMethod: Partial<Record<PosPaymentMethod, PosPaymentSummaryCell>>;
    total: PosPaymentSummaryCell;
  };
}

export interface PosPaymentSummaryResponse {
  /** The requested days, inclusive, `YYYY-MM-DD`. */
  from: string;
  to: string;
  /** Columns to show, in display order. */
  methods: PosPaymentSummaryKey[];
  /** Oldest day first; days without a sale are present with zeros. */
  days: PosPaymentSummaryDay[];
  totals: Omit<PosPaymentSummaryDay, "date">;
}

/**
 * A „BELSŐ FELHASZNÁLÁS” (Balázs, 2026-11-20 15:10 UTC, kártya ec51e614): a polcról saját célra levett termék. NEM eladás:
 * nincs fizetés, nyugta, számla, és a bevétel-összesítőkbe (`PosPaymentSummaryResponse`, kassza) nem kerül. A készlet ugyanúgy
 * csökken, mint az eladásnál. Csak termék (kézi tétel nem), és a megjegyzés kötelező: miért vették ki.
 */
export const POS_INTERNAL_USE_NOTE_MAX = 500;

export interface CreatePosInternalUseInput {
  /** As `CreatePosSaleInput.key`. */
  key?: string;
  /** Miért vették ki (kötelező, legfeljebb `POS_INTERNAL_USE_NOTE_MAX` karakter). */
  note: string;
  lines: { variantId: string; quantity: number }[];
}

export interface PosInternalUseLineDetail {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  quantity: string;
  unit: string;
  /** Beszerzési nettó egységár HUF-ban a rögzítéskor; `null`, ha nincs. */
  unitCost: string | null;
  /** `quantity × unitCost`; `null`, ha nincs beszerzési ár. */
  lineCost: string | null;
}

export interface PosInternalUseDetail {
  id: string;
  number: string;
  note: string;
  performedByName: string | null;
  occurredAt: string;
  /** A tételek beszerzési értéke (nettó HUF); `null`, ha valamelyik tételnek nincs ára. */
  totalCost: string | null;
  lines: PosInternalUseLineDetail[];
}

export interface PosInternalUseListItem {
  id: string;
  number: string;
  note: string;
  performedByName: string | null;
  occurredAt: string;
  totalCost: string | null;
  lineCount: number;
}

export interface PosInternalUseListResponse {
  items: PosInternalUseListItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

/**
 * A BELSŐ FELHASZNÁLÁS IDŐSZAKOS ÖSSZESÍTŐJE (kártya ada14a7c, az ec51e614 folytatása; acrobot 58517): egy budapesti
 * naptári időszak (jellemzően egy hónap) rögzítései beszerzési értéken, és külön a beszerzési ár nélküli tételek, hogy
 * látsszon, minek kell árat pótolni. Az érték a rögzítéskor rögzített nettó HUF beszerzési ár (`snapshotCost`).
 */
export interface PosInternalUseSummaryResponse {
  /** A kért napok, `YYYY-MM-DD`, mindkettő benne. */
  from: string;
  to: string;
  recordCount: number;
  lineCount: number;
  /** Az ismert árú tételek beszerzési értéke (nettó HUF, két tizedes); az ár nélküliek nincsenek benne. */
  knownCost: string;
  /** Hány tételnek nincs beszerzési ára; 0 esetén a `knownCost` a teljes érték. */
  unpricedLineCount: number;
  /** A rögzítések, a legújabb elöl. */
  records: (PosInternalUseListItem & { unpricedLineCount: number })[];
  /** Az ár nélküli tételek, a legújabb rögzítés elöl. */
  unpricedLines: {
    internalUseId: string;
    number: string;
    occurredAt: string;
    sku: string;
    productName: string;
    quantity: string;
    unit: string;
  }[];
}

export interface PosInternalUseResult {
  detail: PosInternalUseDetail;
  /** A tételek, ahol a készlet nulla alá ment; csak tájékoztatás, mint az eladásnál. */
  stockWarnings: PosSaleStockWarning[];
}

/**
 * A BOLTI PONT A UNAS-EGYENLEGEN, ami emberi döntésre vár (c6607f50): az eltérés (a visszaolvasott egyenleg más) és a meg nem
 * történt sztornó-visszaírás. `GET /pos/loyalty-unas/issues`, a vezérlőpultnak.
 */
export interface PosLoyaltyUnasIssue {
  salesOrderId: string;
  orderNumber: string;
  customerId: string;
  state: PosLoyaltyState | "DONE";
  reason: string | null;
  points: number;
  balanceBefore: number | null;
  balanceAfter: number | null;
  balanceRead: number | null;
  reverseReason: string | null;
  updatedAt: string;
}

/**
 * A BOLTI ELADÁS PONTJÁNAK VISSZAVONÁSA (d21d0594, ac1ef733; acrobot 65293, az A változat): az eladás tételei (tétel és darab)
 * arányos pontja le a vevő egyenlegéről, részlegesen is. Csak a pont: a pénz, a készlet és a bizonylat NEM változik.
 * `DONE`: levonva (vagy nulla pont, nem volt mit). `PENDING`: még nem ment át, az ütemező újrapróbálja. `SKIPPED`: nem vont le
 * (pl. kevesebb az egyenleg), a tételek újra kérhetők. `DIVERGED`: nem tudni, mi történt, ember dönt. `DRY_RUN`: az írás ki van
 * kapcsolva, a sor mutatja, mit írt volna.
 */
export type PosLoyaltyReversalState =
  "DONE" | "PENDING" | "SKIPPED" | "DIVERGED" | "DRY_RUN";

/** Hová ment a jóváírás: a webshop főkönyvébe (`LOCAL`) vagy a UNAS-egyenlegre (`UNAS`). */
export type PosLoyaltyReversalMode = "LOCAL" | "UNAS";

/** A visszavonás kulcsa: a kassza egy kérésének azonosítója, az ismétlés ugyanazt a sort adja. */
export const POS_LOYALTY_REVERSAL_KEY_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export interface CreatePosLoyaltyReversalInput {
  key: string;
  /** Az eladás tételei (`PosSaleLineDetail.id`) és a visszavont darab. */
  lines: { lineId: string; quantity: number }[];
}

export interface PosLoyaltyReversalView {
  id: string;
  mode: PosLoyaltyReversalMode;
  state: PosLoyaltyReversalState;
  points: number;
  reason: string | null;
  lines: { lineId: string; quantity: string }[];
  createdAt: string;
}

/** Az eladás pontja és visszavonásai, a tételenként még visszavonható darabbal (`GET /pos/sales/:id/loyalty-reversals`). */
export interface PosSaleLoyaltyReversals {
  /** `null`: ehhez az eladáshoz nincs visszavonható pont (nincs vevő, vagy a jóváírás nem ment át). */
  mode: PosLoyaltyReversalMode | null;
  accruedPoints: number;
  /** A jóváírás maga is csak próbafuttatás volt (UNAS, az írás kapcsolója ki): a visszavonás is csak az lehet. */
  dryRun: boolean;
  /** A levont (vagy levonás alatt álló) pont összesen. */
  reversedPoints: number;
  lines: {
    lineId: string;
    quantity: string;
    reversedQuantity: string;
    /** brought back at the till, sellable or not */
    returnedQuantity: string;
  }[];
  /** A legrégebbi elöl. */
  reversals: PosLoyaltyReversalView[];
}

/** Emberi döntésre vár: nem vont le (`SKIPPED`), vagy nem tudni, mi történt (`DIVERGED`). `GET /pos/loyalty-reversals/issues`. */
export interface PosLoyaltyReversalIssue extends PosLoyaltyReversalView {
  salesOrderId: string;
  orderNumber: string;
  customerId: string;
  balanceBefore: number | null;
  balanceAfter: number | null;
  balanceRead: number | null;
  updatedAt: string;
}

/**
 * How many pieces of a product the webshop keeps for its own orders (`GET /pos/products/:variantId/webshop-orders`).
 * `UNKNOWN`: the shop did not answer in time; the till says so, silence would read as "nobody ordered it".
 */
export type PosWebshopOrders =
  { state: "READ"; ordered: number } | { state: "UNKNOWN"; ordered: null };
