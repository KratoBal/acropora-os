import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  classifySuggestion,
  groupCopies,
  isReceiptName,
  numberKey,
  readingOf,
  receiptOwners,
  type ClassifiableDocument,
} from "./suggestion-classify.js";

/*
  A KÉPEN (Balázs, 2026-12-02 09:38 UTC, a Javasolt számlák lap) ÁLLÓ SOROK: a fájlnevek, a feladók és a tárgyak mind valódiak, az olvasott adatok
  azok, amiket a lap „Olvasott adatok” oszlopa mutat. MI PIROSÍT: egy rendelés-visszaigazolás, díjbekérő, jogi tájékoztató vagy olvashatatlan fájl a listán;
  egy VALÓDI számla (Aquarioom, Kia Charge, Google Cloud) a kupacban; egy nyugta a saját számlája mellett külön sorként.
*/
const doc = (
  fileName: string,
  subject: string | null,
  reading: Record<string, unknown> | null,
  kind: string | null = "INVOICE",
  sender: string | null = "billing@vendor.example",
): ClassifiableDocument => ({
  fileName,
  subject,
  sender,
  kind,
  textReading: reading,
});

describe("classifySuggestion: the rows of Balázs's screenshot", () => {
  it("an order confirmation, with a number and an amount, is not an invoice", () => {
    const result = classifySuggestion(
      doc("ORDERCONFIRMATION_000138544.pdf", "Your De Jong Marinelife order", {
        invoiceNumber: "000138544",
        supplierName: "De Jong Marinelife",
        gross: "341.73",
        currency: "EUR",
      }),
    );
    assert.deepEqual(result, {
      kind: "NOT_INVOICE",
      reason: "ORDER_CONFIRMATION",
    });
  });

  it("a proforma (díjbekérő) in the subject or the stored kind is not an invoice", () => {
    assert.deepEqual(
      classifySuggestion(
        doc("054517_2026-11-16.pdf", "!UNAS - Díjbekérő", {
          invoiceNumber: "DN-1936369",
          supplierName: "UNAS Online Kft.",
          gross: "38087",
          currency: "HUF",
        }),
      ),
      { kind: "NOT_INVOICE", reason: "PROFORMA" },
    );
    assert.deepEqual(
      classifySuggestion(
        doc("doc1.pdf", null, { invoiceNumber: "X-1", gross: "1" }, "PROFORMA"),
      ),
      { kind: "NOT_INVOICE", reason: "PROFORMA" },
    );
  });

  it("the legal notice and the terms are not invoices", () => {
    assert.deepEqual(
      classifySuggestion(
        doc(
          "az-on-jogszabalyi-szavatossagi-jogai.pdf",
          "Irodatechnikai Webáruház",
          null,
        ),
      ),
      { kind: "NOT_INVOICE", reason: "LEGAL" },
    );
    assert.deepEqual(
      classifySuggestion(
        doc("ASZF_2026.pdf", null, { invoiceNumber: "1", gross: "1" }),
      ),
      { kind: "NOT_INVOICE", reason: "LEGAL" },
    );
  });

  it("a forwarded PDF the reader got nothing from is unreadable", () => {
    assert.deepEqual(
      classifySuggestion(
        doc(
          "AF_Speciális világítástechnikai eszközök.pdf",
          "Fwd: A Fővárosi Állat- és Növénykert",
          null,
        ),
      ),
      { kind: "NOT_INVOICE", reason: "UNREADABLE" },
    );
    // a number with no amount and no sender at all (no mail address) is not a readable invoice either
    assert.deepEqual(
      classifySuggestion(
        doc("x.pdf", null, { invoiceNumber: "123" }, "INVOICE", null),
      ),
      { kind: "NOT_INVOICE", reason: "UNREADABLE" },
    );
    // but a PDF with a number forwarded from our own domain stays on the list (acrobot 64562: sent in as an invoice on purpose)
    assert.deepEqual(
      classifySuggestion(
        doc(
          "648306.pdf",
          "szamlak",
          { invoiceNumber: "648306" },
          "INVOICE",
          "info@acropora.hu",
        ),
      ),
      { kind: "INVOICE" },
    );
    // forwarded without a number it goes to the pile
    assert.deepEqual(
      classifySuggestion(
        doc(
          "AF_Speciális.pdf",
          "Fwd: pályázat",
          null,
          "INVOICE",
          "balazs@acropora.hu",
        ),
      ),
      { kind: "NOT_INVOICE", reason: "UNREADABLE" },
    );
    // an amount without a number is not either (the five of the live 130)
    assert.deepEqual(
      classifySuggestion(doc("y.pdf", null, { gross: "100", currency: "EUR" })),
      { kind: "NOT_INVOICE", reason: "UNREADABLE" },
    );
  });

  it("the real invoices stay: a number with an amount, or with a supplier", () => {
    assert.deepEqual(
      classifySuggestion(
        doc("Facture FA00009368.pdf", "Invoice N°FA00009368", {
          invoiceNumber: "FA00009368",
          gross: "1010.96",
          currency: "EUR",
        }),
      ),
      { kind: "INVOICE" },
    );
    assert.deepEqual(
      classifySuggestion(
        doc(
          "INV_KHU00016606.pdf",
          "Kia Charge szolgáltatás: Aktuális számlája",
          { invoiceNumber: "KHU00016606" },
          "INVOICE",
          "no-reply@kiacharge.com",
        ),
      ),
      { kind: "INVOICE" },
    );
    assert.deepEqual(
      classifySuggestion(
        doc(
          "5770057062.pdf",
          "Google Cloud",
          { invoiceNumber: "5770057062" },
          "INVOICE",
          "payments-noreply@google.com",
        ),
      ),
      { kind: "INVOICE" },
    );
  });

  it("a contract, an offer and a payment reminder are not invoices (the existing name rules)", () => {
    assert.deepEqual(
      classifySuggestion(
        doc("Árajánlat_AJ26.pdf", null, { invoiceNumber: "AJ26", gross: "10" }),
      ),
      { kind: "NOT_INVOICE", reason: "OTHER_DOCUMENT" },
    );
    assert.deepEqual(
      classifySuggestion(
        doc("Zahlungserinnerung_123.pdf", null, {
          invoiceNumber: "123",
          gross: "10",
        }),
      ),
      { kind: "NOT_INVOICE", reason: "REMINDER" },
    );
  });

  it("an offer (named or in the subject) and a booking confirmation are not invoices (the live 130: the ARKA offers, the parking booking)", () => {
    assert.deepEqual(
      classifySuggestion(
        doc(
          "Offer 90000057 - Kunden-Nr. 12409.pdf",
          "AW: Request for Quotation",
          { invoiceNumber: "90000057" },
        ),
      ),
      { kind: "NOT_INVOICE", reason: "OTHER_DOCUMENT" },
    );
    assert.deepEqual(
      classifySuggestion(
        doc("26217 Acropora.pdf", "Re: Updated offer for luminaires", {
          invoiceNumber: "26217",
          gross: "3512",
          currency: "EUR",
        }),
      ),
      { kind: "NOT_INVOICE", reason: "OTHER_DOCUMENT" },
    );
    assert.deepEqual(
      classifySuggestion(
        doc("BUD-CB-5681668.pdf", "Booking Confirmation For BUD-CB-5681668", {
          invoiceNumber: "BUD-CB-5681668",
        }),
      ),
      { kind: "NOT_INVOICE", reason: "ORDER_CONFIRMATION" },
    );
  });

  it("the content marker goes before the readability: the order mentioned first wins over an empty reading", () => {
    assert.deepEqual(
      classifySuggestion(doc("Order-Confirmation_9.pdf", null, null)),
      { kind: "NOT_INVOICE", reason: "ORDER_CONFIRMATION" },
    );
  });
});

describe("receiptOwners: the receipt goes to its invoice", () => {
  const rows = [
    {
      id: "r1",
      ...doc("Receipt-2474-4952.pdf", "Tessie elismerés", {
        invoiceNumber: "YVTHZ1CF-0015",
      }),
    },
    {
      id: "i1",
      ...doc("Invoice-YVTHZ1CF-0015.pdf", "Tessie elismerés", {
        invoiceNumber: "YVTHZ1CF-0015",
        supplierName: "Tessie",
      }),
    },
    {
      id: "r2",
      ...doc("Receipt-2639-0401.pdf", "Your receipt from Expo", {
        invoiceNumber: "08PHAH6F-0003",
        gross: "19.00",
        currency: "USD",
      }),
    },
  ];

  it("a receipt with the same number as an invoice belongs to it; one with no partner stays a row of its own", () => {
    const owners = receiptOwners(rows);
    assert.equal(owners.get("r1"), "i1");
    assert.equal(owners.has("r2"), false);
    assert.equal(owners.has("i1"), false);
  });

  it("the match ignores case and separators; a receipt whose only partner is a receipt binds nothing", () => {
    const owners = receiptOwners([
      { id: "r", ...doc("Receipt-1.pdf", null, { invoiceNumber: "abc 123" }) },
      { id: "i", ...doc("Invoice-1.pdf", null, { invoiceNumber: "ABC-123" }) },
      { id: "q", ...doc("Quittung-2.pdf", null, { invoiceNumber: "ZZ-9" }) },
      { id: "p", ...doc("Receipt-3.pdf", null, { invoiceNumber: "ZZ-9" }) },
    ]);
    assert.equal(owners.get("r"), "i");
    assert.equal(owners.has("q"), false);
    assert.equal(owners.has("p"), false);
  });
});

describe("helpers", () => {
  it("the receipt names, in several languages, and nothing else", () => {
    assert.equal(isReceiptName("Receipt-2474-4952.pdf"), true);
    assert.equal(isReceiptName("nyugta_12.pdf"), true);
    assert.equal(isReceiptName("Invoice-1.pdf"), false);
    assert.equal(isReceiptName(null), false);
  });

  it("the reading's fields: strings and numbers only, nothing from a non-object", () => {
    assert.deepEqual(
      readingOf({ invoiceNumber: " A1 ", gross: 12.5, currency: "" }),
      {
        invoiceNumber: "A1",
        supplierName: null,
        gross: "12.5",
        currency: null,
      },
    );
    assert.deepEqual(readingOf("x"), {
      invoiceNumber: null,
      supplierName: null,
      gross: null,
      currency: null,
    });
  });
});

describe("groupCopies: one invoice number, one row", () => {
  const row = (
    id: string,
    fileName: string,
    number: string,
    gross: string | null,
    receivedAt: string,
    sender = "info@modernreef.eu",
  ) => ({
    id,
    ...doc(fileName, null, { invoiceNumber: number, gross }, "INVOICE", sender),
    receivedAt: new Date(receivedAt),
  });

  it("the row with an amount, not a (1) copy, the newest, is the main one; the rest are its copies", () => {
    const groups = groupCopies([
      row("a", "invoice-MR57993.pdf", "MR57993", null, "2026-11-10T00:00:00Z"),
      row(
        "b",
        "invoice-MR57993.pdf",
        "MR57993",
        "2450.19",
        "2026-11-12T00:00:00Z",
      ),
      row(
        "c",
        "invoice-MR57993(1).pdf",
        "MR57993",
        "2450.19",
        "2026-11-14T00:00:00Z",
      ),
      row(
        "d",
        "invoice-MR57993.pdf",
        "MR57993",
        "2450.19",
        "2026-11-09T00:00:00Z",
      ),
    ]);
    assert.deepEqual([...groups.keys()], ["b"]);
    assert.deepEqual([...(groups.get("b") ?? [])].sort(), ["a", "c", "d"]);
  });

  it("the same number from two different suppliers is no copy; a receipt and a number-less row group nothing", () => {
    const groups = groupCopies([
      row("a", "inv.pdf", "1", "10", "2026-11-10T00:00:00Z", "info@a.example"),
      row("b", "inv.pdf", "1", "10", "2026-11-10T00:00:00Z", "info@b.example"),
      row(
        "c",
        "Receipt-1.pdf",
        "1",
        "10",
        "2026-11-10T00:00:00Z",
        "info@a.example",
      ),
      { id: "d", ...doc("x.pdf", null, null), receivedAt: null },
    ]);
    assert.equal(groups.size, 0);
  });

  it("the number key ignores case and separators", () => {
    assert.equal(numberKey("yvthz1cf-0015"), numberKey("YVTHZ1CF 0015"));
    assert.equal(numberKey(null), null);
    assert.equal(numberKey("--"), null);
  });
});
