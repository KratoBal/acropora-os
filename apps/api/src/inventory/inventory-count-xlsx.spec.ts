import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InventoryCountDetail } from "@acropora/types";

import {
  InventoryCountXlsx,
  LOST_LEADING_ZERO_REASON,
  sumRepeatedSkus,
} from "./inventory-count-xlsx.js";

const detail: InventoryCountDetail = {
  id: "count-1",
  countNumber: "LELTAR-1",
  status: "DRAFT",
  warehouseId: "warehouse-1",
  warehouseName: "Fő raktár",
  startedByName: "Teszt Felhasználó",
  createdAt: "2026-07-21T10:00:00.000Z",
  uploadedAt: null,
  correctedAt: null,
  lines: [
    {
      id: "line-1",
      variantId: "variant-1",
      sku: "REEF-SALT-01",
      productName: "Reef Salt",
      expectedQty: "12",
      countedQty: null,
      differenceQty: null,
      syncStatus: "PENDING",
      syncError: null,
    },
    {
      id: "line-2",
      variantId: "variant-2",
      sku: "PUMP-XL",
      productName: "Reef Pumpa XL",
      expectedQty: "3.5",
      countedQty: null,
      differenceQty: null,
      syncStatus: "PENDING",
      syncError: null,
    },
  ],
};

describe("InventoryCountXlsx", () => {
  it("builds a real xlsx (zip) buffer, not an unresolved promise", async () => {
    const xlsx = new InventoryCountXlsx();
    const buffer = await xlsx.buildTemplate(detail);

    assert.ok(
      Buffer.isBuffer(buffer),
      "buildTemplate must resolve to a Buffer",
    );
    // XLSX files are zip archives; zip files start with the "PK" signature.
    assert.equal(buffer.subarray(0, 2).toString("ascii"), "PK");
  });

  /*
    A LELTÁRÍV 0-VAL INDUL (Balázs, 2026-10-07, kártya 49db3012). MI PIROSÍT:
    egy számolatlan sor a várt készlettel jön vissza (csendes „egyezés”), vagy
    a várt oszlop is nullázódik.
  */
  it("starts an uncounted row's counted quantity at zero, and shows the current quantity as 0 (Balázs, 2026-12-16)", async () => {
    const xlsx = new InventoryCountXlsx();
    const buffer = await xlsx.buildTemplate(detail);
    const { rows } = await xlsx.parseUpload(buffer);

    assert.deepEqual(
      rows.map((row) => [row.sku, row.countedQty]),
      [
        ["REEF-SALT-01", "0"],
        ["PUMP-XL", "0"],
      ],
    );

    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as never);
    const sheet = workbook.getWorksheet("Leltár")!;
    assert.deepEqual(
      [2, 3].map((row) => [
        sheet.getRow(row).getCell(3).value,
        sheet.getRow(row).getCell(4).value,
      ]),
      [
        [0, 0],
        [0, 0],
      ],
    );
  });

  it("keeps a previously uploaded count on re-download; the rest starts at zero", async () => {
    const partiallyCounted: InventoryCountDetail = {
      ...detail,
      lines: [{ ...detail.lines[0]!, countedQty: "10" }, detail.lines[1]!],
    };
    const xlsx = new InventoryCountXlsx();
    const buffer = await xlsx.buildTemplate(partiallyCounted);
    const { rows } = await xlsx.parseUpload(buffer);

    assert.equal(
      rows.find((row) => row.sku === "REEF-SALT-01")?.countedQty,
      "10",
    );
    assert.equal(rows.find((row) => row.sku === "PUMP-XL")?.countedQty, "0");
  });

  it("keeps an uploaded count of zero on re-download", async () => {
    const zeroCounted: InventoryCountDetail = {
      ...detail,
      lines: [{ ...detail.lines[0]!, countedQty: "0" }, detail.lines[1]!],
    };
    const xlsx = new InventoryCountXlsx();
    const { rows } = await xlsx.parseUpload(
      await xlsx.buildTemplate(zeroCounted),
    );
    assert.equal(
      rows.find((row) => row.sku === "REEF-SALT-01")?.countedQty,
      "0",
    );
  });

  it("treats a blank counted-quantity cell as not entered, not as zero", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Leltár");
    sheet.addRow([
      "Cikkszám",
      "Termék",
      "Jelenlegi mennyiség",
      "Leltározott mennyiség",
    ]);
    sheet.addRow(["REEF-SALT-01", "Reef Salt", 12, null]);
    sheet.addRow(["PUMP-XL", "Reef Pumpa XL", 3.5, 5]);
    const buffer = (await workbook.xlsx.writeBuffer()) as unknown as Buffer;

    const xlsx = new InventoryCountXlsx();
    const { rows } = await xlsx.parseUpload(buffer);

    // Only the row with an actual value comes back; the blank row is
    // skipped entirely rather than being reported as counted-as-zero.
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.sku, "PUMP-XL");
  });

  it("rejects a workbook missing the required columns", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Leltár");
    sheet.addRow(["Valami más oszlop"]);
    sheet.addRow(["x"]);
    const buffer = (await workbook.xlsx.writeBuffer()) as unknown as Buffer;

    const xlsx = new InventoryCountXlsx();
    await assert.rejects(() => xlsx.parseUpload(buffer));
  });

  it("rejects a non-numeric counted quantity", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Leltár");
    sheet.addRow([
      "Cikkszám",
      "Termék",
      "Jelenlegi mennyiség",
      "Leltározott mennyiség",
    ]);
    sheet.addRow(["REEF-SALT-01", "Reef Salt", 12, "sok"]);
    const buffer = (await workbook.xlsx.writeBuffer()) as unknown as Buffer;

    const xlsx = new InventoryCountXlsx();
    await assert.rejects(() => xlsx.parseUpload(buffer));
  });

  /*
    A NEGATÍV SZÁM A FELTÖLTÉSEN SEM MEGY ÁT (barracuda átvétele, #1576): a kézi
    út (`updateLineCount`) eddig is tiltotta. MI PIROSÍT: ha a -5 átmegy, vagy ha
    a 0 is fennakad (a határ).
  */
  async function uploadWith(counted: unknown) {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Leltár");
    sheet.addRow([
      "Cikkszám",
      "Termék",
      "Jelenlegi mennyiség",
      "Leltározott mennyiség",
    ]);
    sheet.addRow(["PUMP-XL", "Reef Pumpa XL", 3, 2]);
    sheet.addRow(["REEF-SALT-01", "Reef Salt", 12, counted]);
    return (await workbook.xlsx.writeBuffer()) as unknown as Buffer;
  }

  it("rejects a negative counted quantity, naming the row and the SKU", async () => {
    const xlsx = new InventoryCountXlsx();
    await assert.rejects(
      async () => xlsx.parseUpload(await uploadWith(-5)),
      (error: Error) => {
        assert.equal(
          error.message,
          "Érvénytelen sor (3. sor, REEF-SALT-01): a leltározott mennyiség nem lehet negatív.",
        );
        return true;
      },
    );
  });

  it("rejects a barcode in the counted column, naming the row", async () => {
    await assert.rejects(
      async () =>
        new InventoryCountXlsx().parseUpload(await uploadWith(4260119450486)),
      /^BadRequestException: Érvénytelen sor \(3\. sor, REEF-SALT-01\): A\(z\) 4260119450486 nem lehet darabszám/,
    );
  });

  it("still accepts zero (the boundary)", async () => {
    const xlsx = new InventoryCountXlsx();
    const { rows } = await xlsx.parseUpload(await uploadWith(0));
    assert.deepEqual(
      rows.map((row) => [row.sku, row.countedQty]),
      [
        ["PUMP-XL", "2"],
        ["REEF-SALT-01", "0"],
      ],
    );
  });

  /*
    A LETÖLTÉSKORI ÉRTÉK ÉS A SZÁM-CELLÁK (os-leltar-s1, acrobot 75427). MI PIROSÍT: a sablonban nincs rejtett "Letöltéskori érték"
    oszlop, vagy nem a kitöltés értékét viszi; a visszatöltés nem olvassa ki; egy régi lap (oszlop nélkül) nem tölthető vissza; a
    tizedesvessző, az ezres-szóköz vagy a képlet-cella az egész fájlt elutasítja.
  */
  it("the template carries the download value in a hidden column, and the upload reads it back", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const xlsx = new InventoryCountXlsx();
    const template = await xlsx.buildTemplate({
      ...detail,
      lines: [{ ...detail.lines[0]!, countedQty: "4" }, detail.lines[1]!],
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(template as unknown as ArrayBuffer);
    const sheet = book.worksheets[0]!;
    assert.equal(sheet.getRow(1).getCell(5).value, "Letöltéskori érték");
    assert.equal(sheet.getColumn(5).hidden, true);
    assert.deepEqual(
      [2, 3].map((n) => [
        sheet.getRow(n).getCell(4).value,
        sheet.getRow(n).getCell(5).value,
      ]),
      [
        [4, 4],
        [0, 0],
      ],
    );
    sheet.getRow(3).getCell(4).value = 2;
    const parsed = await xlsx.parseUpload(
      (await book.xlsx.writeBuffer()) as unknown as Buffer,
    );
    assert.deepEqual(
      parsed.rows.map((row) => [row.sku, row.countedQty, row.exportedQty]),
      [
        ["REEF-SALT-01", "4", "4"],
        ["PUMP-XL", "2", "0"],
      ],
    );
  });

  it("reads a decimal comma, a thousands space and a formula cell, and an older sheet without the hidden column", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Leltár");
    sheet.addRow([
      "Cikkszám",
      "Termék",
      "Jelenlegi mennyiség",
      "Leltározott mennyiség",
    ]);
    sheet.addRow(["A-1", "Só", 1, "12,5"]);
    sheet.addRow(["A-2", "Pumpa", 1, "1 200"]);
    sheet.addRow(["A-3", "Kő", 1, { formula: "3+4", result: 7 }]);
    const parsed = await new InventoryCountXlsx().parseUpload(
      (await workbook.xlsx.writeBuffer()) as unknown as Buffer,
    );
    assert.deepEqual(
      parsed.rows.map((row) => [row.sku, row.countedQty, row.exportedQty]),
      [
        ["A-1", "12.5", undefined],
        ["A-2", "1200", undefined],
        ["A-3", "7", undefined],
      ],
    );
    assert.deepEqual(
      parsed.barcodeRows,
      [],
      "an older sheet has no barcode column",
    );
  });

  /*
    A VONALKÓD OSZLOP (os-leltar-s4). MI PIROSÍT: a lap nem viszi le az elsődleges kódot; az oszlop nem szöveg formátumú (a beírt
    vezető nulla elveszne); a meg nem számolt sor kódja kimarad; a számként tárolt, vezető nullát vesztett kód belső kódként megy
    tovább.
  */
  it("downloads the primary barcode as text in the last column, and reads it back for a counted and an uncounted row", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const xlsx = new InventoryCountXlsx();
    const template = await xlsx.buildTemplate({
      ...detail,
      lines: [
        { ...detail.lines[0]!, barcodes: ["0012345678905", "BELSO1"] },
        { ...detail.lines[1]!, barcodes: [] },
      ],
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(template as unknown as ArrayBuffer);
    const sheet = book.worksheets[0]!;
    assert.equal(sheet.getRow(1).getCell(6).value, "Vonalkód");
    assert.equal(sheet.getColumn(6).hidden, false);
    assert.equal(
      sheet.getColumn(5).hidden,
      true,
      "the hidden column stays where it was",
    );
    assert.equal(sheet.getColumn(6).numFmt, "@");
    assert.deepEqual(
      [2, 3].map((n) => sheet.getRow(n).getCell(6).value),
      ["0012345678905", ""],
    );

    // the second row is scanned only: its counted cell is cleared
    sheet.getRow(3).getCell(4).value = null;
    sheet.getRow(3).getCell(6).value = " 5998200310010 ";
    const parsed = await xlsx.parseUpload(
      (await book.xlsx.writeBuffer()) as unknown as Buffer,
    );
    assert.deepEqual(
      parsed.rows.map((row) => row.sku),
      ["REEF-SALT-01"],
    );
    assert.deepEqual(parsed.barcodeRows, [
      { sku: "REEF-SALT-01", code: "0012345678905", sourceRowNumber: 2 },
      { sku: "PUMP-XL", code: "5998200310010", sourceRowNumber: 3 },
    ]);
  });

  it("refuses a numeric cell that lost its leading zero, and keeps a numeric EAN and a formula result", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Leltár");
    sheet.addRow(["Cikkszám", "Leltározott mennyiség", "Vonalkód"]);
    // 0012345678905 typed as a number
    sheet.addRow(["A-1", 1, 12345678905]);
    sheet.addRow(["A-2", 1, 5998200310010]);
    sheet.addRow(["A-3", 1, { formula: "A1", result: "BELSO7" }]);
    const parsed = await new InventoryCountXlsx().parseUpload(
      (await workbook.xlsx.writeBuffer()) as unknown as Buffer,
    );
    assert.deepEqual(parsed.barcodeRows, [
      {
        sku: "A-1",
        code: "12345678905",
        sourceRowNumber: 2,
        rejection: LOST_LEADING_ZERO_REASON,
      },
      { sku: "A-2", code: "5998200310010", sourceRowNumber: 3 },
      { sku: "A-3", code: "BELSO7", sourceRowNumber: 4 },
    ]);
  });

  it("sums a SKU on several rows exactly, any case, and drops the merged row's download value (review point 8)", () => {
    const { rows, summedRows } = sumRepeatedSkus([
      { sku: "A-1", countedQty: "0.1", exportedQty: "0", sourceRowNumber: 2 },
      { sku: "B-2", countedQty: "5", exportedQty: "5", sourceRowNumber: 3 },
      { sku: "a-1", countedQty: "0.2", sourceRowNumber: 9 },
    ]);
    assert.deepEqual(rows, [
      { sku: "A-1", countedQty: "0.3", sourceRowNumber: 2 },
      { sku: "B-2", countedQty: "5", exportedQty: "5", sourceRowNumber: 3 },
    ]);
    assert.deepEqual(summedRows, [
      { sku: "A-1", rows: [2, 9], countedQty: "0.3" },
    ]);
  });
});
