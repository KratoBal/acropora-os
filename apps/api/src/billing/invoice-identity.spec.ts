import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readInvoiceText } from "../missing-invoices/collection/invoice-text.js";
import { invoiceIdentityKey } from "./invoice-identity.js";

// Balázs, 2026-11-18: two OpenAI invoices (20D3D94E-0001, -0002) uploaded to two transactions were called duplicates because the
// upload's reader gave both the bare prefix as the number. The identity is the number plus the supplier, so the two must differ
// from the READING on, not only in the key function.
describe("the identity of two invoices of one Stripe customer", () => {
  const reading = (serial: string, fileName: string) =>
    readInvoiceText(
      [
        "OpenAI, LLC | @openai | Bill to | Ship to",
        `Invoice number | 20D3D94E | \u0000 | ${serial}`,
      ],
      { fileName },
    ).invoiceNumber!;

  it("differs between -0001 and -0002 and is stable for the same invoice", () => {
    const first = invoiceIdentityKey(
      reading("0001", "Invoice-20D3D94E-0001.pdf"),
      null,
      "OpenAI, LLC",
    );
    const second = invoiceIdentityKey(
      reading("0002", "Invoice-20D3D94E-0002.pdf"),
      null,
      "OpenAI, LLC",
    );
    // the name part is blind to punctuation since task os-bejovo-szallitonev-kulcs ("OpenAI, LLC" -> "openai llc")
    assert.equal(first, "20d3d94e-0001|openai llc");
    assert.notEqual(first, second);
    assert.equal(
      invoiceIdentityKey(reading("0001", "Invoice.pdf"), null, "OpenAI, LLC"),
      first,
      "the same invoice uploaded under another file name keeps its identity",
    );
  });
});

// task os-bejovo-szallitonev-kulcs: the identity the missing-invoices store merges documents by must agree with the incoming key, or the two
// layers call one invoice two again. WHAT TURNS THIS RED: the name's punctuation, case or spacing changes the identity; a tax base stops winning.
describe("the identity by supplier name, when there is no tax number", () => {
  it("is blind to punctuation, case and spacing, not to words; a tax base still wins over the name", () => {
    assert.equal(
      invoiceIdentityKey("GQKL3PZT-0002", null, "Figma, Inc."),
      invoiceIdentityKey("GQKL3PZT-0002", null, "Figma Inc."),
    );
    assert.equal(
      invoiceIdentityKey("GQKL3PZT-0002", null, " FIGMA   inc. "),
      "gqkl3pzt-0002|figma inc",
    );
    assert.notEqual(
      invoiceIdentityKey("GQKL3PZT-0002", null, "Figma Inc."),
      invoiceIdentityKey("GQKL3PZT-0002", null, "Figma Labs Inc."),
    );
    assert.equal(
      invoiceIdentityKey("A-1", "12345678-2-41", "Bármi, Kft."),
      invoiceIdentityKey("A-1", "12345678-1-42", "Más Név Zrt."),
    );
  });
});
