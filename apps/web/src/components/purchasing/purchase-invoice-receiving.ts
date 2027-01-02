/*
  WHAT THE RECEIVING PAGE DECIDES ABOUT A LINE, without any page state: whether a scanned text is a code, whether the invoice's unit is
  the product's unit, and which lines will not reach the stock.
*/
import { huLayoutScanCandidate } from "@acropora/types";

/** A scanned code as the reader meant it (a wrong keyboard layout turned back); `null` for a typed word. */
export function scannedCode(typed: string): string | null {
  const trimmed = typed.trim();
  const code = huLayoutScanCandidate(trimmed) ?? trimmed;
  // a barcode holds digits, capitals and dashes only; a name typed and entered is not one
  return /^(?=.*\d)[0-9A-Z-]{6,}$/.test(code) ? code : null;
}

const PIECE_UNITS = new Set([
  "db",
  "darab",
  "pc",
  "pcs",
  "pce",
  "piece",
  "pieces",
  "st",
  "stk",
  "stck",
  "stück",
  "ea",
]);

const unitKey = (unit: string) => {
  const key = unit.trim().toLowerCase().replace(/\.$/, "");
  return PIECE_UNITS.has(key) ? "db" : key;
};

export interface UnitCheckedLine {
  variantId: string | null;
  createLocalProduct: unknown;
  unit: string;
  actualQuantity: number;
  /** what the invoice itself said, kept when linking overwrites `unit` */
  documentUnit?: string;
  documentQuantity?: number;
  /** the linked product's unit; `undefined` while not looked up, `""` when the search does not find the product */
  productUnit?: string;
  /** the quantity the user confirmed for a differing unit */
  confirmedQuantity?: number;
}

/**
 * The invoice counted this line in another unit than the product does: "2 karton" linked to a product sold by the piece. A product
 * whose unit cannot be read (`""`: beyond the search's first page, inactive, a package) is trusted for pieces only.
 */
export function unitDiffers(line: UnitCheckedLine): boolean {
  if (
    !line.variantId ||
    line.createLocalProduct ||
    line.productUnit === undefined
  )
    return false;
  const product = line.productUnit ? unitKey(line.productUnit) : "db";
  return [line.unit, line.documentUnit].some(
    (unit) => !!unit?.trim() && unitKey(unit) !== product,
  );
}

/** The differing unit still waits for the user's word on the quantity; a changed quantity asks again. */
export const unitUnconfirmed = (line: UnitCheckedLine): boolean =>
  unitDiffers(line) && line.confirmedQuantity !== line.actualQuantity;

/** Goods lines tied to no product: they are on the invoice and never reach the stock. */
export const unlinkedLineCount = (
  lines: readonly {
    variantId: string | null;
    createLocalProduct: unknown;
    isCharge?: boolean;
  }[],
): number =>
  lines.filter(
    (line) => !line.variantId && !line.createLocalProduct && !line.isCharge,
  ).length;

export const unlinkedSentence = (count: number) =>
  `${count.toLocaleString("hu-HU")} sor nincs termékhez kötve, ezek nem kerülnek készletre`;
