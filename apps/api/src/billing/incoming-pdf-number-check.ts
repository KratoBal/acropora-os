import {
  compactNumber,
  hasNoTextLayer,
  readInvoiceText,
  referencedNumbers,
} from "../missing-invoices/collection/invoice-text.js";
import { pdfTextLines } from "../purchasing/supplier-invoice-import/pdf-text-lines.js";

/**
 * A KÉZZEL CSATOLT / HOZZÁRENDELT PDF SZÁMA EGYEZIK-E A SORÉVAL (kártya c6e8632f, FCSM 224565SZC26, Balázs 2026-11-30 19:09 UTC).
 *
 * A MÉRT HIBA (élő adat, acrobot 63709): a 224565SZC26 sorához 11-20-án kézzel az OKTÓBERI számla PDF-je (203609SZC26) lett csatolva. A
 * csatolás és a hozzárendelés a PDF szövegét NEM olvasta, a fájl olvasatának számát pedig a SOR számával írta felül
 * (`incoming-pdf-attach.ts`: `textReading.invoiceNumber = row.documentNumber`), tehát a rendszer a rossz hónapot csendben elfogadta, és a
 * számla oldalán a rossz PDF látszott. Három azonos összegű havi sor egymás alatt: a rossz kattintás nem látszott.
 *
 * A SZABÁLY: csatolás és hozzárendelés előtt a PDF szövegét elolvassuk, és az olvasott számot a soréval vetjük össze. Eltérésnél a
 * művelet NEM megy végbe (409, `PDF_NUMBER_MISMATCH`, mindkét számmal), hacsak a hívó kifejezetten meg nem erősíti
 * (`confirmNumberMismatch`); a megerősítés az audit naplóba is kerül.
 *
 * HÁROM KIMENET, ÉS A KÖZTÜK LÉVŐ KÜLÖNBSÉG A LÉNYEG:
 *   match       a sor száma a PDF szövegében a dokumentum SAJÁT számaként áll (nem hivatkozott másik számlaként)
 *   mismatch    a sor száma nem áll a szövegben, és a PDF más számot visel sajátjaként: a hiba, amit zárunk
 *   unverified  nincs szövegréteg (beszkennelt), vagy egyetlen szám sem olvasható ki: NEM állítjuk, hogy rossz. A csatolás megy, és az
 *               audit napló rögzíti, hogy nem volt ellenőrizve. Egy beszkennelt, jó PDF letiltása rosszabb volna a hibánál.
 *
 * A NÉMA TÉVEDÉS IRÁNYA: az ellenőrzés tévedhet a „mismatch" felé (egy furcsa elrendezésű jó PDF-et gyanúsnak lát): az emberi megerősítés
 * ezt feloldja, a kár egy kattintás. A másik irány (rossz PDF átmegy) csak az `unverified` ágon lehetséges, és az ott naplózott.
 */
export type PdfNumberCheck =
  | { kind: "match" }
  | { kind: "mismatch"; foundNumber: string }
  | {
      kind: "unverified";
      reason: "NO_TEXT_LAYER" | "NO_NUMBER" | "UNREADABLE";
    };

/** A PDF szövegsoraiból (tiszta rész, a tesztek ezt hívják): egyezik-e a PDF száma a soréval. */
export function checkPdfLinesAgainstRow(
  lines: readonly string[],
  rowNumber: string,
): PdfNumberCheck {
  const rowKey = compactNumber(rowNumber);
  if (rowKey.length < 4) return { kind: "unverified", reason: "NO_NUMBER" };
  if (hasNoTextLayer(lines))
    return { kind: "unverified", reason: "NO_TEXT_LAYER" };
  const referenced = referencedNumbers(lines);
  // a sor száma a szövegben, és NEM hivatkozott másik számlaként (előző, eredeti, módosított ...)
  if (
    compactNumber(lines.join("\n")).includes(rowKey) &&
    !referenced.has(rowKey)
  )
    return { kind: "match" };
  const reading = readInvoiceText(lines);
  const own = reading.invoiceNumber;
  if (own && compactNumber(own) !== rowKey)
    return { kind: "mismatch", foundNumber: own };
  return { kind: "unverified", reason: "NO_NUMBER" };
}

/** A fájl bájtjaiból; egy olvashatatlan PDF `unverified`, nem hiba (a PDF-magic ellenőrzést a hívó már megtette). */
export async function checkPdfAgainstRow(
  bytes: Uint8Array,
  rowNumber: string,
  readLines: (bytes: Uint8Array) => Promise<string[]> = pdfTextLines,
): Promise<PdfNumberCheck> {
  let lines: string[];
  try {
    lines = await readLines(bytes);
  } catch {
    return { kind: "unverified", reason: "UNREADABLE" };
  }
  return checkPdfLinesAgainstRow(lines, rowNumber);
}
