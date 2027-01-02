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

/** PATCH /inventory/counts/:id/lines/:lineId */
export interface UpdateInventoryCountLineInput {
  countedQty: number;
  /**
   * What the page saw on the line when the number was typed (null: not counted yet). Two people count the same product on two shelves:
   * when the line holds something else by now, nothing is written, and the counter decides. An older page sends none.
   */
  seenCountedQty?: number | null;
  /**
   * The page sends a save again whose answer it never got. Only then is the same person's same number on the line taken for that save;
   * otherwise it is a second count (5 on the shelf and 5 in the store room).
   */
  repeat?: boolean;
}

/** The `code` of the 409 a line save gets when the line holds another number than the page saw. */
export const INVENTORY_COUNT_LINE_CHANGED = "INVENTORY_COUNT_LINE_CHANGED";

/*
  SUSPICIOUSLY LARGE NUMBERS (acrobot 88646): a typing mistake, or a code saved as a count by an older page. At least 20 pieces and at
  least ten times the stock before the count (no stock counts as one piece). One rule for the server, which refuses the close, and the
  closing window, which lists them.
*/
const SUSPICIOUS_FROM = 20;
const SUSPICIOUS_TIMES = 10;

export function isSuspiciousCount(
  countedQty: number,
  expectedQty: number,
): boolean {
  return (
    countedQty >= SUSPICIOUS_FROM &&
    countedQty >= SUSPICIOUS_TIMES * Math.max(1, expectedQty)
  );
}

export interface InventoryCountSuspiciousLine {
  lineId: string;
  sku: string;
  productName: string;
  expectedQty: string;
  countedQty: string;
}

/** What the tick is about: the line WITH its number, so a number written after the tick is not covered by it. */
export function suspiciousLineKey(line: {
  lineId: string;
  countedQty: string;
}): string {
  return `${line.lineId}:${line.countedQty}`;
}

/** The `code` of the 409 a close gets when a suspicious number was not ticked. */
export const INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED =
  "INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED";

/** What took a counted product off the shelf, or put it back, while the count was open. */
export type InventoryCountMoveKind =
  | "POS_SALE"
  | "POS_RETURN"
  | "ORDER"
  | "ORDER_CANCELLED"
  | "INVOICE"
  | "INVOICE_CANCELLED"
  | "RECEIPT"
  | "RECEIPT_CHANGED"
  | "INTERNAL_USE"
  | "MORTALITY"
  | "CORRECTION"
  | "OTHER";

export interface InventoryCountMove {
  /** When the stock was written (ISO), not the document's own date. */
  at: string;
  /** Signed: -2 is two pieces gone. Null on a move whose direction was not stored. */
  quantity: string | null;
  kind: InventoryCountMoveKind;
  /** The order's, invoice's or return's number, when it has one. */
  reference: string | null;
}

/** A line whose stock moved since the count started (acrobot 88688): the close overwrites the move with the counted number. */
export interface InventoryCountMovedLine {
  lineId: string;
  sku: string;
  productName: string;
  countedQty: string | null;
  countedAt: string | null;
  countedByName: string | null;
  /**
   * The last move is later than the number was written, so the number is certainly old. False proves nothing: an uploaded sheet stamps
   * every line with the time of the upload, not of the counting.
   */
  movedAfterCount: boolean;
  /** The oldest first. */
  moves: InventoryCountMove[];
}

/** What the tick is about: the line with its number AND its moves. A later sale, or a number written again, needs a new tick. */
export function movedLineKey(line: {
  lineId: string;
  countedQty: string | null;
  moves: { length: number };
}): string {
  return `${line.lineId}:${line.countedQty ?? ""}:${line.moves.length}`;
}

/** The `code` of the 409 a close gets when a product moved during the count and was not ticked as it stands now. */
export const INVENTORY_COUNT_MOVED_NOT_CONFIRMED =
  "INVENTORY_COUNT_MOVED_NOT_CONFIRMED";

/** GET /inventory/counts/:id/close-preview: what a close now would do, measured against the stock now, not at the start. */
export interface InventoryCountClosePreview {
  /** Lines counted 0 whose stock is above 0 now. */
  zeroedLines: number;
  /** Every suspiciously large number, the largest first. */
  suspiciousLines: InventoryCountSuspiciousLine[];
  /** Every line whose stock moved since the count started; the ones moved after their number was written first. */
  movedLines: InventoryCountMovedLine[];
}

/** POST /inventory/counts/:id/apply */
export interface ApplyInventoryCountInput {
  /** The number of zeroed lines the closing window showed and the user ticked; left out when no tick was needed. */
  confirmedZeroedLines?: number;
  /** `suspiciousLineKey` of the lines the closing window listed and the user ticked. */
  confirmedSuspicious?: string[];
  /** `movedLineKey` of the moved lines the closing window listed and the user ticked. */
  confirmedMoved?: string[];
}

export interface InventoryCountApplyResult {
  detail: InventoryCountDetail;
  movementNumber: string;
  successCount: number;
  failedCount: number;
}
