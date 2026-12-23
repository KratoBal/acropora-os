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

/** Why a counted product's stock moved: a sale (till or invoice), an order of the old shop, a receipt, or anything else. */
export type InventoryCountMoveKind =
  "SALE" | "OLD_SHOP_ORDER" | "RECEIPT" | "OTHER";

/** A line of an open count whose stock moved since the count started; the close overwrites the move with the counted number. */
export interface InventoryCountMovedLine {
  lineId: string;
  sku: string;
  productName: string;
  countedQty: string | null;
  /** The signed sum of the moves since the start: -2 is two pieces gone. */
  netMoved: string;
  lastMovedAt: string;
  /**
   * The last move is later than the number was written, so the number is certainly old. False proves nothing: an uploaded sheet stamps
   * every line with the time of the upload, not of the counting.
   */
  movedAfterCount: boolean;
  kinds: InventoryCountMoveKind[];
}

/** GET /inventory/counts/:id/moved-lines; empty for a closed count. */
export interface InventoryCountMovedLines {
  items: InventoryCountMovedLine[];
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

export interface InventoryCountApplyResult {
  detail: InventoryCountDetail;
  movementNumber: string;
  successCount: number;
  failedCount: number;
}
