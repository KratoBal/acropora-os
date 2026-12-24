import assert from "node:assert/strict";
import { deflateSync, crc32 } from "node:zlib";
import { describe, it } from "node:test";

import PDFDocument from "pdfkit";

import { matchMarks, ratingOfPixels } from "./adapters/oceamo-marks.js";
import { oceamoIcpAdapter } from "./adapters/oceamo.icp-adapter.js";
import { oceamoOrganicIcpAdapter } from "./adapters/oceamo-organic.icp-adapter.js";

type Rgb = [number, number, number];
const GREEN: Rgb = [102, 169, 70];
const YELLOW: Rgb = [238, 203, 51];
const RED: Rgb = [238, 72, 51];
const BLUE: Rgb = [40, 80, 220];

/** A one-colour PNG, 8 by 8. */
function png([r, g, b]: Rgb): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(8, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const line = Buffer.from([
    0,
    ...Array.from({ length: 8 }, () => [r, g, b]).flat(),
  ]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(8).fill(line)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** SYNTHETIC: a "Rating" column with a picture beside each row, the way the report draws it; a second page without a heading. */
async function markedPdf(): Promise<Buffer> {
  const document = new PDFDocument({ size: "A4", margin: 30 });
  const chunks: Buffer[] = [];
  document.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) =>
    document.on("end", () => resolve(Buffer.concat(chunks))),
  );
  document.fontSize(8);
  const row = (name: string, y: number, colour: Rgb | null) => {
    document.text(name, 50, y, { lineBreak: false });
    if (colour)
      document.image(png(colour), 490, y - 1, { width: 10, height: 10 });
  };
  document.text("Rating", 480, 80, { lineBreak: false });
  row("Calcium", 100, GREEN);
  row("Iodine", 118, RED);
  row("Nitrate", 136, YELLOW);
  row("Sodium", 154, BLUE); // no colour of the three
  row("Zinc", 172, null); // no mark at all
  row("Silicon (RO)", 190, YELLOW);
  // a picture outside the column is not a mark (the legend's icons stand at the left)
  document.image(png(RED), 60, 230, { width: 10, height: 10 });
  row("Barium", 230, null);
  document.addPage();
  row("Tin", 100, GREEN);
  document.end();
  return done;
}

/** SYNTHETIC: organic rows, two alike names and a wrapped one. */
async function organicMarkedPdf(): Promise<Buffer> {
  const document = new PDFDocument({ size: "A4", margin: 30 });
  const chunks: Buffer[] = [];
  document.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) =>
    document.on("end", () => resolve(Buffer.concat(chunks))),
  );
  document.fontSize(8);
  const at = (x: number, y: number, text: string) =>
    document.text(text, x, y, { lineBreak: false });
  const row = (name: string, y: number, colour: Rgb) => {
    at(50, y, name);
    at(230, y, "n.n.");
    at(360, y, "n.n.");
    document.image(png(colour), 490, y - 1, { width: 10, height: 10 });
  };
  at(480, 80, "Rating");
  row("Atrazine", 100, GREEN);
  row("Atrazine - desethyl", 118, YELLOW);
  row("Dimethylsulfopropionate", 136, RED);
  at(50, 149, "(DMSP)");
  document.end();
  return done;
}

/*
  OCEAMO'S COLOUR MARKS (card d9f9761f). MI PIROSÍT: ha egy ismeretlen szín jelzést kap; ha jelzés nélküli sor a szomszédjáét kapja;
  ha a jelmagyarázat ikonja jelzésnek számít; ha az ozmózisvíz sora a tankéba kerül; ha a fejléc nélküli második oldal elvész.
*/
describe("Oceamo colour marks", () => {
  it("reads each row's mark from the pictures, and leaves the doubtful ones out", async () => {
    const marks = await oceamoIcpAdapter.readMarks!(
      new Uint8Array(await markedPdf()),
    );
    assert.deepEqual(Object.fromEntries(marks), {
      "TANK:Ca": "GREEN",
      "TANK:I": "RED",
      "TANK:NO3": "YELLOW",
      "RO_WATER:Si": "YELLOW",
      "TANK:Sn": "GREEN",
    });
  });

  it("on an organic report keys the whole name: alike names apart, a wrapped one with its second line", async () => {
    const marks = await oceamoOrganicIcpAdapter.readMarks!(
      new Uint8Array(await organicMarkedPdf()),
    );
    assert.deepEqual(Object.fromEntries(marks), {
      Atrazine: "GREEN",
      "Atrazine - desethyl": "YELLOW",
      "Dimethylsulfopropionate (DMSP)": "RED",
    });
  });

  it("takes only the three colours", () => {
    const pixels = (rgb: Rgb) =>
      new Uint8Array(Array.from({ length: 16 }, () => [...rgb, 255]).flat());
    assert.equal(ratingOfPixels(pixels(GREEN), 4, 4), "GREEN");
    assert.equal(ratingOfPixels(pixels(YELLOW), 4, 4), "YELLOW");
    assert.equal(ratingOfPixels(pixels(RED), 4, 4), "RED");
    assert.equal(ratingOfPixels(pixels(BLUE), 4, 4), null);
    assert.equal(ratingOfPixels(pixels([255, 255, 255]), 4, 4), null);
  });

  it("ties a mark to a row only when one stands at one row's height", () => {
    const rows = [
      { key: "a", y: 100 },
      { key: "b", y: 108 },
      { key: "c", y: 140 },
      { key: "d", y: 170 },
    ];
    const found = matchMarks(rows, [
      // between a and b: whose is it cannot be told
      { x: 0, y: 104, rating: "RED" },
      // two at c's height
      { x: 0, y: 140, rating: "RED" },
      { x: 0, y: 141, rating: "GREEN" },
      { x: 0, y: 170, rating: "GREEN" },
    ]);
    assert.deepEqual(Object.fromEntries(found), { d: "GREEN" });
  });
});
