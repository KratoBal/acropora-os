import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateCandidates, indexCandidateMaster } from "@acropora/jev";

import {
  AQUARIOOM_DISCOUNT_PDF_LINES,
  AQUARIOOM_DISCOUNT_PROFORMA_LINES,
  AQUARIOOM_PDF_LINES,
  AQUARIOOM_PROFORMA_LINES,
} from "../../../testing/aquarioom-invoice-pdf-lines.fixture.js";
import { DEJONG_PDF_LINES } from "../../../testing/dejong-invoice-pdf-lines.fixture.js";
import { HERTLEIN_PDF_LINES } from "../../../testing/hertlein-invoice-pdf-lines.fixture.js";
import { plausibilityWarnings } from "../supplier-invoice-import.common.js";
import { SupplierInvoiceImportError } from "../supplier-invoice-import.error.js";
import { SUPPLIER_PDF_ADAPTERS } from "../supplier-pdf-adapter.js";
import {
  aquarioomCandidateProfile,
  aquarioomPdfAdapter,
} from "./aquarioom.pdf-adapter.js";

describe("aquarioomPdfAdapter", () => {
  it("recognises only an Aquarioom document, and no other adapter takes it", () => {
    assert.equal(aquarioomPdfAdapter.matches(AQUARIOOM_PDF_LINES), true);
    assert.equal(aquarioomPdfAdapter.matches(DEJONG_PDF_LINES), false);
    assert.equal(aquarioomPdfAdapter.matches(HERTLEIN_PDF_LINES), false);
    assert.deepEqual(
      SUPPLIER_PDF_ADAPTERS.filter((a) => a.matches(AQUARIOOM_PDF_LINES)).map(
        (a) => a.key,
      ),
      ["aquarioom"],
    );
  });

  it("reads the header: number, date, total, order, and the SELLER's tax id, not ours", () => {
    const result = aquarioomPdfAdapter.parse(AQUARIOOM_PDF_LINES);
    assert.equal(result.invoiceNumber, "FA00001234");
    assert.equal(result.invoiceDate, "2026-09-30");
    assert.equal(result.currency, "EUR");
    // "Total HT Net", not the 0,00 "Grand Total" after the prepayment
    assert.equal(result.netTotal, 1170);
    assert.equal(result.orderReference, "12345");
    assert.equal(result.documentKind, "INVOICE");
    assert.deepEqual(result.supplier, {
      name: "Aquarioom",
      vatId: "FR67529301244",
      country: "FR",
    });
    assert.ok(!JSON.stringify(result.supplier).includes("HU99999999"));
  });

  it("reads each line once, with the measured hard cases", () => {
    const lines = aquarioomPdfAdapter.parse(AQUARIOOM_PDF_LINES).lines;
    assert.deepEqual(
      lines.map((line) => [
        line.supplierSku,
        line.description,
        line.quantity,
        line.unitNet,
      ]),
      [
        ["A-FBN4", '4" Nylon Filter Bag', 5, 2],
        // the code broke after its dash
        ["AA-SATO270D", "Smart ATO NANO G2", 2, 50],
        // the description broke onto the next line
        [
          "F-EDSP",
          "Flipper Edge Standard 2 in 1 Magnetic Cleaner with 2 blade Puffer Limited Edition",
          1,
          40,
        ],
        // a space groups the thousands
        ["M-RSX200", "Maxspect RSX 200W", 1, 1000],
        // the free replacement part is received goods; its two notes are not
        ["M-GP3016CE", "Maxspect Gyre 350 Cloud Edition - Motor", 1, 0],
        // the carriage from the totals, as a charge line
        [null, "Carriage", 1, 20],
      ],
    );
    assert.deepEqual(
      lines.map((line) => line.isCharge),
      [false, false, false, false, false, true],
    );
  });

  it("the lines add up to the net total, so the page shows no warning", () => {
    assert.deepEqual(
      plausibilityWarnings(aquarioomPdfAdapter.parse(AQUARIOOM_PDF_LINES)),
      [],
    );
  });

  it("without carriage, takes the FIRST Grand Total, not the 0,00 after the prepayment", () => {
    // the shape of FA00008880: no "Total HT Net" row, the total stands in the
    // VAT-exemption row, and after "Acomptes" a second "Grand Total | 0,00 €"
    const lines = AQUARIOOM_PDF_LINES.filter(
      (line) =>
        !line.startsWith("Carriage |") &&
        !line.includes("Total HT Net") &&
        line !== "Grand Total | 1 170,00 €",
    )
      .map((line) =>
        line === "VAT | 0,00 €"
          ? "VAT | 0,00 €\nVAT exemption: article 262 ter I of the French General Tax Code | Grand Total | 1 150,00 €"
          : line === "Acomptes | 1 170,00 €"
            ? "Acomptes | 1 150,00 €"
            : line,
      )
      .flatMap((line) => line.split("\n"));
    const result = aquarioomPdfAdapter.parse(lines);
    assert.equal(result.netTotal, 1150);
    assert.equal(
      result.lines.some((line) => line.description === "Carriage"),
      false,
    );
    assert.deepEqual(plausibilityWarnings(result), []);
  });

  it("refuses a proforma by default: it is not an invoice to receive", () => {
    assert.throws(
      () => aquarioomPdfAdapter.parse(AQUARIOOM_PROFORMA_LINES),
      (error: unknown) =>
        error instanceof SupplierInvoiceImportError &&
        error.code === "PROFORMA",
    );
  });

  it("reads a proforma when asked, as one, with its order number and total", () => {
    const result = aquarioomPdfAdapter.parse(AQUARIOOM_PROFORMA_LINES, {
      allowProforma: true,
    });
    assert.equal(result.documentKind, "PROFORMA");
    assert.equal(result.invoiceNumber, "CM1234");
    assert.equal(result.orderReference, "12346");
    // no carriage and no "Total HT Net": the first "Grand Total"
    assert.equal(result.netTotal, 300);
    assert.deepEqual(
      result.lines.map((line) => line.supplierSku),
      ["AS-FX104"],
    );
    assert.deepEqual(plausibilityWarnings(result), []);
  });

  it("names its sender for the mailbox watcher", () => {
    assert.deepEqual(aquarioomPdfAdapter.senders, ["contact@aquarioom.com"]);
  });
});

describe("aquarioomPdfAdapter, the layout with a discount column (from 2026-11-25)", () => {
  it("recognises it, and no other adapter takes it", () => {
    assert.deepEqual(
      SUPPLIER_PDF_ADAPTERS.filter((a) =>
        a.matches(AQUARIOOM_DISCOUNT_PDF_LINES),
      ).map((a) => a.key),
      ["aquarioom"],
    );
  });

  it("reads the discount where it stands, and a row without one as before", () => {
    const result = aquarioomPdfAdapter.parse(AQUARIOOM_DISCOUNT_PDF_LINES);
    assert.deepEqual(
      result.lines.map((line) => [
        line.supplierSku,
        line.quantity,
        line.unitNet,
        line.discountPercent,
        line.lineNet,
        line.isCharge,
      ]),
      [
        ["M-RSX200", 6, 281.46, 10, 1519.86, false],
        // the code still breaks after its dash
        ["AA-SATO270D", 2, 50, 10, 90, false],
        // an empty discount cell has no text: four numbers, no discount
        ["A-FBN4", 5, 2, null, 10, false],
        [null, 1, 21.8, null, 21.8, true],
      ],
    );
  });

  it("keeps the header: number, date, total, and the order number without its space", () => {
    const result = aquarioomPdfAdapter.parse(AQUARIOOM_DISCOUNT_PDF_LINES);
    assert.equal(result.invoiceNumber, "FA00005678");
    assert.equal(result.invoiceDate, "2026-12-10");
    assert.equal(result.netTotal, 1641.66);
    // "Order n°12347": read, and the row is not an item
    assert.equal(result.orderReference, "12347");
    assert.equal(result.documentKind, "INVOICE");
    assert.equal(
      result.lines.some((line) => line.supplierSku === "CDE"),
      false,
    );
  });

  it("the lines add up to the net total; only the per-unit rounding is flagged", () => {
    // 6 x 281,46 at 10 % is 1 519,884, the supplier rounds per unit to
    // 1 519,86: the line is taken as printed, and the person sees the cent
    assert.deepEqual(
      plausibilityWarnings(
        aquarioomPdfAdapter.parse(AQUARIOOM_DISCOUNT_PDF_LINES),
      ),
      [
        "1. sor: a mennyiség × egységár (1519.88) eltér a sor összegétől (1519.86).",
      ],
    );
  });

  it("reads the proforma, linked to the invoice by the same order number", () => {
    const proforma = aquarioomPdfAdapter.parse(
      AQUARIOOM_DISCOUNT_PROFORMA_LINES,
      { allowProforma: true },
    );
    assert.equal(proforma.documentKind, "PROFORMA");
    assert.equal(proforma.invoiceNumber, "CM5678");
    assert.equal(
      proforma.orderReference,
      aquarioomPdfAdapter.parse(AQUARIOOM_DISCOUNT_PDF_LINES).orderReference,
    );
    assert.equal(proforma.netTotal, 1619.86);
    assert.deepEqual(
      proforma.lines.map((line) => line.discountPercent),
      [10, 10, null],
    );
  });

  it("reads no discount in a table without the column", () => {
    // a seven-cell row under the old header is not a discounted item
    const lines = AQUARIOOM_PDF_LINES.map((line) =>
      line === "M-RSX200 | Maxspect RSX 200W | 1 | 1 000,00 | 1 000,00 | 0,00"
        ? "M-RSX200 | Maxspect RSX 200W | 1 | 1 000,00 | 10,00 | 900,00 | 0,00"
        : line,
    );
    assert.equal(
      aquarioomPdfAdapter
        .parse(lines)
        .lines.some((line) => line.discountPercent !== null),
      false,
    );
  });
});

describe("aquarioomCandidateProfile", () => {
  const master = indexCandidateMaster([
    { variantId: "v-stir", text: "AutoAqua Smart Stir keverő" },
    { variantId: "v-other-stir", text: "Smart Stir mágneses keverőpálca" },
    {
      variantId: "v-roller",
      text: "Tropic Creations Roller Clean 100 automata papírszűrő",
    },
  ]);

  it("takes the brand from the code prefix, not from the first word", () => {
    const result = generateCandidates(
      "Smart Stir",
      "aa-ss100",
      master,
      aquarioomCandidateProfile,
    );
    assert.equal(result.brandSource, "routing");
    assert.deepEqual(result.candidates, ["v-stir"]);
  });

  it("reads TC as Tropic Creations, the name our catalogue uses for Roller Clean", () => {
    const result = generateCandidates(
      "Roller Clean 100 Glamorca",
      "tc-rc100",
      master,
      aquarioomCandidateProfile,
    );
    assert.equal(result.fallback, false);
    assert.deepEqual(result.candidates, ["v-roller"]);
  });
});
