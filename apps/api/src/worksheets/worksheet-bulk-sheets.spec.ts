import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PDFDocument } from "pdf-lib";
import PizZip from "pizzip";

import {
  mergeSheets,
  pickIssuedSheet,
  uniqueFileNames,
  zipSheets,
} from "./worksheet-bulk-sheets.js";

/**
 * A KIJELÖLT LAPOK PDF-JEI EGYBEN (kártya a785e580). MI PIROSÍT: ha az aláírt példány helyett a generált
 * kerülne a csomagba, vagy az archív (régi elrendezésű, `OTHER`) példány; ha egy újranyitott lapnál egy KORÁBBI
 * verzió lapja menne ki a mostani helyett (c410bac8, barracuda 63788), vagy a nyitott mostani verzió helyett a
 * régi aláírt; ha két azonos nevű PDF felülírná egymást a zipben; ha az összefűzött PDF oldalszáma nem a lapok
 * oldalszámainak összege, vagy a sorrend elcsúszna.
 */
const V1 = "version-1";
const V2 = "version-2";

describe("pickIssuedSheet", () => {
  it("az aláírt példány előbb áll, mint ugyanazon verzió lezáráskori lapja", () => {
    const picked = pickIssuedSheet(
      [
        { id: "g", type: "GENERATED_SHEET", worksheetVersionId: V1 },
        { id: "s", type: "SIGNED_SHEET", worksheetVersionId: V1 },
      ],
      V1,
    );
    assert.equal(picked?.id, "s");
  });

  it("újranyitott és újra lezárt lapnál a mostani verzió lezáráskori lapja, nem a régi aláírt", () => {
    const picked = pickIssuedSheet(
      [
        { id: "g1", type: "GENERATED_SHEET", worksheetVersionId: V1 },
        { id: "s1", type: "SIGNED_SHEET", worksheetVersionId: V1 },
        { id: "g2", type: "GENERATED_SHEET", worksheetVersionId: V2 },
      ],
      V2,
    );
    assert.equal(picked?.id, "g2");
  });

  it("újra aláírt lapnál a mostani verzió aláírt példánya", () => {
    const picked = pickIssuedSheet(
      [
        { id: "s1", type: "SIGNED_SHEET", worksheetVersionId: V1 },
        { id: "g2", type: "GENERATED_SHEET", worksheetVersionId: V2 },
        { id: "s2", type: "SIGNED_SHEET", worksheetVersionId: V2 },
      ],
      V2,
    );
    assert.equal(picked?.id, "s2");
  });

  it("újranyitott, még nyitott lapnál nincs kiadott PDF (a régi aláírt sem)", () => {
    assert.equal(
      pickIssuedSheet(
        [
          { id: "g1", type: "GENERATED_SHEET", worksheetVersionId: V1 },
          { id: "s1", type: "SIGNED_SHEET", worksheetVersionId: V1 },
        ],
        V2,
      ),
      null,
    );
  });

  it("az archív és a feltöltött fájl (OTHER, PHOTO) nem kiadott PDF", () => {
    assert.equal(
      pickIssuedSheet(
        [
          { id: "a", type: "OTHER", worksheetVersionId: null },
          { id: "p", type: "PHOTO", worksheetVersionId: null },
        ],
        V1,
      ),
      null,
    );
    assert.equal(pickIssuedSheet([], V1), null);
  });
});

describe("uniqueFileNames", () => {
  it("az ütköző név (kis- és nagybetűtől függetlenül) sorszámot kap a kiterjesztés előtt", () => {
    assert.deepEqual(uniqueFileNames(["a.pdf", "A.PDF", "b.pdf", "a.pdf"]), [
      "a.pdf",
      "A (2).PDF",
      "b.pdf",
      "a (3).pdf",
    ]);
  });
});

async function pdfWithPages(count: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < count; i++) doc.addPage([200 + i, 300]);
  return doc.save();
}

describe("zipSheets", () => {
  it("minden lap külön fájl, az azonos nevűek nem írják felül egymást", async () => {
    const bytes = await pdfWithPages(1);
    const zip = new PizZip(
      zipSheets([
        { fileName: "ML-1.pdf", bytes },
        { fileName: "ML-1.pdf", bytes },
      ]),
    );
    assert.deepEqual(Object.keys(zip.files).sort(), [
      "ML-1 (2).pdf",
      "ML-1.pdf",
    ]);
    assert.equal(zip.file("ML-1.pdf")!.asUint8Array().length, bytes.length);
  });
});

describe("mergeSheets", () => {
  it("az oldalak összege és a sorrend: az első lap oldalai, aztán a másodiké", async () => {
    const merged = await PDFDocument.load(
      await mergeSheets([
        { bytes: await pdfWithPages(2) },
        { bytes: await pdfWithPages(1) },
      ]),
    );
    assert.equal(merged.getPageCount(), 3);
    // az oldalméretből látszik a forrás: az első lap 200 és 201 széles oldala, utána a második 200 széles
    assert.deepEqual(
      merged.getPages().map((page) => page.getWidth()),
      [200, 201, 200],
    );
  });
});
