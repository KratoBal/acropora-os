/**
 * WHAT A GLS "COD REFERENCE" POINTS TO.
 *
 * The shop writes the COD reference when the parcel label is made, and it is
 * not always the same kind of thing. Measured 2026-09-29 with this function
 * on the whole archive: the 709 lines of the 219 COD reports (2022-2026),
 * and the 511 COD parcels of the 81 invoice attachments (2023-2026, mostly
 * the same parcels again):
 *
 *                                                         reports  invoices
 *   ACRW-2026/00469 (one or more invoice numbers,
 *     also the ACRB series)                                  637       470
 *   47679-198934 (a webshop order key)                        39        25
 *   2026/00123 (an invoice number without its prefix)         26        12
 *   CRPRW-2022-5 and the like (2022 only)                      3         0
 *     (these were UNKNOWN until 2026-12-01; the hyphen series is an invoice number now,
 *      and CRPR-2026-28, 29 is two of them)
 *   (empty)                                                    4         4
 *
 * A number without its prefix is NOT completed here: ACRW and ACRB both
 * exist, and a guessed prefix is a wrong invoice with a right-looking number.
 * It becomes a suggestion for the person who checks it.
 */

export type GlsCodReferenceKind =
  | { kind: "INVOICES"; invoiceNumbers: string[] }
  | { kind: "ORDER_KEY"; orderKey: string }
  | { kind: "BARE_INVOICE"; suggestion: string }
  | { kind: "EMPTY" }
  | { kind: "UNKNOWN" };

/**
 * Two series shapes exist: the slash series (ACRW-2026/00469, five digits) and the hyphen series
 * (CRPR-2026-28, no padding; measured 2026-12-01 on a COD reference "CRPR-2026-28, 29").
 */
const INVOICE_NUMBER = /^[A-Z]{3,6}-\d{4}(?:\/\d{5}|-\d{1,6})$/;
const SERIES_NUMBER = /^([A-Z]{3,6}-\d{4}[/-])(\d+)$/;
const SHORTHAND = /^\d{1,6}$/;
const ORDER_KEY = /^\d{5}-\d{6}$/;
const BARE_INVOICE = /^\d{4}\/\d{5}$/;

/**
 * THE INVOICE NUMBERS OF A LIST, SHORTHAND EXPANDED. A bare number after a full one continues its series:
 * "CRPR-2026-28, 29" is CRPR-2026-28 and CRPR-2026-29 (the accountant writes the second as its serial
 * only). The width follows the full number it continues (the slash series is five digits, the hyphen
 * series is padded only when the full number is). A bare number with no full one before it stays as it is:
 * it is not completed from nothing. Used by the reference classifier and by the manual approval.
 */
export function splitInvoiceNumbers(raw: string | null | undefined): string[] {
  const tokens = (raw ?? "").split(/[\s,;]+/).filter(Boolean);
  const numbers: string[] = [];
  let series: { prefix: string; width: number } | null = null;
  for (const token of tokens) {
    const full = SERIES_NUMBER.exec(token);
    if (full) {
      const digits = full[2]!;
      series = {
        prefix: full[1]!,
        width:
          full[1]!.endsWith("/") || digits.startsWith("0") ? digits.length : 0,
      };
      numbers.push(token);
    } else if (series && SHORTHAND.test(token)) {
      numbers.push(`${series.prefix}${token.padStart(series.width, "0")}`);
    } else {
      numbers.push(token);
    }
  }
  return [...new Set(numbers)];
}

export function classifyCodReference(
  raw: string | null | undefined,
): GlsCodReferenceKind {
  const value = raw?.trim() ?? "";
  if (value === "") return { kind: "EMPTY" };
  if (ORDER_KEY.test(value)) return { kind: "ORDER_KEY", orderKey: value };
  if (BARE_INVOICE.test(value))
    return { kind: "BARE_INVOICE", suggestion: `ACRW-${value}` };
  const numbers = splitInvoiceNumbers(value);
  if (
    numbers.length > 0 &&
    numbers.every((token) => INVOICE_NUMBER.test(token))
  )
    return { kind: "INVOICES", invoiceNumbers: numbers };
  return { kind: "UNKNOWN" };
}

/** The client reference, when it is a webshop order key. */
export function orderKeyOf(raw: string | null | undefined): string | null {
  const value = raw?.trim() ?? "";
  return ORDER_KEY.test(value) ? value : null;
}
