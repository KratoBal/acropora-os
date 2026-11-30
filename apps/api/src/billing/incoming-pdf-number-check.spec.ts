import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PDFDocument, StandardFonts } from "pdf-lib";

import {
  checkPdfAgainstRow,
  checkPdfLinesAgainstRow,
} from "./incoming-pdf-number-check.js";

/*
  A KÉZZEL CSATOLT PDF SZÁMA A SORÉVAL (kártya c6e8632f, FCSM 224565SZC26). Kitalált számok, a hiba alakját viselik: a sor a NOVEMBERI
  számla (224565SZC26), a csatolt PDF az OKTÓBERI (203609SZC26). A szövegek VALÓDI PDF-ben állnak (pdf-lib), és a valódi szövegolvasón
  (pdf.js) mennek át, nem kézzel összerakott sorokon: egy kézzel írt sor azt méri, amit a tesztíró gondol, hogy a PDF-ből kijön.
  A betűk WinAnsi-ban vannak (á, é, ó, ü): az ő és ű nincs, ezért a címkék ezek nélkül állnak.

  MI PIROSIT: ha az októberi PDF a novemberi sorhoz egyezésként átmegy (a hiba maga); ha az egyező PDF gyanús; ha a sor száma, amely a
  PDF-ben csak HIVATKOZOTT (korábbi) számlaként áll, egyezésnek számít; ha a beszkennelt (szöveg nélküli) vagy olvashatatlan PDF hibát
  dob vagy „rossz"-nak számít (az nem állítható: csak nem ellenőrzött); ha az eltérés nem nevezi meg a PDF-ben talált számot.
*/
const ROW = "224565SZC26";
const OCT = "203609SZC26";

async function pdf(lines: string[]): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([595, 842]);
  lines.forEach((line, index) =>
    page.drawText(line, { x: 50, y: 780 - index * 22, size: 12, font }),
  );
  return document.save();
}

// a szöveg-réteg küszöbe (TEXT_LAYER_MIN_SIGNS) fölé visz: egy tipikus számla több száz jelet hordoz
const BODY = [
  "Kitalalt Szolgaltato Kft.",
  "Adoszam: 12345678-2-13",
  "Fizetesi hatarido: 2026.11.30.",
  "Fizetendo osszeg: 27 329 Ft",
  "Banki atutalas, kozlemeny: a szamla szama",
  "Koszonjuk, hogy minket valasztott.",
];

describe("a csatolt PDF száma és a sor száma, valódi PDF-en", () => {
  it("AZ ÉLŐ HIBA: az októberi PDF a novemberi sorhoz eltérés, és megnevezi az októberi számot", async () => {
    const bytes = await pdf([`Számla száma: ${OCT}`, ...BODY]);
    assert.deepEqual(await checkPdfAgainstRow(bytes, ROW), {
      kind: "mismatch",
      foundNumber: OCT,
    });
  });

  it("POZITÍV KONTROLL: a sor saját PDF-je egyezik, a korábbi számla száma mellett is", async () => {
    assert.deepEqual(
      await checkPdfAgainstRow(
        await pdf([`Számla száma: ${ROW}`, ...BODY]),
        ROW,
      ),
      { kind: "match" },
    );
    assert.deepEqual(
      await checkPdfAgainstRow(
        await pdf([
          `Számla száma: ${ROW}`,
          `Korábbi számla száma: ${OCT}`,
          ...BODY,
        ]),
        ROW,
      ),
      { kind: "match" },
    );
  });

  it("a sor száma, amely a PDF-ben csak a KORÁBBI számlaként áll, nem egyezés", async () => {
    const bytes = await pdf([
      `Számla száma: ${OCT}`,
      `Korábbi számla száma: ${ROW}`,
      ...BODY,
    ]);
    assert.deepEqual(await checkPdfAgainstRow(bytes, ROW), {
      kind: "mismatch",
      foundNumber: OCT,
    });
  });

  it("a szöveg nélküli oldal és az olvashatatlan fájl nem ellenőrzött, nem hiba és nem eltérés", async () => {
    const document = await PDFDocument.create();
    document.addPage([595, 842]);
    assert.deepEqual(await checkPdfAgainstRow(await document.save(), ROW), {
      kind: "unverified",
      reason: "NO_TEXT_LAYER",
    });
    assert.deepEqual(
      await checkPdfAgainstRow(Buffer.from("%PDF-1.4 kitalalt"), ROW),
      { kind: "unverified", reason: "UNREADABLE" },
    );
  });
});

describe("a szövegsorokra, olvasó nélkül", () => {
  it("szám nélküli szövegen nem ellenőrzött; egy túl rövid sor-szám sem ellenőrizhető", () => {
    const lines = [
      "Kitalalt Szolgaltato Kft. Adoszam 12345678-2-13 Koszonjuk a megrendelest",
      "Fizetesi hatarido 2026.11.30. Fizetendo osszeg 27 329 Ft Banki atutalas",
    ];
    assert.deepEqual(checkPdfLinesAgainstRow(lines, ROW), {
      kind: "unverified",
      reason: "NO_NUMBER",
    });
    assert.deepEqual(
      checkPdfLinesAgainstRow([`Számla száma: ${ROW}`, ...BODY], "A1"),
      {
        kind: "unverified",
        reason: "NO_NUMBER",
      },
    );
  });

  it("címke nélkül a sor száma szóköz és kis-nagybetű eltéréssel is egyezik (az összevetés tömör alakon áll)", () => {
    assert.deepEqual(
      checkPdfLinesAgainstRow(
        ["Fizetési közlemény: 224565 szc26 havi díj", ...BODY],
        "224565SZC26",
      ),
      { kind: "match" },
    );
  });

  /*
    A CÍMKÉZETT SAJÁT SZÁM DÖNT, HA VAN (barracuda #3078 review, 63768): a decemberi FCSM PDF a „Korábbi számlák" fejléc alatt kiírja a novemberi
    számot is, és a puszta jelenlét-vizsgálat ezt egyezésnek vette volna (a mai hiba tükre). MI PIROSIT: ha a sor számának jelenléte a
    szövegben felülírja a címkézett saját számot; ha a címke nélküli, jelenlét-alapú ág megszűnik (a kontroll); ha az eltérés nem a PDF
    címkézett számát nevezi meg.
  */
  it("a címkézett saját szám dönt: a Korábbi számlák táblájában álló sor-szám nem egyezés", () => {
    const december = [
      "Számla sorszáma: 248001SZC26",
      ...BODY,
      "Korábbi számlák",
      "224565SZC26 | 2026.11.30. | 27 329 Ft | Hátralék",
    ];
    assert.deepEqual(checkPdfLinesAgainstRow(december, ROW), {
      kind: "mismatch",
      foundNumber: "248001SZC26",
    });
    // a saját számára ugyanaz a PDF egyezés (a címke dönt)
    assert.deepEqual(checkPdfLinesAgainstRow(december, "248001SZC26"), {
      kind: "match",
    });
    // KONTROLL: ugyanez címke NÉLKÜL a jelenlét-alapú ágra esik, és a sor száma nem hivatkozott: egyezés
    assert.deepEqual(checkPdfLinesAgainstRow(december.slice(1), ROW), {
      kind: "match",
    });
  });
});
