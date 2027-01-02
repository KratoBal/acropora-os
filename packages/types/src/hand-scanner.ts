/*
  WHAT A HAND SCANNER TYPES. The reader is a keyboard: it sends key codes, and the computer turns them into letters by its own
  layout. An American reader on a Hungarian computer (the shop's Mac, acrobot 65688) gives `ö` for 0 and `ü` for the dash. A reader
  set to the Hungarian (Windows) layout sends 0 as the key left of 1, which a Mac may read as `í`. No barcode, SKU or customer number
  holds any of these letters, so turning them back is unambiguous.
*/
const WRONG_LAYOUT = /[öÖüÜíÍ]/;

/** The text as the reader meant it; unchanged when none of the three letters is in it. */
export function repairScannedText(typed: string): string {
  return typed
    .normalize("NFC")
    .replace(/[öÖíÍ]/g, "0")
    .replace(/[üÜ]/g, "-");
}

/**
 * THE LOYALTY CARD'S QR IS THE CUSTOMER NUMBER AS IT IS (the mail, the Apple and the Google pass alike). The whole number only, with
 * a wrong layout turned back: a half read or half typed one is `null`.
 */
export function loyaltyCardNumber(typed: string): string | null {
  const code = repairScannedText(typed.trim()).toUpperCase();
  return /^(VEVO|PARTNER)-\d{8}-\d{6}-[0-9A-F]{4}$/.test(code) ? code : null;
}

/**
 * For a search over names too: the caller looks for the typed text first, and for this only when that found nothing. `null`: there is
 * nothing to turn back. It does not swap `y` and `z`: neither stands in a barcode or a customer number.
 */
export function huLayoutScanCandidate(typed: string): string | null {
  return WRONG_LAYOUT.test(typed.normalize("NFC"))
    ? repairScannedText(typed)
    : null;
}

/**
 * The most one product's stock can be set to. The shop's largest real stock is under a hundred (measured 2026-12-31), and the
 * shortest EAN has eight digits: a barcode scanned into a quantity field is always over it.
 */
export const MAX_STOCK_QUANTITY = 99_999;

/** Why a number cannot be a stock quantity; `null` when it can. */
export function stockQuantityRefusal(value: number): string | null {
  return value > MAX_STOCK_QUANTITY
    ? `A(z) ${value.toLocaleString("hu-HU", { useGrouping: false })} nem lehet darabszám (legfeljebb ${MAX_STOCK_QUANTITY.toLocaleString("hu-HU")}). Ha vonalkódot olvastál be ide, a szám nem mentődött el.`
    : null;
}
