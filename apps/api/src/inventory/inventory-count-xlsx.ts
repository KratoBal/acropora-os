import { BadRequestException, Injectable } from "@nestjs/common";
import ExcelJS from "exceljs";
import {
  stockQuantityRefusal,
  type InventoryCountDetail,
} from "@acropora/types";

import { eanCheckDigitValid } from "../products/barcode.util.js";

const SHEET_NAME = "Leltár";
/**
 * A LETÖLTÉSKORI ÉRTÉK, REJTETT OSZLOPBAN (os-leltar-s1, acrobot 75427, a B út): a "Leltározott mennyiség" a letöltés pillanatában. A
 * visszatöltés ebből tudja, hogy egy sorhoz a lap kitöltője NEM nyúlt, és akkor nem írja felül, amit közben valaki más beírt. A 0-s
 * kitöltés (Balázs, 2026-10-07: a kihagyott polc 0 legyen) változatlan.
 */
const EXPORTED_HEADER = "Letöltéskori érték";
/**
 * A VONALKÓD OSZLOP (os-leltar-s4), a rejtett oszlop után, így a régi lap és a meglévő oszlopok helye nem változik. Le: a változat
 * elsődleges kódja, üres, ha nincs. Vissza: a beírt kód HOZZÁADÁS (acrobot 75490), a meglévőt nem írja felül és nem törli; az üres
 * cella semmit nem jelent.
 */
const BARCODE_HEADER = "Vonalkód";
const HEADERS = [
  "Cikkszám",
  "Termék",
  "Jelenlegi mennyiség",
  "Leltározott mennyiség",
  EXPORTED_HEADER,
  BARCODE_HEADER,
] as const;
const columnOf = (header: (typeof HEADERS)[number]) =>
  HEADERS.indexOf(header) + 1;

const text = (value: unknown) => String(value ?? "").trim();
const key = (value: unknown) =>
  text(value)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toLowerCase();

export interface InventoryCountUploadRow {
  sku: string;
  countedQty: string;
  /** a sor értéke letöltéskor (a rejtett oszlop); hiányzik egy régi vagy kézzel készült lapon */
  exportedQty?: string;
  sourceRowNumber: number;
}

/**
 * EGY CELLA SZÁMKÉNT (os-leltar-s1): a szám-cella maga, a képlet-cella az eredménye (eddig "[object Object]" lett belőle, és az egész
 * fájl elbukott), a szöveg tizedesvesszővel és ezres-szóközzel is ("12,5", "1 200"). Üres: `null`.
 */
export function cellNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (typeof value === "object" && value !== null && "result" in value)
    return cellNumber((value as { result: unknown }).result);
  const raw = String(value).trim();
  if (!raw) return null;
  return Number(raw.replace(/[\s\u00a0]/g, "").replace(",", "."));
}

export interface InventoryCountUploadBarcodeRow {
  sku: string;
  code: string;
  sourceRowNumber: number;
  /** set when the cell itself cannot be a barcode; the row's count is still read */
  rejection?: string;
}

export const LOST_LEADING_ZERO_REASON =
  "A cella számként tárolta a kódot, és a vezető nulla elveszhetett. Írd be szövegként (a sablon oszlopa szöveg formátumú).";

/**
 * A vonalkód cellája szövegként. Egy számként tárolt cellából a vezető nulla eltűnik (0012345678905 -> 12345678905), és a maradék
 * egy másik, belső kódnak látszana: ha a cella szám, a hossza nem GS1-hossz, és nullákkal kiegészítve érvényes EAN lenne, a sor
 * nem íródik, hanem hibalistára kerül.
 */
export function barcodeCell(
  value: unknown,
): { code: string; rejection?: string } | null {
  // a formula cell is its result, a hyperlink cell its text
  if (typeof value === "object" && value !== null && "result" in value)
    return barcodeCell((value as { result: unknown }).result);
  if (typeof value === "object" && value !== null && "text" in value)
    return barcodeCell((value as { text: unknown }).text);
  const number = value;
  if (typeof number === "number") {
    const code = Number.isInteger(number) ? String(number) : text(number);
    const lostZero =
      Number.isInteger(number) &&
      ![8, 12, 13, 14].includes(code.length) &&
      [8, 12, 13].some(
        (length) =>
          code.length < length &&
          eanCheckDigitValid(code.padStart(length, "0")) === true,
      );
    return lostZero ? { code, rejection: LOST_LEADING_ZERO_REASON } : { code };
  }
  const code = text(value);
  return code ? { code } : null;
}

/**
 * KÉT POLC, KÉT SOR (leltár-átnézés 8. pont, acrobot 75591): ugyanaz a cikkszám a lapon több sorban egy termék két helyét
 * jelenti, tehát a számolt mennyiségek ÖSSZEADÓDNAK (eddig az utolsó sor nyert, és a kétpolcos termék alulszámolódott). Az üres
 * cella nem nulla: a nem számolt sor nem vesz részt az összegben. Az összeadott sor letöltéskori értéke elmarad: két sor
 * szándékos számolás, nem érintetlen lap. A válasz megnevezi a cikkszámot és a sorokat.
 */
export interface InventoryCountSummedRow {
  sku: string;
  rows: number[];
  countedQty: string;
}

const SCALE = 1_000_000; // the column's six decimals, so a sum of decimals stays exact
function sumQuantities(values: readonly string[]): string {
  const micro = values.reduce(
    (total, value) => total + BigInt(Math.round(Number(value) * SCALE)),
    0n,
  );
  const whole = micro / BigInt(SCALE);
  const fraction = (micro % BigInt(SCALE)).toString().padStart(6, "0");
  return fraction === "000000"
    ? whole.toString()
    : `${whole}.${fraction.replace(/0+$/, "")}`;
}

export function sumRepeatedSkus(rows: readonly InventoryCountUploadRow[]): {
  rows: InventoryCountUploadRow[];
  summedRows: InventoryCountSummedRow[];
} {
  const groups = new Map<string, InventoryCountUploadRow[]>();
  for (const row of rows) {
    const key = row.sku.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const merged: InventoryCountUploadRow[] = [];
  const summedRows: InventoryCountSummedRow[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    if (group.length === 1) {
      merged.push(first);
      continue;
    }
    const countedQty = sumQuantities(group.map((row) => row.countedQty));
    merged.push({
      sku: first.sku,
      countedQty,
      sourceRowNumber: first.sourceRowNumber,
    });
    summedRows.push({
      sku: first.sku,
      rows: group.map((row) => row.sourceRowNumber),
      countedQty,
    });
  }
  return { rows: merged, summedRows };
}

export interface InventoryCountUploadParseResult {
  rows: InventoryCountUploadRow[];
  summedRows: InventoryCountSummedRow[];
  barcodeRows: InventoryCountUploadBarcodeRow[];
}

@Injectable()
export class InventoryCountXlsx {
  async buildTemplate(detail: InventoryCountDetail): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(SHEET_NAME);
    sheet.addRow([...HEADERS]);
    sheet.getRow(1).font = { bold: true };
    for (const line of detail.lines) {
      // The counted column starts at 0, not at the expected quantity
      // (Balázs, 2026-10-07 05:48 UTC: „legyen minden tételnél 0 a
      // leltárívén”, card 49db3012). Pre-filling it with the expected stock
      // made an uncounted row look counted: it came back as a match, and a
      // missed shelf was confirmed silently. Now a row nobody counted comes
      // back as 0, so what is left out becomes zero stock on correction.
      // A count uploaded earlier (a re-download after a partial upload) is a
      // real count and is kept, a 0 included.
      const prefill = line.countedQty !== null ? Number(line.countedQty) : 0;
      /*
        A "JELENLEGI MENNYISÉG" A LAPON 0 (Balázs, 2026-12-16 17:40 UTC, Leltár szál; acrobot 75444): a lezárás abszolút (minden tétel
        a leltározott mennyiségre áll), tehát a rendszer száma a lapon csak arra lenne jó, hogy valaki a polc helyett azt írja be. Az
        indításkori szám a felületen továbbra is látszik.
      */
      sheet.addRow([
        line.sku,
        line.productName,
        0,
        prefill,
        prefill,
        line.barcodes?.[0] ?? "",
      ]);
    }
    sheet.columns.forEach((column) => {
      column.width = 24;
    });
    sheet.getColumn(columnOf(EXPORTED_HEADER)).hidden = true;
    // text, so a code typed into the sheet keeps its leading zero
    sheet.getColumn(columnOf(BARCODE_HEADER)).numFmt = "@";
    return (await workbook.xlsx.writeBuffer()) as unknown as Buffer;
  }

  async parseUpload(buffer: Buffer): Promise<InventoryCountUploadParseResult> {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    } catch {
      throw new BadRequestException("A feltöltött fájl nem olvasható XLSX.");
    }
    const sheet = workbook.getWorksheet(SHEET_NAME) ?? workbook.worksheets[0];
    if (!sheet) {
      throw new BadRequestException("A feltöltött fájl üres.");
    }

    const headerRow = sheet.getRow(1).values as ExcelJS.CellValue[];
    const columnByKey = new Map<string, number>();
    headerRow.forEach((header, column) => {
      if (!column || !text(header)) return;
      columnByKey.set(key(header), column);
    });
    const skuColumn =
      columnByKey.get(key("Cikkszám")) ?? columnByKey.get("sku");
    const countedColumn =
      columnByKey.get(key("Leltározott mennyiség")) ??
      columnByKey.get(key("countedqty"));
    const exportedColumn = columnByKey.get(key(EXPORTED_HEADER));
    const barcodeColumn = columnByKey.get(key(BARCODE_HEADER));
    if (!skuColumn || !countedColumn) {
      throw new BadRequestException(
        "A fájl kötelező oszlopai: Cikkszám és Leltározott mennyiség.",
      );
    }

    const rows: InventoryCountUploadRow[] = [];
    const barcodeRows: InventoryCountUploadBarcodeRow[] = [];
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const source = sheet.getRow(rowNumber);
      const sku = text(source.getCell(skuColumn).value);
      const countedCell = source.getCell(countedColumn).value;
      const countedText = text(
        typeof countedCell === "object" && countedCell !== null
          ? cellNumber(countedCell)
          : countedCell,
      );
      const barcode = barcodeColumn
        ? barcodeCell(source.getCell(barcodeColumn).value)
        : null;
      if (!sku && !countedText && !barcode) continue;
      if (!sku) {
        throw new BadRequestException(
          `Érvénytelen sor (${rowNumber}. sor): hiányzik a cikkszám.`,
        );
      }
      // a barcode is read whether or not the row is counted: scanning a code in is a job of its own
      if (barcode)
        barcodeRows.push({ sku, ...barcode, sourceRowNumber: rowNumber });
      // A blank "Leltározott mennyiség" cell means the row wasn't counted at
      // all — it must NOT be coerced to 0 (Number(null) === 0), or an
      // untouched/accidentally cleared cell would zero out that product's
      // stock on correction. Skip it here so the line keeps its previous
      // (possibly still-unset) countedQty and shows up as still pending.
      if (!countedText) continue;
      const countedQty = cellNumber(countedCell) ?? Number.NaN;
      if (!Number.isFinite(countedQty)) {
        throw new BadRequestException(
          `Érvénytelen sor (${rowNumber}. sor, ${sku}): a leltározott mennyiség nem szám.`,
        );
      }
      // A KÉZI ÚTTAL AZONOS SZABÁLY (`updateLineCount`: a 0 alatti érték
      // érvénytelen). Enélkül egy -5 a korrekcióban negatív készletet könyvelne,
      // és UNAS-gazdájú terméknél az élő boltba is kimenne; sem a
      // `markUploaded`, sem az adatbázis nem fogja meg (barracuda átvétele,
      // #1576, 2026-10-07).
      if (countedQty < 0) {
        throw new BadRequestException(
          `Érvénytelen sor (${rowNumber}. sor, ${sku}): a leltározott mennyiség nem lehet negatív.`,
        );
      }
      const refusal = stockQuantityRefusal(countedQty);
      if (refusal)
        throw new BadRequestException(
          `Érvénytelen sor (${rowNumber}. sor, ${sku}): ${refusal}`,
        );
      const exported = exportedColumn
        ? cellNumber(source.getCell(exportedColumn).value)
        : null;
      rows.push({
        sku,
        countedQty: String(countedQty),
        ...(exported !== null && Number.isFinite(exported)
          ? { exportedQty: String(exported) }
          : {}),
        sourceRowNumber: rowNumber,
      });
    }
    return { ...sumRepeatedSkus(rows), barcodeRows };
  }
}
