export type InventoryCountStatus =
  | "DRAFT"
  | "UPLOADED"
  | "CORRECTED"
  /** an older discarded count (75691); since 75930 a discard deletes the count, and this status is not listed */
  | "DISCARDED";

/** The statuses of a count still being counted: it can be edited, closed or discarded, and it blocks a new start (#3572). */
export const INVENTORY_COUNT_OPEN_STATUSES = ["DRAFT", "UPLOADED"] as const;

export function isOpenInventoryCount(status: InventoryCountStatus): boolean {
  return (INVENTORY_COUNT_OPEN_STATUSES as readonly string[]).includes(status);
}

export type InventoryCountLineSyncStatus = "PENDING" | "OK" | "FAILED";

/**
 * A LELTÁRLISTA RENDEZHETŐ OSZLOPAI (Balázs kérése, kártya 2f6369a4). A lista lapozott, ezért a rendezés a szerveren történik. Négy
 * oszlop rendezhető: a leltárszám, a raktár neve (a raktár táblából), a létrehozás ideje és a tételek száma (a tételek darabszáma
 * szerint). Nem rendezhető: az "Indította" (a felhasználó nem kötelező kapcsolat, az üres érték helye a kapcsolaton át nem szabályozható)
 * és az "Állapot" (a kijelzett felirat nem az enum sorrendje). Az alap sorrend a létrehozás ideje, a legújabb elöl.
 */
export const INVENTORY_COUNT_SORT_FIELDS = [
  "countNumber",
  "warehouseName",
  "createdAt",
  "lineCount",
] as const;
export type InventoryCountSortField =
  (typeof INVENTORY_COUNT_SORT_FIELDS)[number];

export interface InventoryCountListItem {
  id: string;
  countNumber: string;
  status: InventoryCountStatus;
  warehouseName: string;
  lineCount: number;
  startedByName: string | null;
  createdAt: string;
  uploadedAt: string | null;
  correctedAt: string | null;
}

export interface InventoryCountListResponse {
  items: InventoryCountListItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

export interface InventoryCountLineDetail {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  expectedQty: string;
  countedQty: string | null;
  /** countedQty - expectedQty, only once countedQty is known. */
  differenceQty: string | null;
  syncStatus: InventoryCountLineSyncStatus;
  syncError: string | null;
  /**
   * The variant's barcodes, the primary first (os-leltar-s4): the scanner finds the line by them, and an empty list marks the line
   * "barcode missing". Missing in an older API's answer.
   */
  barcodes?: string[];
  /** Who wrote the count last, and when (ISO); null before the first count. Missing in an older API's answer. */
  countedByName?: string | null;
  countedAt?: string | null;
  /**
   * A line added during the count (stock-take review point 18): who added it, and when (ISO); its expectedQty is the stock at that
   * moment, not at the start. Null on the lines made at the start. Missing in an older API's answer.
   */
  addedByName?: string | null;
  addedAt?: string | null;
}

/** GET/POST /inventory/counts/:id/missing-lines (stock-take review point 18). */
export interface InventoryCountMissingLines {
  /** GET: how many countable variants the count has no line for; POST: how many it added now. */
  count: number;
}

export interface InventoryCountDetail {
  id: string;
  countNumber: string;
  status: InventoryCountStatus;
  warehouseId: string;
  warehouseName: string;
  startedByName: string | null;
  createdAt: string;
  uploadedAt: string | null;
  correctedAt: string | null;
  /** Who discarded it without a close, and when (ISO); null unless DISCARDED. Missing in an older API's answer. */
  discardedAt?: string | null;
  discardedByName?: string | null;
  /**
   * The count's corrections do not go to the old (UNAS) shop, only to the new one: of a closed count what happened, of an open one
   * what a close now would do. Missing in an older API's answer.
   */
  newShopOnly?: boolean;
  lines: InventoryCountLineDetail[];
}

export interface InventoryCountUploadResult {
  detail: InventoryCountDetail;
  /** Rows in the uploaded file that could not be matched to a line (unknown SKU, etc). */
  unmatchedRows: { sku: string; row: number }[];
  /**
   * Rows the file left as they were at download while the line has been counted since (by someone else): the newer count stays
   * (os-leltar-s1). Missing in an older API's answer.
   */
  keptRows?: { sku: string; row: number }[];
  /**
   * A SKU the sheet had on several rows (two shelves): their counts were summed, an empty cell left out (stock-take review point 8).
   * Missing in an older API's answer.
   */
  summedRows?: { sku: string; rows: number[]; countedQty: string }[];
  /** Barcodes the sheet's "Vonalkód" column added (os-leltar-s4). Missing in an older API's answer. */
  addedBarcodes?: InventoryCountBarcodeRow[];
  /** Barcodes the sheet's "Vonalkód" column could not add, each with its reason; the row's count is still written. */
  rejectedBarcodes?: (InventoryCountBarcodeRow & { reason: string })[];
}

export interface InventoryCountBarcodeRow {
  sku: string;
  row: number;
  code: string;
}

/** POST /inventory/counts/:id/lines/:lineId/barcodes: a barcode scanned or typed on the line (add only, acrobot 75490). */
export interface AddInventoryCountLineBarcodeInput {
  code: string;
}

/**
 * Above this many lines whose stock the close would turn to zero (counted 0, stock above 0 now) the close needs a separate tick
 * (card ffe35453, acrobot 79522). The downloaded sheet carries 0 in every row, so a sheet with one row filled in counts the rest
 * as zero, and a close cannot be undone. One number for the server, which refuses, and the closing window, which asks.
 */
export const INVENTORY_COUNT_ZEROED_WITHOUT_TICK = 10;

export function needsZeroedTick(zeroedLines: number): boolean {
  return zeroedLines > INVENTORY_COUNT_ZEROED_WITHOUT_TICK;
}

/** The `code` of the 409 a close gets when it would zero more lines than the caller confirmed. */
export const INVENTORY_COUNT_ZEROED_NOT_CONFIRMED =
  "INVENTORY_COUNT_ZEROED_NOT_CONFIRMED";

/** GET /inventory/counts/:id/close-preview: what a close now would do, measured against the stock now, not at the start. */
export interface InventoryCountClosePreview {
  /** Lines counted 0 whose stock is above 0 now. */
  zeroedLines: number;
}

/** POST /inventory/counts/:id/apply */
export interface ApplyInventoryCountInput {
  /** The number of zeroed lines the closing window showed and the user ticked; left out when no tick was needed. */
  confirmedZeroedLines?: number;
}

export interface InventoryCountApplyResult {
  detail: InventoryCountDetail;
  movementNumber: string;
  successCount: number;
  failedCount: number;
}
