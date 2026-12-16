import { BadRequestException, Injectable } from "@nestjs/common";
import ExcelJS from "exceljs";
import type { InventoryCountDetail } from "@acropora/types";

const SHEET_NAME = "Leltár";
/**
 * A LETÖLTÉSKORI ÉRTÉK, REJTETT OSZLOPBAN (os-leltar-s1, acrobot 75427, a B út): a "Leltározott mennyiség" a letöltés pillanatában. A
 * visszatöltés ebből tudja, hogy egy sorhoz a lap kitöltője NEM nyúlt, és akkor nem írja felül, amit közben valaki más beírt. A 0-s
 * kitöltés (Balázs, 2026-10-07: a kihagyott polc 0 legyen) változatlan.
 */
const EXPORTED_HEADER = "Letöltéskori érték";
const HEADERS = [
  "Cikkszám",
  "Termék",
  "Jelenlegi mennyiség",
  "Leltározott mennyiség",
  EXPORTED_HEADER,
] as const;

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

export interface InventoryCountUploadParseResult {
  rows: InventoryCountUploadRow[];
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
      sheet.addRow([line.sku, line.productName, 0, prefill, prefill]);
    }
    sheet.columns.forEach((column) => {
      column.width = 24;
    });
    sheet.getColumn(HEADERS.length).hidden = true;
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
    if (!skuColumn || !countedColumn) {
      throw new BadRequestException(
        "A fájl kötelező oszlopai: Cikkszám és Leltározott mennyiség.",
      );
    }

    const rows: InventoryCountUploadRow[] = [];
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const source = sheet.getRow(rowNumber);
      const sku = text(source.getCell(skuColumn).value);
      const countedCell = source.getCell(countedColumn).value;
      const countedText = text(
        typeof countedCell === "object" && countedCell !== null
          ? cellNumber(countedCell)
          : countedCell,
      );
      if (!sku && !countedText) continue;
      if (!sku) {
        throw new BadRequestException(
          `Érvénytelen sor (${rowNumber}. sor): hiányzik a cikkszám.`,
        );
      }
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
    return { rows };
  }
}
