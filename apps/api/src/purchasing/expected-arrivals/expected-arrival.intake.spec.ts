import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SupplierInvoiceImportResult } from "@acropora/types";

import {
  adapterSenders,
  arrivalIdentity,
  documentContent,
  invoiceFiles,
  isCiiXml,
  isPaymentReminder,
  keepsUnreadFile,
  placeDocument,
  supplierIdByTaxKey,
  type PlacedDocument,
} from "./expected-arrival.intake.js";

const result = (extra: Partial<Parameters<typeof arrivalIdentity>[0]> = {}) =>
  ({
    format: "PDF",
    supplier: { name: "AQUARIOOM", vatId: "FR 12 345678901", country: "FR" },
    invoiceNumber: "FA00009139",
    invoiceDate: "2026-09-30",
    dueDate: null,
    currency: "EUR",
    netTotal: 100,
    lines: [],
    warnings: [],
    ...extra,
  }) as SupplierInvoiceImportResult & Parameters<typeof arrivalIdentity>[0];

function doc(
  extra: Partial<PlacedDocument> & { at?: number } = {},
): PlacedDocument {
  const { at = 0, ...rest } = extra;
  return {
    sha256: "s",
    kind: "INVOICE",
    invoiceNumber: "32600434",
    content: "c",
    receivedAt: new Date(Date.UTC(2026, 5, 18, 12, at)),
    trusted: true,
    ...rest,
  };
}

// What must fail: a proforma and its invoice landing on two arrivals; a
// proforma without an order number opening one keyed by its own number (it
// is not the invoice's); the same supplier split by the VAT id's spelling; a
// reminder's re-attached invoice read as new.
describe("what an arrived document opens or joins", () => {
  it("a proforma and its invoice share the order's arrival", () => {
    const proforma = arrivalIdentity(
      result({
        documentKind: "PROFORMA",
        orderReference: "13858",
        invoiceNumber: "CM9201",
      }),
    );
    const invoice = arrivalIdentity(
      result({ documentKind: "INVOICE", orderReference: " 13858 " }),
    );
    assert.equal(proforma?.arrivalKey, "order:13858");
    assert.equal(invoice?.arrivalKey, "order:13858");
    assert.equal(proforma?.supplierKey, "FR12345678901");
    assert.equal(proforma?.invoiceNumber, null);
    assert.equal(invoice?.invoiceNumber, "FA00009139");
  });

  it("without an order number an invoice is keyed by its number, and a proforma opens nothing", () => {
    assert.equal(arrivalIdentity(result())?.arrivalKey, "invoice:FA00009139");
    assert.equal(
      arrivalIdentity(
        result({ documentKind: "PROFORMA", invoiceNumber: "CM9201" }),
      ),
      null,
    );
  });

  it("the supplier's key is the VAT id however written, or the name without one", () => {
    const spaced = arrivalIdentity(
      result({
        supplier: { name: "X", vatId: "fr-12 345678901", country: "FR" },
      }),
    );
    assert.equal(spaced?.supplierKey, "FR12345678901");
    const named = arrivalIdentity(
      result({ supplier: { name: " Aquarioom ", vatId: null, country: null } }),
    );
    assert.equal(named?.supplierKey, "aquarioom");
    assert.equal(named?.supplierName, "Aquarioom");
    assert.equal(
      arrivalIdentity(
        result({ supplier: { name: "", vatId: null, country: null } }),
      ),
      null,
    );
  });

  it("the same bytes, or the same kind, number and content, is a duplicate", () => {
    const on = [doc({ sha256: "a", invoiceNumber: "FA1", content: "c1" })];
    // the same bytes, whatever they say
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "a", kind: "PROFORMA", invoiceNumber: null }),
        on,
        true,
      ),
      { status: "DUPLICATE" },
    );
    // a reminder: new bytes, same invoice, same content
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "b", invoiceNumber: "FA1", content: "c1", at: 9 }),
        on,
        true,
      ),
      { status: "DUPLICATE" },
    );
    // the invoice after its proforma is new
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "b", invoiceNumber: "FA1" }),
        [doc({ sha256: "p", kind: "PROFORMA", invoiceNumber: null })],
        true,
      ),
      { status: "READ", supersedes: [] },
    );
    // a proforma and an invoice may carry the same number: only the same kind counts
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "b", invoiceNumber: "13858", content: "x" }),
        [doc({ sha256: "p", kind: "PROFORMA", invoiceNumber: "13858" })],
        true,
      ),
      { status: "READ", supersedes: [] },
    );
    // no number: nothing to compare by
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "b", invoiceNumber: null, content: "c1" }),
        [doc({ sha256: "c", invoiceNumber: null, content: "c1" })],
        true,
      ),
      { status: "READ", supersedes: [] },
    );
  });

  /*
    THE CORRECTED INVOICE (acrobot's decision, 2026-09-30 10:42; Marine
    Aquatics 32600434, the "UPDATED INVOICE" 15 minutes after the original,
    one more line). What must fail: the correction dropped as a duplicate (the
    rule before); the original, read AFTER its correction (the mailbox lists
    the newest mail first), replacing it; a reminder of the original after the
    correction replacing it; a booked arrival changed.
  */
  it("a later mail with the same number and other content replaces the earlier version", () => {
    const original = doc({ sha256: "o", content: "180", at: 1 });
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "u", content: "254", at: 2 }),
        [doc({ sha256: "p", kind: "PROFORMA", invoiceNumber: null }), original],
        true,
      ),
      { status: "READ", supersedes: [1] },
    );
  });

  it("the original read after its correction is the replaced one, not the replacing one", () => {
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "o", content: "180", at: 1 }),
        [doc({ sha256: "u", content: "254", at: 2 })],
        true,
      ),
      { status: "SUPERSEDED" },
    );
  });

  it("a reminder of the original after the correction is a copy of a kept version", () => {
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "o2", content: "180", at: 3 }),
        [
          doc({ sha256: "o", content: "180", at: 1 }),
          doc({ sha256: "u", content: "254", at: 2 }),
        ],
        true,
      ),
      { status: "DUPLICATE" },
    );
  });

  it("on a booked arrival a different version replaces nothing; a copy of it is a copy", () => {
    const booked = [doc({ sha256: "o", content: "180", at: 1 })];
    assert.deepEqual(
      placeDocument(doc({ sha256: "u", content: "254", at: 2 }), booked, false),
      { status: "LATE_CORRECTION" },
    );
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "u2", content: "254", at: 3 }),
        [...booked, doc({ sha256: "u", content: "254", at: 2 })],
        false,
      ),
      { status: "DUPLICATE" },
    );
    // anything else on a booked arrival stays a duplicate, as before
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "x", invoiceNumber: "OTHER", content: "9", at: 4 }),
        booked,
        false,
      ),
      { status: "DUPLICATE" },
    );
  });

  /*
    THE SENDER NOBODY VOUCHES FOR (acrobot, 2027-01-01). What must fail: such a mail replacing what is there, by the same number
    or by another one (the editor opens with the newest invoice); its first document on an order not read at all; its later
    version outranking a vouched one.
  */
  it("a document from an unvouched sender opens, but waits beside one of its kind that is there", () => {
    const unvouched = doc({
      sha256: "u",
      content: "254",
      at: 2,
      trusted: false,
    });
    const original = doc({ sha256: "o", content: "180", at: 1 });
    const waits = { status: "SENDER_NOT_VERIFIED" };
    assert.deepEqual(placeDocument(unvouched, [], true), {
      status: "READ",
      supersedes: [],
    });
    // the proforma is another kind: the invoice comes beside it
    assert.deepEqual(
      placeDocument(
        unvouched,
        [doc({ sha256: "p", kind: "PROFORMA", invoiceNumber: null })],
        true,
      ),
      { status: "READ", supersedes: [] },
    );
    assert.deepEqual(placeDocument(unvouched, [original], true), waits);
    assert.deepEqual(
      placeDocument({ ...unvouched, invoiceNumber: "OTHER" }, [original], true),
      waits,
    );
    // the same content is a copy, whoever sent it
    assert.deepEqual(
      placeDocument({ ...unvouched, content: "180" }, [original], true),
      { status: "DUPLICATE" },
    );
  });

  it("a vouched document replaces an unvouched one, though that came later", () => {
    assert.deepEqual(
      placeDocument(
        doc({ sha256: "o", content: "180", at: 1 }),
        [doc({ sha256: "u", content: "254", at: 2, trusted: false })],
        true,
      ),
      { status: "READ", supersedes: [0] },
    );
  });

  it("a vouched copy takes the place of an unvouched one, and only then", () => {
    const unvouched = doc({ sha256: "u", at: 1, trusted: false });
    const vouched = doc({ sha256: "o", at: 2 });
    const takesOver = { status: "READ", supersedes: [0] };
    // the same invoice from two senders, the same file, and the same file whose number was not read
    assert.deepEqual(placeDocument(vouched, [unvouched], true), takesOver);
    assert.deepEqual(
      placeDocument({ ...vouched, sha256: "u" }, [unvouched], true),
      takesOver,
    );
    assert.deepEqual(
      placeDocument(
        { ...vouched, sha256: "u", invoiceNumber: null },
        [{ ...unvouched, invoiceNumber: null }],
        true,
      ),
      takesOver,
    );
    const copy = { status: "DUPLICATE" };
    // another unvouched copy, a second vouched one, and a booked arrival
    assert.deepEqual(
      placeDocument({ ...vouched, trusted: false }, [unvouched], true),
      copy,
    );
    assert.deepEqual(
      placeDocument(vouched, [unvouched, doc({ sha256: "k" })], true),
      copy,
    );
    assert.deepEqual(placeDocument(vouched, [unvouched], false), copy);
  });

  it("the original sent again does not replace its correction", () => {
    const original = doc({ sha256: "u", at: 2, trusted: false });
    const again = doc({ sha256: "o", at: 4 });
    const version = (at: number, trusted = true) =>
      doc({ sha256: "k", content: "254", at, trusted });
    assert.deepEqual(placeDocument(again, [original, version(3)], true), {
      status: "DUPLICATE",
    });
    // an older version is no correction of it, and an unvouched one does not count
    for (const other of [version(1), version(3, false)])
      assert.deepEqual(placeDocument(again, [original, other], true), {
        status: "READ",
        supersedes: [0, 1],
      });
    // nor does another invoice's
    assert.deepEqual(
      placeDocument(
        again,
        [original, { ...version(3), invoiceNumber: "OTHER" }],
        true,
      ),
      { status: "READ", supersedes: [0] },
    );
  });

  it("the content is what the invoice says, not the file: a reading with one more line differs", () => {
    const base = result({
      lines: [
        {
          lineNumber: 1,
          supplierSku: "BLUELIFE-225",
          ean: null,
          description: "Flatworm RX (30ml)",
          quantity: 3,
          unit: "db",
          unitNet: 20.9,
          discountPercent: null,
          lineNet: 62.7,
          isCharge: false,
        },
      ],
    });
    assert.equal(
      documentContent(base),
      documentContent({ ...base, warnings: ["más figyelmeztetés"] }),
    );
    assert.notEqual(
      documentContent(base),
      documentContent({
        ...base,
        // the header alone would not tell them apart: the lines must
        lines: [
          ...base.lines,
          { ...base.lines[0]!, lineNumber: 2, supplierSku: "MJ-L230R" },
        ],
      }),
    );
    assert.equal(documentContent(null), "");
  });

  it("reads the adapters' senders, and none from an adapter that names none", () => {
    assert.deepEqual(
      adapterSenders([{ senders: ["contact@aquarioom.com"] }, {}]),
      ["contact@aquarioom.com"],
    );
  });
});

// THE SUPPLIER BY TAX KEY (the intake, and the detail for a supplier recorded
// after the arrival). What must fail: a foreign VAT id missed by its spelling;
// a Hungarian supplier missed because only the EU form was compared; a guess
// between two suppliers with the same key.
describe("the supplier a document's tax id names", () => {
  const suppliers = [
    { id: "aquarioom", taxNumber: "FR67529301244" },
    { id: "hanna", taxNumber: "14116380-2-06" },
    { id: "no-tax", taxNumber: null },
  ];

  it("finds a foreign supplier however the VAT id is written", () => {
    assert.equal(supplierIdByTaxKey("FR 67 529301244", suppliers), "aquarioom");
    assert.equal(supplierIdByTaxKey("fr67529301244", suppliers), "aquarioom");
  });

  it("finds a Hungarian supplier from its EU or domestic form", () => {
    assert.equal(supplierIdByTaxKey("HU14116380", suppliers), "hanna");
    assert.equal(supplierIdByTaxKey("14116380-1-41", suppliers), "hanna");
  });

  it("no supplier with the key, no tax id, or two suppliers: null", () => {
    assert.equal(supplierIdByTaxKey("DE342032439", suppliers), null);
    assert.equal(supplierIdByTaxKey(null, suppliers), null);
    assert.equal(
      supplierIdByTaxKey("FR67529301244", [
        ...suppliers,
        { id: "aquarioom-2", taxNumber: "FR 67529301244" },
      ]),
      null,
    );
  });
});

/*
  XML VAGY PDF (acrobot dontese, 2026-09-30): ha egy levelben a szamla CII
  e-szamla XML-kent is ott van, az nyer, es a PDF nem olvasodik (kulonben egy
  szamlabol ket dokumentum lenne). Egy MAS XML (szallitolevel, katalogus) nem
  szorithatja ki a PDF-et.
  MI PIROSIT: ha a PDF is visszajon az XML mellett; ha egy nem-CII XML nyer; ha
  XML nelkul a PDF elveszik.
*/
describe("invoiceFiles", () => {
  const file = (fileName: string, content: string) => ({
    fileName,
    buffer: Buffer.from(content),
  });
  const cii = file(
    "X-Rechnung RE66912.xml",
    '<?xml version="1.0"?>\n<rsm:CrossIndustryInvoice xmlns:rsm="urn:x"></rsm:CrossIndustryInvoice>',
  );
  const pdfs = [
    file("Invoice RE66912.pdf", "%PDF-1.4"),
    file("Invoice RE66912(1).pdf", "%PDF-1.4"),
  ];

  it("the CII XML wins, and the PDFs are not read", () => {
    const chosen = invoiceFiles({ pdfs, xmls: [cii] });
    assert.equal(chosen.source, "XML");
    assert.deepEqual(
      chosen.files.map((f) => f.fileName),
      ["X-Rechnung RE66912.xml"],
    );
  });

  it("another XML does not push the PDF out", () => {
    const other = file(
      "Lieferschein.xml",
      "<Lieferschein><Nr>1</Nr></Lieferschein>",
    );
    const chosen = invoiceFiles({ pdfs, xmls: [other] });
    assert.equal(chosen.source, "PDF");
    assert.equal(chosen.files.length, 2);
  });

  it("without an XML, the PDFs as before", () => {
    assert.deepEqual(invoiceFiles({ pdfs, xmls: [] }).files, pdfs);
  });

  it("recognises the CII root with or without a namespace prefix", () => {
    assert.equal(isCiiXml(Buffer.from("<CrossIndustryInvoice>")), true);
    assert.equal(isCiiXml(Buffer.from("<x:CrossIndustryInvoice a='b'>")), true);
    assert.equal(isCiiXml(Buffer.from("<Invoice xmlns='ubl'>")), false);
  });
});

describe("isPaymentReminder", () => {
  const mail = (subject: string | null, ...names: string[]) => ({
    subject,
    pdfs: names.map((fileName) => ({ fileName, buffer: Buffer.alloc(0) })),
    xmls: [],
  });

  // every shape below is taken from the info@ mailbox (2026-09-30, 1 750
  // mails of 25 senders): 66 marked, all reminders; none of the invoice
  // mails of De Jong, Hertlein, Aquarioom, CoralSands, Marine Aquatics,
  // Hanna, Menzel or Fluidra marked
  it("knows the reminders seen, by subject or by attachment name", () => {
    for (const reminder of [
      mail(
        "Reminder for invoice 26007910 of De Jong Marinelife B.V.",
        "First reminder 11069-26007910.pdf",
        "inv26007910.pdf",
      ),
      mail(
        "Second reminder for invoice 26003393 of De Jong Marinelife B.V.",
        "Second_reminder_11069-26003393.pdf",
        "inv26003393.pdf",
      ),
      mail("Fizetési emlékeztető - Acropora Kft."),
      // the attachment alone is enough
      mail("Invoice 26007910", "First reminder 11069-26007910.pdf"),
    ])
      assert.equal(isPaymentReminder(reminder), true, reminder.subject!);
  });

  it("knows the other languages' words, with or without accents", () => {
    for (const subject of [
      "Zahlungserinnerung Rechnung 4711",
      "1. Mahnung",
      "Betalingsherinnering factuur 123",
      "Aanmaning",
      "Relance facture 88",
      "Rappel de paiement",
      "Invoice 12 is overdue",
      "Fizetési felszólítás",
      "Fizetesi felszolitas",
    ])
      assert.equal(isPaymentReminder(mail(subject)), true, subject);
  });

  it("does not mark the invoice mails", () => {
    for (const invoice of [
      mail("Invoice number 26007910", "inv26007910.pdf"),
      mail("RE: Invoice number 26007910 -delivery error", "inv26007910.pdf"),
      mail("Fluidra Magyarország számla értesítő", "szamla.pdf"),
      mail("Rechnung RE66912", "RE66912.pdf"),
      mail(null, "FA00009139.pdf"),
    ])
      assert.equal(isPaymentReminder(invoice), false, invoice.subject ?? "");
  });
});

// What must fail: another issuer's Exact Online invoice kept with its bytes
// (every PDF from that address no adapter knows), or a watched supplier's
// unreadable PDF dropped because the rule reached past the shared address.
describe("keepsUnreadFile", () => {
  const shared = ["no-reply@exact.com"];

  it("drops only a PDF no adapter recognises from a shared platform", () => {
    assert.equal(
      keepsUnreadFile("no-reply@exact.com", "PDF_LAYOUT_UNKNOWN", shared),
      false,
    );
    assert.equal(
      keepsUnreadFile(" No-Reply@Exact.com ", "PDF_LAYOUT_UNKNOWN", shared),
      false,
    );
  });

  it("keeps an adapter's refusal from the shared platform: the adapter knew it", () => {
    for (const code of ["CREDIT_NOTE", "PROFORMA", "FILE_UNSUPPORTED"])
      assert.equal(keepsUnreadFile("no-reply@exact.com", code, shared), true);
  });

  it("keeps an unrecognised PDF from any other sender, as before", () => {
    for (const sender of [
      "info@dejongmarinelife.nl",
      "contact@aquarioom.com",
      null,
    ])
      assert.equal(
        keepsUnreadFile(sender, "PDF_LAYOUT_UNKNOWN", shared),
        true,
        String(sender),
      );
  });
});
