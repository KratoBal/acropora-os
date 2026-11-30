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
 * A SZABÁLY: csatolás és hozzárendelés előtt a PDF szövegét elolvassuk, és az olvasott számot a soréval vetjük össze. Ami nem egyezés, az
 * megerősítés nélkül NEM megy végbe: eltérésnél 409 `PDF_NUMBER_MISMATCH` mindkét számmal, a nem ellenőrizhető számnál 409
 * `PDF_NUMBER_UNVERIFIED`; a hívó kifejezetten megerősítheti (`confirmNumberCheck`), és a megerősítés az audit naplóba is kerül. NEM TILT.
 *
 * HÁROM KIMENET, ÉS A KÖZTÜK LÉVŐ KÜLÖNBSÉG A LÉNYEG:
 *   match       a PDF CÍMKÉZETT saját száma a soré; címke nélkül a sor száma a szövegben a dokumentum SAJÁT számaként áll (nem hivatkozott
 *               másik számlaként). A címkézett szám DÖNT, ha van (barracuda #3078 review): egy dokumentum a sorra nem illő számokat is
 *               kiírhat (korábbi számlák táblája, hátralék), és a puszta jelenlét ezt egyezésnek venné.
 *   mismatch    a PDF címkézett saját száma más, mint a soré: a hiba, amit zárunk
 *   unverified  nincs szövegréteg (beszkennelt), vagy egyetlen szám sem olvasható ki, vagy a fájl olvashatatlan: NEM állítjuk, hogy rossz,
 *               de a felület ilyenkor is rákérdez (acrobot döntése, 2026-11-30: a mai hiba egy nem nézett kézi csatolás volt, a kattintás olcsó),
 *               más szöveggel, és az audit napló a nem ellenőrzött jelölést is megőrzi.
 *
 * A NÉMA TÉVEDÉS IRÁNYA: az ellenőrzés tévedhet a „mismatch" vagy az „unverified" felé (egy furcsa elrendezésű jó PDF-et gyanúsnak lát): az
 * emberi megerősítés ezt feloldja, a kár egy kattintás. A másik irány (rossz PDF átmegy) a címke nélküli, jelenlét-alapú egyezésnél lehetséges.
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
  /*
    A CÍMKÉZETT SAJÁT SZÁM DÖNT, HA VAN (barracuda #3078 review, 63768): a `readInvoiceText` ugyanezt tanulta meg 2026-10-01-én egy MVM-számlán
    („a korábbi számlák listája a számla végén"): egy dokumentum a SORÁ NEM illő számokat is kiírhat (korábbi számlák táblája, hátralék sor),
    ezért a puszta jelenlét NEM bizonyít. A decemberi FCSM PDF kiírhatja a novemberi számot egy hátralék sorban, és ha az nem a hivatkozás
    mintájában áll, a jelenlét-vizsgálat csendben átengedné a rossz hónapot -- a mai hiba tükre. A téves eltérés ára egy megerősítő kattintás, a
    téves egyezés ára egy rossz PDF egy pénzügyi soron.
      címkézett saját szám van    egyenlő a sorééval -> match, eltér -> mismatch (a PDF-ben talált saját számmal)
      nincs címkézett szám        a puszta jelenlét match (nem hivatkozott másik számlaként), különben nem ellenőrizhető
  */
  const reading = readInvoiceText(lines);
  if (reading.numberFrom === "LABEL" && reading.invoiceNumber)
    return compactNumber(reading.invoiceNumber) === rowKey
      ? { kind: "match" }
      : { kind: "mismatch", foundNumber: reading.invoiceNumber };
  const referenced = referencedNumbers(lines);
  // a sor száma a szövegben, és NEM hivatkozott másik számlaként (előző, eredeti, módosított ...)
  if (
    compactNumber(lines.join("\n")).includes(rowKey) &&
    !referenced.has(rowKey)
  )
    return { kind: "match" };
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
