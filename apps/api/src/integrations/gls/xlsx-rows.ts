import { inflateRawSync } from "node:zlib";
import { SaxesParser } from "saxes";

/**
 * A SMALL XLSX READER FOR THE SETTLEMENT FILES (GLS, Foxpost): sheet name ->
 * rows of cell values.
 *
 * Why not exceljs: it loads none of the GLS
 * files. Measured 2026-09-29 on all 84 of them (81 invoice attachments, 3
 * COD reports): "Cannot read properties of undefined (reading 'sheets')". GLS
 * writes the SpreadsheetML elements with a namespace prefix (`<x:workbook>`,
 * `<x:sheets>`, `<x:c>`), and exceljs only knows the unprefixed names. This
 * reader matches on local names, so the prefix does not matter.
 *
 * What the GLS files use, measured on the same 84: no shared strings; cells
 * typed `str` (text), `n` (number, dates as serial numbers) and `d` (ISO
 * date text). Shared strings (`s`), inline strings and booleans are read too,
 * so a change on their side does not silently empty a column.
 *
 * THE FILE COMES FROM OUTSIDE, SO WHAT IT MAY COST IS BOUNDED HERE, before the
 * memory is taken: the unpacked size, the XML elements and attributes, the rows
 * and cells a position in the sheet makes us fill up to it, and the text the
 * cells show. Measured 2027-01-01 on the real GLS and Foxpost files: at most
 * 95 kB, 8289 elements and attributes, 1573 rows and cells, 8338 characters
 * and 43 columns, elements at most 5 deep. Each limit is well above that, and
 * each but the columns and the depth counts over the whole workbook, not per part or per sheet.
 */

export type CellValue = string | number | boolean | null;
export type SheetRows = CellValue[][];

/** What one workbook may cost; see the head of this file. */
export const XLSX_LIMITS = {
  /** unpacked bytes of the parts that are read */
  bytes: 10 * 1024 * 1024,
  /** XML elements and their attributes together */
  elements: 200_000,
  /** rows and cells together, the empty ones before a position included */
  cells: 50_000,
  /** characters handed out in cells: a shared text counts for every cell that shows it */
  text: 1_000_000,
} as const;

/** Columns of one row: a reader looks a label up among them for every row. */
export const XLSX_MAX_COLUMNS = 1_000;
/** Elements open inside each other: a walk of the tree costs by its depth. */
export const XLSX_MAX_DEPTH = 16;

/** Counts one workbook's cost, and refuses it at the limit. */
class Budget {
  private readonly left: Record<keyof typeof XLSX_LIMITS, number> = {
    ...XLSX_LIMITS,
  };
  get bytesLeft(): number {
    return this.left.bytes;
  }
  take(what: keyof typeof XLSX_LIMITS, amount: number): void {
    if (amount > this.left[what]) throw new XlsxReadError("XLSX_TOO_LARGE");
    this.left[what] -= amount;
  }
}

export class XlsxReadError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "XlsxReadError";
  }
}

/** The entries of a ZIP file, from its central directory; each is unpacked when it is asked for. */
function readZip(buffer: Buffer, budget: Budget): Map<string, () => Buffer> {
  const entries = new Map<string, () => Buffer>();
  // end of central directory: search back over a possible comment
  let end = -1;
  for (
    let i = buffer.length - 22;
    i >= Math.max(0, buffer.length - 65_557);
    i--
  )
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new XlsxReadError("XLSX_NOT_A_ZIP");
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50)
      throw new XlsxReadError("XLSX_ZIP_DIRECTORY_INVALID");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50)
      throw new XlsxReadError("XLSX_ZIP_ENTRY_INVALID");
    const dataStart =
      localOffset +
      30 +
      buffer.readUInt16LE(localOffset + 26) +
      buffer.readUInt16LE(localOffset + 28);
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method !== 0 && method !== 8)
      throw new XlsxReadError("XLSX_ZIP_METHOD_UNSUPPORTED");
    entries.set(name.replace(/^\//, ""), () => {
      const bytes = method === 0 ? data : inflate(data, budget.bytesLeft);
      budget.take("bytes", bytes.length);
      return bytes;
    });
  }
  return entries;
}

/** Unpacks at most `limit` bytes: the size the file states is not trusted. */
function inflate(data: Buffer, limit: number): Buffer {
  try {
    return inflateRawSync(data, { maxOutputLength: Math.max(1, limit) });
  } catch (error) {
    throw new XlsxReadError(
      (error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE"
        ? "XLSX_TOO_LARGE"
        : "XLSX_ZIP_ENTRY_INVALID",
    );
  }
}

interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  text: string;
}

function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon < 0 ? name : name.slice(colon + 1);
}

function parseXml(xml: string, budget: Budget): XmlElement {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new XlsxReadError("XLSX_XML_INVALID");
  const root: XmlElement = { name: "", attributes: {}, children: [], text: "" };
  const stack: XmlElement[] = [root];
  const parser = new SaxesParser({ xmlns: false });
  parser.on("opentag", (tag) => {
    // the first of the stack is the root of our own
    if (stack.length > XLSX_MAX_DEPTH)
      throw new XlsxReadError("XLSX_TOO_LARGE");
    budget.take("elements", 1 + Object.keys(tag.attributes).length);
    const element: XmlElement = {
      name: localName(tag.name),
      attributes: Object.fromEntries(
        Object.entries(tag.attributes as Record<string, string>).map(
          ([key, value]) => [key, value],
        ),
      ),
      children: [],
      text: "",
    };
    stack.at(-1)!.children.push(element);
    stack.push(element);
  });
  parser.on("text", (text) => {
    stack.at(-1)!.text += text;
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  try {
    parser.write(xml.replace(/^﻿/, "")).close();
  } catch (error) {
    if (error instanceof XlsxReadError) throw error;
    throw new XlsxReadError("XLSX_XML_INVALID");
  }
  const document = root.children[0];
  if (!document) throw new XlsxReadError("XLSX_XML_INVALID");
  return document;
}

function descendants(element: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  for (const child of element.children) {
    if (child.name === name) out.push(child);
    out.push(...descendants(child, name));
  }
  return out;
}

function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/.exec(reference)?.[0] ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

function attributeByLocalName(
  element: XmlElement,
  name: string,
): string | undefined {
  for (const [key, value] of Object.entries(element.attributes))
    if (localName(key) === name) return value;
  return undefined;
}

function cellValue(cell: XmlElement, shared: readonly string[]): CellValue {
  const type = cell.attributes.t ?? "n";
  const value = cell.children.find((child) => child.name === "v")?.text;
  if (type === "inlineStr")
    return descendants(cell, "t")
      .map((t) => t.text)
      .join("");
  if (value === undefined) return null;
  if (type === "s") return shared[Number(value)] ?? null;
  if (type === "str" || type === "d") return value;
  if (type === "b") return value === "1";
  if (value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : value;
}

/** Every sheet of the workbook, in workbook order, as rows of cell values. */
export function readXlsxSheets(buffer: Buffer): Map<string, SheetRows> {
  const budget = new Budget();
  const entries = readZip(buffer, budget);
  const part = (name: string) => {
    const bytes = entries.get(name)?.();
    if (!bytes) throw new XlsxReadError("XLSX_PART_MISSING");
    return parseXml(bytes.toString("utf8"), budget);
  };
  const shared = entries.has("xl/sharedStrings.xml")
    ? descendants(part("xl/sharedStrings.xml"), "si").map((si) =>
        descendants(si, "t")
          .map((t) => t.text)
          .join(""),
      )
    : [];
  const targets = new Map(
    descendants(part("xl/_rels/workbook.xml.rels"), "Relationship").map(
      (relationship) => [
        relationship.attributes.Id ?? "",
        relationship.attributes.Target ?? "",
      ],
    ),
  );
  const sheets = new Map<string, SheetRows>();
  for (const sheet of descendants(part("xl/workbook.xml"), "sheet")) {
    const target = targets.get(attributeByLocalName(sheet, "id") ?? "");
    if (!target) throw new XlsxReadError("XLSX_SHEET_TARGET_MISSING");
    const path = target.replace(/^\//, "");
    const worksheet = part(path.startsWith("xl/") ? path : `xl/${path}`);
    const rows: SheetRows = [];
    for (const row of descendants(worksheet, "row")) {
      const values: CellValue[] = [];
      let next = 0;
      for (const cell of row.children.filter((child) => child.name === "c")) {
        const index = cell.attributes.r ? columnIndex(cell.attributes.r) : next;
        if (index >= XLSX_MAX_COLUMNS)
          throw new XlsxReadError("XLSX_TOO_LARGE");
        budget.take("cells", Math.max(1, index + 1 - values.length));
        while (values.length < index) values.push(null);
        const value = cellValue(cell, shared);
        if (typeof value === "string") budget.take("text", value.length);
        values[index] = value;
        next = index + 1;
      }
      // rows keep their sheet position: an empty row stays an empty row
      const number = Number(row.attributes.r ?? rows.length + 1);
      budget.take("cells", Math.max(1, (number || 1) - rows.length));
      while (rows.length < number - 1) rows.push([]);
      rows.push(values);
    }
    sheets.set(sheet.attributes.name ?? "", rows);
  }
  return sheets;
}

/** An Excel serial date (1900 system) as a UTC instant, to the second. */
export function excelSerialDate(serial: number): Date {
  return new Date(Math.round((serial - 25_569) * 86_400) * 1000);
}
