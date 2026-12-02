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

  it("the terms and conditions file in every spelling is legal, also with the underscores of a file name (live 2026-12-02: Terms__conditions.pdf)", () => {
    for (const fileName of [
      "Terms__conditions.pdf",
      "Terms_and_Conditions.pdf",
      "terms-&-conditions.pdf",
      "Terms of Service.pdf",
    ])
      assert.deepEqual(
        classifySuggestion(
          doc(fileName, "Your order 13280 has been dispatched", null),
        ),
        { kind: "NOT_INVOICE", reason: "LEGAL" },
        fileName,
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

  it("a PDF forwarded from our own domain stays on the list when its subject or file name says invoice, also without a number (acrobot 64670, the live four)", () => {
    const own = (fileName: string, subject: string | null, sender: string) =>
      classifySuggestion(doc(fileName, subject, null, "INVOICE", sender));
    assert.deepEqual(
      own(
        "72-251008- Acropora Scan_0001.pdf",
        "Aquadecor számlák",
        "balazs@acropora.hu",
      ),
      { kind: "INVOICE" },
    );
    assert.deepEqual(
      own(
        "Acropora faktura za usluge 29.04.2026 .pdf",
        "Aquadecor számlák",
        "balazs@acropora.hu",
      ),
      { kind: "INVOICE" },
    );
    assert.deepEqual(
      own("AR 8277 Kratochwill.pdf", "szamlak", "info@acropora.hu"),
      {
        kind: "INVOICE",
      },
    );
    assert.deepEqual(
      own("HUAAB.PDF", "Re: Hiányzó számlák", "Luca <luca@acropora.hu>"),
      {
        kind: "INVOICE",
      },
    );
    // the word in the file name alone is enough, and so are the other spellings
    assert.deepEqual(own("Rechnung_2026.pdf", null, "info@acropora.hu"), {
      kind: "INVOICE",
    });
    assert.deepEqual(own("scan.pdf", "Fwd: invoice", "info@acropora.hu"), {
      kind: "INVOICE",
    });
    // the narrowing is exactly that: the other own-domain forwards (no invoice word) and every outside sender stay in the pile
    for (const [fileName, subject, sender] of [
      [
        "AF_Speciális világítástechnikai eszközök.pdf",
        "Fwd: A Fővárosi Állat- és Növénykert",
        "balazs@acropora.hu",
      ],
      [
        "5_ACROPORA_megrendelő_2026.06.30.pdf",
        "Acropora megrendelő",
        "luca@acropora.hu",
      ],
      ["egyenleg_2026.pdf", "Egyenlegközlő", "kozkep@gmail.com"],
      ["scan.pdf", "számlák", "valaki@masik-ceg.example"],
      ["scan.pdf", "számlázás", "info@acropora.hu"],
    ] as const) {
      assert.deepEqual(own(fileName, subject, sender), {
        kind: "NOT_INVOICE",
        reason: "UNREADABLE",
      });
    }
    // the bank-guarantee form still goes to the pile, since t-20261202-javasolt-67-atnezes with its own reason
    assert.deepEqual(
      own(
        "MKV_kolcsonkerelmi_Ovadekot.pdf",
        "Fwd: Bankgarancia igénylése",
        "info@acropora.hu",
      ),
      { kind: "NOT_INVOICE", reason: "NOTICE" },
    );
    // an own-domain forward whose name says order confirmation or proforma is still not an invoice: the content marker goes first
    assert.deepEqual(
      own("proforma-invoice-5431.pdf", "számlák", "info@acropora.hu"),
      {
        kind: "NOT_INVOICE",
        reason: "PROFORMA",
      },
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

/*
  A TESZT SZERVER TERÍTETT LEVELE (t-20261202-teritett-teszt-level, acrobot 64767, 64775): a két élő sor tárgya és feladója valódi. MI
  PIROSÍT: ha a TESZT-számla (számmal, összeggel is) a listán marad; ha egy tárgy közepén álló „[eredeti:” is kupacba visz egy valódi számlát.
*/
describe("classifySuggestion: the test server's redirected mail", () => {
  it("the two live rows go to the pile, also with a number and an amount", () => {
    for (const [file, subject] of [
      [
        "TESZT-2026-1D83C4D9.pdf",
        "[eredeti: e2e-c-resz-utalas1@example.test] Acropora: TESZT-2026-1D83C4D9",
      ],
      [
        "TESZT-2026-4B99E68A.pdf",
        "[eredeti: e2e-c-resz-utalas2@example.test] Acropora: TESZT-2026-4B99E68A",
      ],
    ] as const)
      assert.deepEqual(
        classifySuggestion(
          doc(
            file,
            subject,
            {
              invoiceNumber: file.slice(0, -4),
              gross: "12700",
              currency: "HUF",
            },
            "INVOICE",
            "ticket@acropora.hu",
          ),
        ),
        { kind: "NOT_INVOICE", reason: "TEST_REDIRECT" },
      );
  });

  it("CONTROL: the marker counts only at the start of the subject; a real invoice is not touched", () => {
    const reading = {
      invoiceNumber: "SZ-2026-1",
      gross: "12700",
      currency: "HUF",
    };
    assert.deepEqual(
      classifySuggestion(
        doc("SZ-2026-1.pdf", "Fwd: számla [eredeti: valaki@pelda.hu]", reading),
      ),
      { kind: "INVOICE" },
    );
    assert.deepEqual(
      classifySuggestion(doc("SZ-2026-1.pdf", "Számla", reading)),
      { kind: "INVOICE" },
    );
  });
});

/*
  A NULLA ÖSSZEGŰ SZÁMLA (t-20261202-nulla-osszegu-szamla): a Google Payments ingyenes kvótájának havi számlája. MI PIROSÍT: ha a nulla
  végösszegű számla a listán marad; ha egy nem nulla, vagy egy összeg nélküli számla is kupacba megy.
*/
describe("classifySuggestion: a zero total", () => {
  const google = (gross: string | null) =>
    classifySuggestion(
      doc(
        "5770057062.pdf",
        null,
        { invoiceNumber: "5770057062", gross, currency: "USD" },
        "INVOICE",
        "payments-noreply@google.com",
      ),
    );
  it("a zero-total invoice goes to the pile with its own reason", () => {
    assert.deepEqual(google("0"), {
      kind: "NOT_INVOICE",
      reason: "ZERO_TOTAL",
    });
    assert.deepEqual(google("0.00"), {
      kind: "NOT_INVOICE",
      reason: "ZERO_TOTAL",
    });
  });
  it("CONTROL: a small non-zero amount stays; no amount is not zero", () => {
    assert.deepEqual(google("0.01"), { kind: "INVOICE" });
    assert.notDeepEqual(google(null), {
      kind: "NOT_INVOICE",
      reason: "ZERO_TOTAL",
    });
  });
});

/*
  ÉRTESÍTŐ, MUNKALAP, ŰRLAP, ÉS A TÁRGYBAN ÁLLÓ EMLÉKEZTETŐ (t-20261202-javasolt-67-atnezes; a fájlnevek, feladók és tárgyak az élő 60
  sorból). MI PIROSÍT: ha a GLS kompenzációs értesítője, az Atlas Copco PO-kérelem munkalapja, a bankgarancia-űrlap vagy a tárgyában
  „Payment Reminder” levél a listán marad; ha egy valódi, „garancia”- vagy „kompenzáció”-szavas számla a kupacba megy.
*/
describe("classifySuggestion: notices, worksheets, forms, and a reminder by its subject", () => {
  const live = (fileName: string, subject: string, sender: string) =>
    classifySuggestion(
      doc(
        fileName,
        subject,
        { invoiceNumber: "X-1", gross: "100", currency: "EUR" },
        "INVOICE",
        sender,
      ),
    );
  it("the live six notices and forms go to the pile as NOTICE", () => {
    for (const [file, subject, sender] of [
      [
        "100031291_20260827.pdf",
        "Kompenzációs értesítő",
        "dunning@gls-hungary.com",
      ],
      [
        "410310169_VR.pdf",
        "PO kérelem 410310169 munkaszám",
        "szerviz.hun@atlascopco.com",
      ],
      [
        "410310169_DMR.pdf",
        "PO kérelem 410310169 munkaszám",
        "szerviz.hun@atlascopco.com",
      ],
      [
        "MKV_Garancia_AltalanosAdatok_2024szept form.pdf",
        "Fwd: Bankgarancia igénylése",
        "info@acropora.hu",
      ],
    ] as const)
      assert.deepEqual(live(file, subject, sender), {
        kind: "NOT_INVOICE",
        reason: "NOTICE",
      });
  });
  it("a payment reminder said only by the subject is a reminder", () => {
    assert.deepEqual(
      live(
        "invoice-MR57993.pdf",
        "Payment Reminder – Order MR57993",
        "cargo@modernreef.eu",
      ),
      { kind: "NOT_INVOICE", reason: "REMINDER" },
    );
  });
  it("CONTROL: an invoice for a warranty repair or a compensation stays on the list", () => {
    assert.deepEqual(
      live(
        "Garancialis_javitas_szamla.pdf",
        "Számla",
        "szamla@szerviz.example",
      ),
      { kind: "INVOICE" },
    );
    assert.deepEqual(
      live(
        "SZ-2026-77.pdf",
        "Számla: kompenzáció a késésért",
        "billing@vendor.example",
      ),
      { kind: "INVOICE" },
    );
    assert.deepEqual(
      live(
        "Invoice-PO-7731.pdf",
        "Invoice for PO 7731",
        "billing@vendor.example",
      ),
      { kind: "INVOICE" },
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

describe("receiptOwners: only the same supplier's receipt, and a shared mail domain needs the amount (barracuda, #3133)", () => {
  it("a receipt from another sender domain than the invoice does not bind, even with the same number", () => {
    const owners = receiptOwners([
      {
        id: "r",
        ...doc(
          "Receipt-1.pdf",
          null,
          { invoiceNumber: "1" },
          "INVOICE",
          "billing@a.example",
        ),
      },
      {
        id: "i",
        ...doc(
          "Invoice-1.pdf",
          null,
          { invoiceNumber: "1", gross: "5", currency: "EUR" },
          "INVOICE",
          "billing@b.example",
        ),
      },
    ]);
    assert.equal(owners.has("r"), false);
  });

  it("from a shared domain (our own forwarding, gmail) the receipt binds only when both amounts are known and equal", () => {
    const mk = (receiptGross: string | null, invoiceGross: string | null) =>
      receiptOwners([
        {
          id: "r",
          ...doc(
            "Receipt-1.pdf",
            null,
            { invoiceNumber: "1", gross: receiptGross, currency: "EUR" },
            "INVOICE",
            "info@acropora.hu",
          ),
        },
        {
          id: "i",
          ...doc(
            "Invoice-1.pdf",
            null,
            { invoiceNumber: "1", gross: invoiceGross, currency: "EUR" },
            "INVOICE",
            "info@acropora.hu",
          ),
        },
      ]).get("r");
    assert.equal(mk("10", "10.00"), "i");
    assert.equal(mk("10", "12"), undefined);
    assert.equal(mk(null, "10"), undefined);
    assert.equal(mk("10", null), undefined);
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
        supplierTaxNumber: null,
        gross: "12.5",
        currency: null,
      },
    );
    assert.deepEqual(readingOf("x"), {
      invoiceNumber: null,
      supplierName: null,
      supplierTaxNumber: null,
      gross: null,
      currency: null,
    });
  });
});

describe("groupCopies: one invoice, one row, with a strict key (barracuda, #3133)", () => {
  const row = (
    id: string,
    fileName: string,
    number: string | null,
    gross: string | null,
    receivedAt: string,
    sender: string | null = "info@modernreef.eu",
    extra: Record<string, unknown> = {},
    sha256: string | null = null,
  ) => ({
    id,
    ...doc(
      fileName,
      null,
      {
        invoiceNumber: number,
        gross,
        currency: gross ? "EUR" : null,
        ...extra,
      },
      "INVOICE",
      sender,
    ),
    sha256,
    receivedAt: new Date(receivedAt),
  });

  it("the same number, amount, currency and sender domain is one invoice: the row not a (1) copy, the newest, is the main one", () => {
    const groups = groupCopies([
      row(
        "a",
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
        "cargo@modernreef.eu",
      ),
      row(
        "d",
        "invoice-MR57993.pdf",
        "MR57993",
        "2450.19",
        "2026-11-09T00:00:00Z",
      ),
    ]);
    assert.deepEqual([...groups.keys()], ["a"]);
    assert.deepEqual([...(groups.get("a") ?? [])].sort(), ["c", "d"]);
  });

  it("the same number with another amount is another invoice (a proforma and the final one are no copies)", () => {
    const groups = groupCopies([
      row(
        "a",
        "invoice-MR57993.pdf",
        "MR57993",
        "2450.19",
        "2026-11-12T00:00:00Z",
      ),
      row(
        "b",
        "invoice-MR57993.pdf",
        "MR57993",
        "2311.09",
        "2026-11-13T00:00:00Z",
      ),
    ]);
    assert.equal(groups.size, 0);
  });

  it("a row without an amount is never another row's copy, however equal the number and the sender", () => {
    const groups = groupCopies([
      row(
        "a",
        "inv.pdf",
        "5770057062",
        null,
        "2026-11-12T00:00:00Z",
        "payments-noreply@google.com",
      ),
      row(
        "b",
        "inv.pdf",
        "5770057062",
        null,
        "2026-11-13T00:00:00Z",
        "payments-noreply@google.com",
      ),
      row(
        "c",
        "inv.pdf",
        "5770057062",
        "12.00",
        "2026-11-14T00:00:00Z",
        "payments-noreply@google.com",
      ),
    ]);
    assert.equal(groups.size, 0);
  });

  it("two suppliers' forwarded invoices with the same short number but other amounts are no group, from our own or a free-mail domain", () => {
    for (const sender of [
      "info@acropora.hu",
      "balazs@acropora.hu",
      "kis.szallito@gmail.com",
      "a@freemail.hu",
    ]) {
      const groups = groupCopies([
        row("a", "1.pdf", "1", "100.00", "2026-11-12T00:00:00Z", sender),
        row("b", "1.pdf", "1", "250.00", "2026-11-13T00:00:00Z", sender),
        row("c", "2026-1.pdf", "2026/1", null, "2026-11-13T00:00:00Z", sender),
        row("d", "2026-1.pdf", "2026/1", null, "2026-11-14T00:00:00Z", sender),
      ]);
      assert.equal(groups.size, 0, sender);
    }
  });

  it("a different supplier tax number splits the group, the same one keeps it", () => {
    const split = groupCopies([
      row("a", "1.pdf", "1", "100", "2026-11-12T00:00:00Z", "info@x.example", {
        supplierTaxNumber: "11111111",
      }),
      row("b", "1.pdf", "1", "100", "2026-11-13T00:00:00Z", "info@x.example", {
        supplierTaxNumber: "22222222",
      }),
    ]);
    assert.equal(split.size, 0);
    const same = groupCopies([
      row("a", "1.pdf", "1", "100", "2026-11-12T00:00:00Z", "info@x.example", {
        supplierTaxNumber: "11111111",
      }),
      row("b", "1.pdf", "1", "100", "2026-11-13T00:00:00Z", "info@x.example", {
        supplierTaxNumber: "11111111",
      }),
    ]);
    assert.equal(same.size, 1);
  });

  it("the same content hash is a copy by itself: no number, no amount, another sender needed", () => {
    const groups = groupCopies([
      row(
        "a",
        "scan.pdf",
        null,
        null,
        "2026-11-12T00:00:00Z",
        "a@one.example",
        {},
        "abc",
      ),
      row(
        "b",
        "scan-again.pdf",
        null,
        null,
        "2026-11-13T00:00:00Z",
        "b@two.example",
        {},
        "abc",
      ),
      row(
        "c",
        "other.pdf",
        null,
        null,
        "2026-11-13T00:00:00Z",
        "b@two.example",
        {},
        "def",
      ),
    ]);
    assert.deepEqual(
      [...groups.entries()].map(([k, v]) => [k, v]),
      [["b", ["a"]]],
    );
  });

  it("a receipt groups nothing by the key, and the number key ignores case and separators", () => {
    const groups = groupCopies([
      row("a", "Receipt-1.pdf", "1", "10", "2026-11-12T00:00:00Z"),
      row("b", "Receipt-2.pdf", "1", "10", "2026-11-13T00:00:00Z"),
    ]);
    assert.equal(groups.size, 0);
    assert.equal(numberKey("yvthz1cf-0015"), numberKey("YVTHZ1CF 0015"));
    assert.equal(numberKey(null), null);
    assert.equal(numberKey("--"), null);
  });
});

/*
  A SAJÁT TARTOMÁNYRÓL TOVÁBBÍTOTT PÉLDÁNY AZ EREDETIHEZ (t-20261202-javasolt-67-atnezes; az élő A&C UV-Lampen 174074). MI PIROSÍT: ha a
  továbbítás és az eredeti két sor marad; ha a továbbítás lesz a fősor; ha két különböző szállító azonos számú és összegű számlája egy sor
  lesz; ha egy továbbítás két lehetséges szállító közül találomra az egyikhez kerül.
*/
describe("groupCopies: a forward from a shared domain joins the supplier's original", () => {
  const row = (id: string, sender: string, receivedAt: string) => ({
    id,
    ...doc(
      "A&C UV-Lampen - A_R Invoice 174074.pdf",
      null,
      { invoiceNumber: "174074", gross: "3292", currency: "EUR" },
      "INVOICE",
      sender,
    ),
    sha256: null,
    receivedAt: new Date(receivedAt),
  });

  it("the live pair: one row, the supplier's own mail is the main one (though the forward is newer)", () => {
    const groups = groupCopies([
      row("fwd", "info@acropora.hu", "2026-10-02T11:21:13Z"),
      row("orig", "invoice@uvlamp.de", "2026-08-13T13:01:02Z"),
    ]);
    assert.deepEqual([...groups], [["orig", ["fwd"]]]);
  });

  it("CONTROL: two suppliers with the same number and amount stay two rows", () => {
    assert.equal(
      groupCopies([
        row("a", "invoice@uvlamp.de", "2026-08-13T00:00:00Z"),
        row("b", "billing@other-supplier.example", "2026-08-14T00:00:00Z"),
      ]).size,
      0,
    );
  });

  it("CONTROL: a forward that could belong to two suppliers joins neither", () => {
    const groups = groupCopies([
      row("a", "invoice@uvlamp.de", "2026-08-13T00:00:00Z"),
      row("b", "billing@other-supplier.example", "2026-08-14T00:00:00Z"),
      row("fwd", "info@acropora.hu", "2026-10-02T00:00:00Z"),
    ]);
    assert.equal(groups.has("a") || groups.has("b"), false);
  });
});
