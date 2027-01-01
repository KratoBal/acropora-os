import {
  repairScannedText,
  stockQuantityRefusal,
  type InventoryCountLineDetail as CountLine,
} from "@acropora/types";

/*
  MIT ÍR BE EGY KÉZI OLVASÓ A LELTÁR LAPJÁRA. Az olvasó billentyűzetként viselkedik: begépeli a kódot, és Entert küld, oda, ahol
  a fókusz épp áll.
*/

/** The scanned code without the spaces it may carry, its letters as the reader meant them. */
export function repairScan(raw: string): string {
  return repairScannedText(raw).replace(/[\s\u200b-\u200d\ufeff]/g, "");
}

/*
  A SZKENNER (os-leltar-s4): a kód a változat bármelyik vonalkódjára vagy a cikkszámra talál. Egy EAN/UPC alakú szám vezető nulla
  nélkül is ugyanaz a kód (a 12 jegyű UPC-A a 13 jegyű EAN 0-val), ezért 14 jegyre kiegészítve hasonlít; a szerver ugyanígy véd az
  ütközés ellen.
*/
export function barcodeKey(raw: string): string {
  const code = repairScan(raw).toUpperCase();
  return /^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length)
    ? code.padStart(14, "0")
    : code;
}

function lineOfBarcode(
  lines: readonly CountLine[],
  raw: string,
): CountLine | null {
  const key = barcodeKey(raw);
  if (!key) return null;
  return (
    lines.find((line) =>
      (line.barcodes ?? []).some((code) => barcodeKey(code) === key),
    ) ?? null
  );
}

export function findScannedLine(
  lines: readonly CountLine[],
  raw: string,
): CountLine | null {
  const typed = raw.trim().toUpperCase();
  const repaired = repairScan(raw).toUpperCase();
  return (
    lineOfBarcode(lines, raw) ??
    lines.find((line) => line.sku.toUpperCase() === typed) ??
    lines.find((line) => line.sku.toUpperCase() === repaired) ??
    null
  );
}

/** A count as people write it, with a comma or a point; null when it is not one, or too large to be one (a barcode). */
export function parseCount(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,15}(?:[.,]\d{1,6})?$/.test(text)) return null;
  const value = Number(text.replace(",", "."));
  return stockQuantityRefusal(value) ? null : value;
}

/** Shorter codes are not looked for at the end of a number: a count and a short code could be read two ways. */
const SHORTEST_TRAILING_CODE = 8;

export type CountEntry =
  | { kind: "count"; value: number }
  /** the next product was scanned into the field; `count`: the number typed before it, or null */
  | { kind: "scan"; line: CountLine; count: number | null }
  | { kind: "refused" };

/**
 * WHAT WAS WRITTEN INTO A LINE'S COUNT FIELD. The reader types wherever the focus is, so the next product's barcode can land here,
 * alone or right after a number that was not closed with Enter ("5" and then the code). A barcode is never saved as a count.
 */
export function readCountEntry(
  raw: string,
  lines: readonly CountLine[],
): CountEntry {
  const text = repairScan(raw);
  const scanned = text.length >= 4 ? lineOfBarcode(lines, text) : null;
  if (scanned) return { kind: "scan", line: scanned, count: null };
  const value = parseCount(text);
  if (value !== null) return { kind: "count", value };
  const bySku = findScannedLine(lines, text);
  if (bySku) return { kind: "scan", line: bySku, count: null };
  // the longest code first
  for (let cut = 1; cut <= text.length - SHORTEST_TRAILING_CODE; cut++) {
    const count = parseCount(text.slice(0, cut));
    const line = count === null ? null : lineOfBarcode(lines, text.slice(cut));
    if (line) return { kind: "scan", line, count };
  }
  return { kind: "refused" };
}
