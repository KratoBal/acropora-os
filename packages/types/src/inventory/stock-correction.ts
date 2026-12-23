/**
 * ONE VARIANT'S STOCK SET BY HAND, ON THE PRODUCT PAGE (card f4ee9eb6). `GET /inventory/stock-corrections?productId=` reads what
 * the screen needs, `POST /inventory/stock-corrections` writes; the rules are the server's (stock-correction.ts).
 */
export interface StockCorrectionRefusal {
  code: string;
  /** Hungarian, for the screen. */
  message: string;
}

export interface StockCorrectionVariantView {
  variantId: string;
  sku: string;
  name: string | null;
  unit: string;
  /** The MAIN warehouse's stock: the value the correction is guarded by (`expectedOnHand`). */
  onHand: string;
  reserved: string;
  /** `null`: this variant's stock can be set by hand. */
  refusal: StockCorrectionRefusal | null;
}

export interface StockCorrectionComponentView {
  sku: string;
  qty: string;
  /** `null` when no variant carries this SKU. */
  productId: string | null;
  name: string | null;
}

export interface StockCorrectionHistoryRow {
  movementId: string;
  variantId: string;
  sku: string;
  occurredAt: string;
  /** Signed: what the correction added to the stock. */
  delta: string;
  reason: string | null;
  performedBy: string | null;
}

export interface StockCorrectionView {
  productId: string;
  variants: StockCorrectionVariantView[];
  /** Filled for a package product only: its stock is these products'. */
  packageComponents: StockCorrectionComponentView[];
  /** The latest hand corrections of the product's variants, newest first. */
  history: StockCorrectionHistoryRow[];
}

export interface StockCorrectionRequest {
  variantId: string;
  expectedOnHand: string;
  onHand: string;
  reason: string;
}

export interface StockCorrectionResult {
  variantId: string;
  sku: string;
  previousOnHand: string;
  onHand: string;
  reserved: string;
  /** The new stock is under the reserved quantity: the free stock is negative (allowed, as in a count). */
  belowReserved: boolean;
  /** `null` when the stock already was the target: nothing was written. */
  movementNumber: string | null;
}
