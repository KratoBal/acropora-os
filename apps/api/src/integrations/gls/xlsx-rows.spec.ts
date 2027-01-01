import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { zip } from "../../testing/gls-xlsx.fixture.js";
import {
  XLSX_LIMITS,
  XLSX_MAX_COLUMNS,
  XLSX_MAX_DEPTH,
  XlsxReadError,
  readXlsxSheets,
} from "./xlsx-rows.js";

const sheetTags = (count: number) =>
  Array.from({ length: count }, (_, i) => `<sheet name="S${i}" id="R1"/>`).join(
    "",
  );
/** A workbook whose sheets all point at one worksheet part. */
const workbook = (
  rows: string,
  count = 1,
  more: Array<[string, string]> = [],
) =>
  zip([
    [
      "xl/workbook.xml",
      `<workbook><sheets>${sheetTags(count)}</sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships><Relationship Id="R1" Target="sheet.xml"/></Relationships>`,
    ],
    ["xl/sheet.xml", `<worksheet><sheetData>${rows}</sheetData></worksheet>`],
    ...more,
  ]);
const cell = (ref: string) => `<c r="${ref}"><v>1</v></c>`;
const tooLarge = (buffer: Buffer) =>
  assert.throws(
    () => readXlsxSheets(buffer),
    (error) =>
      error instanceof XlsxReadError && error.code === "XLSX_TOO_LARGE",
  );

describe("the settlement sheet reader", () => {
  it("keeps a cell and a row at the place the file gives them", () => {
    const rows = readXlsxSheets(
      workbook(`<row r="2">${cell("B2")}</row><row r="4">${cell("A4")}</row>`),
    ).get("S0");
    assert.deepEqual(rows, [[], [null, 1], [], [1]]);
  });

  it("reads a sheet far larger than any real one", () => {
    const rows = Array.from(
      { length: 900 },
      (_, i) =>
        `<row r="${i + 1}">${cell(`A${i + 1}`)}${cell(`AZ${i + 1}`)}</row>`,
    ).join("");
    const read = readXlsxSheets(workbook(rows)).get("S0")!;
    assert.equal(read.length, 900);
    assert.equal(read.at(-1)!.length, 52);
  });

  it("refuses a position that would make it fill up without end", () => {
    tooLarge(workbook(`<row r="2000000000">${cell("A1")}</row>`));
    tooLarge(workbook(`<row r="1e999">${cell("A1")}</row>`));
    tooLarge(workbook(`<row r="1">${cell("ZZZZZZ1")}</row>`));
    tooLarge(workbook(`<row r="1">${cell(`${"Z".repeat(400)}1`)}</row>`));
  });

  it("counts over the whole workbook, not per sheet", () => {
    const rows = `<row r="${XLSX_LIMITS.cells / 2}">${cell("A1")}</row>`;
    assert.equal(readXlsxSheets(workbook(rows, 1)).size, 1);
    tooLarge(workbook(rows, 3));
  });

  it("refuses more elements and attributes than the limit", () => {
    // in a part of their own: no row or cell is made of them
    const styles = (body: string) =>
      workbook("", 1, [["xl/sharedStrings.xml", `<sst>${body}</sst>`]]);
    assert.equal(readXlsxSheets(styles("<a/>".repeat(1_000))).size, 1);
    tooLarge(styles("<a/>".repeat(XLSX_LIMITS.elements)));
    const attributes = Array.from(
      { length: XLSX_LIMITS.elements },
      (_, i) => `a${i}=""`,
    ).join(" ");
    tooLarge(styles(`<a ${attributes}/>`));
  });

  it("counts a text for every cell that shows it", () => {
    const text = "x".repeat(XLSX_LIMITS.text / 10);
    const file = (cells: number) =>
      workbook(
        Array.from(
          { length: cells },
          () => '<row><c t="s"><v>0</v></c></row>',
        ).join(""),
        1,
        [["xl/sharedStrings.xml", `<sst><si><t>${text}</t></si></sst>`]],
      );
    assert.equal(readXlsxSheets(file(10)).get("S0")!.length, 10);
    tooLarge(file(11));
    const inline = `<row><c t="inlineStr"><is><t>${text}</t></is></c></row>`;
    tooLarge(workbook(inline.repeat(11)));
  });

  it("refuses elements nested deeper than the limit", () => {
    const nested = (depth: number) =>
      workbook("", 1, [
        ["xl/sharedStrings.xml", "<a>".repeat(depth) + "</a>".repeat(depth)],
      ]);
    assert.equal(readXlsxSheets(nested(XLSX_MAX_DEPTH)).size, 1);
    tooLarge(nested(XLSX_MAX_DEPTH + 1));
  });

  it("refuses a row wider than the limit", () => {
    assert.equal(
      readXlsxSheets(workbook(`<row>${cell("ALL1")}</row>`)).get("S0")![0]!
        .length,
      XLSX_MAX_COLUMNS,
    );
    tooLarge(workbook(`<row>${cell("ALM1")}</row>`));
  });

  it("refuses more unpacked bytes than the limit, and does not unpack what it does not read", () => {
    const blank = " ".repeat(XLSX_LIMITS.bytes + 1);
    tooLarge(workbook(blank));
    tooLarge(workbook(" ".repeat(XLSX_LIMITS.bytes * 0.6), 2));
    assert.equal(
      readXlsxSheets(workbook("", 1, [["xl/media/picture.png", blank]])).size,
      1,
    );
  });

  it("stops unpacking at the limit, not after it", () => {
    // the packed part is broken near its end: only who unpacks past the limit gets that far
    const buffer = workbook(" ".repeat(XLSX_LIMITS.bytes * 3));
    const directory = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    buffer.fill(0xff, directory - 64, directory);
    tooLarge(buffer);
  });
});
