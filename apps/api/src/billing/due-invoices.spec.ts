import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS, type IncomingDocumentListItem } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { DueInvoicesController } from "./due-invoices.controller.js";
import {
  buildDueInvoices,
  isTransferMethod,
  type DueCreditDocument,
} from "./due-invoices.js";

/*
  LEJÁRÓ SZÁMLÁK, A LISTA (Balázs, 2026-11-20; acrobot 58227, 58229). MI PIROSÍT: ha egy fizetendő, átutalásos, ki nem fizetett számla
  kiesik; ha egy készpénzes, kártyás, kifizetett, sztornózott, jóváíró vagy „nem könyvelendő” bekerül; ha a hátralék nem a bruttó
  mínusz a kifizetett rész (részben fizetettnél is); ha a hiányzó fizetési mód, bankszámlaszám vagy határidő kiejti a sort (a „nincs
  adat” jelzés a lényeg); ha a lejárt tételek nincsenek elöl, vagy nincs köztük a legrégebben lejárt legfelül; ha a mai határidő
  lejártnak számít; ha a határidő nélküli nem a végén áll; ha a közlemény nem a számla száma, vagy nem jelöli, hogy alapértelmezés;
  ha az összesítés nem pénznemenként és nem a hátralékból megy; ha a lista jog nélkül elérhető.
*/
const TODAY = "2026-11-20";

let n = 0;
const item = (
  over: Partial<IncomingDocumentListItem> = {},
): IncomingDocumentListItem => ({
  id: `row-${++n}`,
  origin: "SZAMLAZZ",
  documentNumber: `SZ-${n}`,
  kindCode: "SZ",
  kindLabel: "Számla",
  invoiceFormat: "ELECTRONIC",
  cancelled: false,
  supplierName: "Minta Szállító Kft.",
  supplierTaxNumber: null,
  issueDate: "2026-11-01",
  fulfillmentDate: null,
  dueDate: "2026-11-30",
  paymentMethod: "Átutalás",
  currency: "HUF",
  exchangeRate: null,
  netAmount: "100000",
  vatAmount: "27000",
  grossAmount: "127000",
  paymentState: "UNPAID",
  paidAmount: "0",
  lastPaymentDate: null,
  paymentSource: null,
  paymentConflict: false,
  bankMatch: { state: "UNPAIRED", reason: null, debits: [] },
  review: null,
  notBookable: false,
  paperOriginal: false,
  paperOriginalMarkedHere: false,
  hasPdf: false,
  ...over,
});
const accounts = (
  rows: IncomingDocumentListItem[],
  value: string | null = "11700000-00000000-00000000",
) => new Map(rows.map((row) => [row.id, value]));
const build = (
  rows: IncomingDocumentListItem[],
  bank: ReadonlyMap<string, string | null> = accounts(rows),
) => buildDueInvoices({ items: rows, bankAccounts: bank, today: TODAY });

describe("which invoices the due list holds", () => {
  it("holds a payable, transfer, unpaid invoice with its columns", () => {
    const row = item({
      documentNumber: "SZ-2026-7",
      supplierName: "Alfa Kft.",
      dueDate: "2026-11-25",
    });
    const out = build([row], accounts([row], "11700000-12345678-00000000"));
    assert.equal(out.items.length, 1);
    assert.deepEqual(out.items[0], {
      id: row.id,
      documentNumber: "SZ-2026-7",
      supplierName: "Alfa Kft.",
      dueDate: "2026-11-25",
      overdue: false,
      daysOverdue: null,
      supplierBankAccount: "11700000-12345678-00000000",
      supplierBankAccountSource: "OWN",
      outstanding: "127000",
      currency: "HUF",
      reference: "SZ-2026-7",
      referenceIsDefault: true,
      paymentMethod: "Átutalás",
      missing: {
        dueDate: false,
        supplierBankAccount: false,
        paymentMethod: false,
      },
    });
  });

  it("the payable kinds are the invoice, the final invoice and the advance invoice; the credit and cancellation notes and the proforma are not", () => {
    const rows = ["SZ", "VS", "ES", "SS", "JS", "HS", "D", "SL"].map(
      (kindCode) => item({ kindCode }),
    );
    assert.deepEqual(
      build(rows)
        .items.map((r) => r.id)
        .sort(),
      rows
        .slice(0, 3)
        .map((r) => r.id)
        .sort(),
    );
  });

  it("a cancelled, a not-bookable and a fully paid invoice are not held", () => {
    const rows = [
      item({ cancelled: true }),
      item({ notBookable: true }),
      item({ paymentState: "PAID", paidAmount: "127000" }),
    ];
    assert.equal(build(rows).items.length, 0);
  });

  it("only a transfer method stays: cash and card go, the transfer spellings stay", () => {
    for (const method of [
      "Átutalás",
      "átutalás",
      "Banki átutalás",
      "Utalás",
      "ELŐRE UTALÁS",
    ])
      assert.equal(isTransferMethod(method), true, method);
    for (const method of ["Készpénz", "Bankkártya", "Utánvét", "PayPal"])
      assert.equal(isTransferMethod(method), false, method);
    const keep = item({ paymentMethod: "Banki átutalás" });
    const rows = [
      item({ paymentMethod: "Készpénz" }),
      item({ paymentMethod: "Bankkártya" }),
      keep,
    ];
    assert.deepEqual(
      build(rows).items.map((r) => r.id),
      [keep.id],
    );
  });

  it("the outstanding is the gross less the paid part; a partly paid invoice stays, a settled amount goes", () => {
    const part = item({ paymentState: "PARTIAL", paidAmount: "27000" });
    const settled = item({ paymentState: "UNPAID", paidAmount: "127000" });
    const noGross = item({ grossAmount: null });
    const out = build([part, settled, noGross]);
    assert.deepEqual(
      out.items.map((r) => [r.id, r.outstanding]),
      [[part.id, "100000"]],
    );
  });
});

describe("missing data is shown, not dropped", () => {
  it("a missing payment method, bank account or due date keeps the row with its flag", () => {
    const noMethod = item({ paymentMethod: null });
    const emptyMethod = item({ paymentMethod: "  " });
    const noAccount = item();
    const blankAccount = item();
    const noDue = item({ dueDate: null });
    const rows = [noMethod, emptyMethod, noAccount, blankAccount, noDue];
    const bank = new Map<string, string | null>([
      [noMethod.id, "11700000-1"],
      [emptyMethod.id, "11700000-1"],
      [noAccount.id, null],
      [blankAccount.id, "   "],
      [noDue.id, "11700000-1"],
    ]);
    const out = build(rows, bank);
    assert.equal(out.items.length, 5);
    const by = new Map(out.items.map((r) => [r.id, r]));
    assert.equal(by.get(noMethod.id)?.missing.paymentMethod, true);
    assert.equal(by.get(noMethod.id)?.paymentMethod, null);
    assert.equal(by.get(emptyMethod.id)?.missing.paymentMethod, true);
    assert.equal(by.get(noAccount.id)?.missing.supplierBankAccount, true);
    assert.equal(by.get(noAccount.id)?.supplierBankAccount, null);
    assert.equal(by.get(blankAccount.id)?.missing.supplierBankAccount, true);
    assert.equal(by.get(blankAccount.id)?.supplierBankAccount, null);
    assert.equal(by.get(noDue.id)?.missing.dueDate, true);
    assert.equal(out.summary.withMissingData, 5);
  });

  it("a complete row is not counted as missing data", () => {
    assert.equal(build([item()]).summary.withMissingData, 0);
  });
});

describe("the order of the list", () => {
  it("overdue first (the longest overdue on top), then today and later ascending, and no due date last", () => {
    const noDue = item({ dueDate: null, supplierName: "Zéta" });
    const later = item({ dueDate: "2026-12-15" });
    const today = item({ dueDate: TODAY });
    const soon = item({ dueDate: "2026-11-21" });
    const recent = item({ dueDate: "2026-11-19" });
    const old = item({ dueDate: "2026-10-02" });
    const out = build([noDue, later, today, soon, recent, old]);
    assert.deepEqual(
      out.items.map((r) => r.id),
      [old.id, recent.id, today.id, soon.id, later.id, noDue.id],
    );
    // a due date of today is not yet overdue; the day before is
    assert.deepEqual(
      out.items.map((r) => r.overdue),
      [true, true, false, false, false, false],
    );
    assert.deepEqual(
      out.items.map((r) => r.daysOverdue),
      [49, 1, null, null, null, null],
    );
    assert.equal(out.summary.overdue, 2);
  });

  it("the same due date is ordered by the company name, then the number", () => {
    const b = item({
      dueDate: "2026-12-01",
      supplierName: "Béta Kft.",
      documentNumber: "B-2",
    });
    const a2 = item({
      dueDate: "2026-12-01",
      supplierName: "Alfa Kft.",
      documentNumber: "A-2",
    });
    const a1 = item({
      dueDate: "2026-12-01",
      supplierName: "Alfa Kft.",
      documentNumber: "A-1",
    });
    assert.deepEqual(
      build([b, a2, a1]).items.map((r) => r.documentNumber),
      ["A-1", "A-2", "B-2"],
    );
  });
});

describe("the summary and the access", () => {
  it("totals the outstanding per currency, from the outstanding, with the currency's decimals", () => {
    const rows = [
      item({ grossAmount: "100000", paidAmount: "0" }),
      item({
        grossAmount: "50000",
        paymentState: "PARTIAL",
        paidAmount: "20000",
      }),
      item({ currency: "EUR", grossAmount: "100.50", paidAmount: "0" }),
      item({
        currency: "EUR",
        grossAmount: "20.25",
        paymentState: "PARTIAL",
        paidAmount: "5.25",
      }),
    ];
    assert.deepEqual(build(rows).summary.totals, [
      { currency: "EUR", outstanding: "115.50" },
      { currency: "HUF", outstanding: "130000" },
    ]);
    assert.equal(build(rows).summary.count, 4);
  });

  it("the list asks for the finance read right, as the finance pages do", () => {
    assert.deepEqual(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, DueInvoicesController),
      [PERMISSIONS.FINANCE_VIEW],
    );
  });
});

/*
  A PÓTOLT SZÁMLASZÁM FORRÁSA A SORBAN (acrobot 58654, 58655). MI PIROSÍT: ha a sor saját számlaszáma nem OWN jelölést kapna; ha a pótolt számlaszám forrás nélkül maradna (az utalási jegyzékbe
  kerülő számot a forrásáról kell megítélni); ha a számlaszám nélküli sorhoz forrás kerülne; ha a pótolt számlaszám után a sor még "hiányzó adat"-ként számolna.
*/
describe("the source of a supplied bank account", () => {
  it("an own account is OWN, a supplied one carries its source, no account has no source", () => {
    const own = item();
    const supplied = item();
    const none = item();
    const out = buildDueInvoices({
      items: [own, supplied, none],
      bankAccounts: new Map<string, string | null>([
        [own.id, "11700000-12345678-00000000"],
        [supplied.id, "11773016-11111018-00000000"],
        [none.id, null],
      ]),
      bankAccountSources: new Map([
        [supplied.id, "INVOICE_PDF"],
        // egy számlaszám nélküli sorhoz hiába van forrás: nincs számlaszám, nincs forrás
        [none.id, "OTHER_INVOICE"],
      ]),
      today: TODAY,
    });
    const by = new Map(out.items.map((r) => [r.id, r]));
    assert.equal(by.get(own.id)?.supplierBankAccountSource, "OWN");
    assert.equal(by.get(supplied.id)?.supplierBankAccountSource, "INVOICE_PDF");
    assert.equal(by.get(none.id)?.supplierBankAccountSource, null);
    assert.equal(by.get(supplied.id)?.missing.supplierBankAccount, false);
    assert.equal(by.get(none.id)?.missing.supplierBankAccount, true);
    assert.equal(out.summary.withMissingData, 1);
  });
});

/*
  A „VALÓSZÍNŰLEG NEM UTALANDÓ” SZAKASZ (acrobot 58830, nautilus 58712). MI PIROSÍT: ha a kártyás múltú, fizetési mód NÉLKÜLI sor a főlistában marad; ha egy sor, amelyiknek van fizetési módja
  (átutalás is), a szakaszba kerül; ha egy sor KIESIK (a szakaszban nincs meg); ha a szakasz összege beleszámít a főlista darabszámába, lejárt-számába vagy összegébe; ha a szakasz sorai nem
  ugyanabban a sorrendben állnak, mint a főlistáé; ha a szakasz összege nem pénznemenként van.
*/
describe("the probably-not-transfer section", () => {
  const evidence = (...ids: string[]) =>
    new Map(ids.map((id) => [id, { kind: "CARD" as const, cardInvoices: 2 }]));

  it("a row with NO payment method and a card-paid supplier moves to the section, with its evidence; nothing drops", () => {
    const card = item({ paymentMethod: null, supplierName: "Kártyás Kft." });
    const plain = item({ paymentMethod: null, supplierName: "Más Kft." });
    const list = buildDueInvoices({
      items: [card, plain],
      bankAccounts: new Map(),
      notTransferEvidence: evidence(card.id),
      today: TODAY,
    });
    assert.deepEqual(
      list.items.map((r) => r.id),
      [plain.id],
    );
    assert.deepEqual(
      list.probablyNotTransfer.map((r) => [r.id, r.evidence]),
      [[card.id, { kind: "CARD", cardInvoices: 2 }]],
    );
    // the moved row keeps its own data and its missing flags
    assert.equal(list.probablyNotTransfer[0]!.missing.paymentMethod, true);
    assert.equal(list.probablyNotTransfer[0]!.outstanding, "127000");
  });

  it("a row WITH a transfer method never moves, whatever the supplier's card history says", () => {
    const transfer = item({ paymentMethod: "Átutalás" });
    const list = buildDueInvoices({
      items: [transfer],
      bankAccounts: new Map(),
      notTransferEvidence: evidence(transfer.id),
      today: TODAY,
    });
    assert.equal(list.items.length, 1);
    assert.equal(list.probablyNotTransfer.length, 0);
  });

  it("the section's rows are NOT in the main count, the overdue count or the totals; they have their own", () => {
    const overdueCard = item({
      paymentMethod: null,
      dueDate: "2026-11-10",
      grossAmount: "1000",
    });
    const main = item({ grossAmount: "5000" });
    const eurCard = item({
      paymentMethod: null,
      currency: "EUR",
      grossAmount: "20.50",
      dueDate: null,
    });
    const list = buildDueInvoices({
      items: [main, overdueCard, eurCard],
      bankAccounts: new Map(),
      notTransferEvidence: evidence(overdueCard.id, eurCard.id),
      today: TODAY,
    });
    assert.equal(list.summary.count, 1);
    assert.equal(list.summary.overdue, 0);
    assert.deepEqual(list.summary.totals, [
      { currency: "HUF", outstanding: "5000" },
    ]);
    assert.equal(list.summary.probablyNotTransfer.count, 2);
    assert.deepEqual(list.summary.probablyNotTransfer.totals, [
      { currency: "EUR", outstanding: "20.50" },
      { currency: "HUF", outstanding: "1000" },
    ]);
  });

  it("the section keeps the main list's order: the overdue first, no due date last", () => {
    const later = item({ paymentMethod: null, dueDate: "2026-12-05" });
    const none = item({ paymentMethod: null, dueDate: null });
    const old = item({ paymentMethod: null, dueDate: "2026-11-01" });
    const list = buildDueInvoices({
      items: [later, none, old],
      bankAccounts: new Map(),
      notTransferEvidence: evidence(later.id, none.id, old.id),
      today: TODAY,
    });
    assert.deepEqual(
      list.probablyNotTransfer.map((r) => r.id),
      [old.id, later.id, none.id],
    );
  });

  it("without evidence the section is empty and every row stays (the field is optional)", () => {
    const row = item({ paymentMethod: null });
    const list = buildDueInvoices({
      items: [row],
      bankAccounts: new Map(),
      today: TODAY,
    });
    assert.equal(list.items.length, 1);
    assert.deepEqual(list.probablyNotTransfer, []);
    assert.deepEqual(list.summary.probablyNotTransfer, {
      count: 0,
      totals: [],
    });
  });

  it("a bank-deduction evidence moves a row with no method too, and the note's kind rides with it", () => {
    const bank = item({ paymentMethod: null, supplierName: "OTP Bank Nyrt." });
    const list = buildDueInvoices({
      items: [bank],
      bankAccounts: new Map(),
      notTransferEvidence: new Map([
        [
          bank.id,
          { kind: "BANK_DEDUCTION" as const, bookingDate: "2026-11-05" },
        ],
      ]),
      today: TODAY,
    });
    assert.deepEqual(list.items, []);
    assert.deepEqual(list.probablyNotTransfer[0]!.evidence, {
      kind: "BANK_DEDUCTION",
      bookingDate: "2026-11-05",
    });
  });
});

/*
  THE SUPPLIER'S CREDIT DOCUMENTS (card 74aae2d1, slice 3; the live data measured 2026-12-12, acrobot 70795: three stornos naming their
  invoice, one MVM corrective of -78 700 Ft naming none). MI PIROSÍT: ha a hivatkozó jóváíró nem jön le a hivatkozott számla hátralékából
  (vagy az összesítésből); ha egy másik szállító, másik deviza vagy másik számla jóváírója levonódik; ha a sztornózott vagy pozitív
  helyesbítő levonódik; ha a teljesen jóváírt számla bent marad; ha a hivatkozás nélküli vagy a listán nem talált hivatkozású jóváíró levonódik,
  vagy a szállító nyitott sorai nem nevezik meg; ha a hivatkozás írásmódja (szóköz, kisbetű) elválasztja a számlától; ha jóváíró nélkül a sor új mezőt kap.
*/
describe("the supplier's credit, storno and corrective documents", () => {
  const credit = (
    over: Partial<DueCreditDocument> = {},
  ): DueCreditDocument => ({
    kindCode: "HS",
    documentNumber: `HS-${++n}`,
    issueDate: "2026-11-10",
    grossAmount: "-27000",
    currency: "HUF",
    supplierName: "Minta Szállító Kft.",
    supplierTaxNumber: null,
    referencedInvoiceNumber: null,
    cancelled: false,
    ...over,
  });
  const withCredits = (
    rows: IncomingDocumentListItem[],
    credits: DueCreditDocument[],
  ) =>
    buildDueInvoices({
      items: rows,
      bankAccounts: accounts(rows),
      credits,
      today: TODAY,
    });

  it("a document referencing a listed invoice comes off its outstanding and the totals, and the row names it", () => {
    const row = item({ documentNumber: "MVM-1", grossAmount: "127000" });
    const other = item({ documentNumber: "MVM-2", grossAmount: "50000" });
    const result = withCredits(
      [row, other],
      [
        credit({
          kindCode: "SS",
          documentNumber: "SS-9",
          issueDate: "2026-11-12",
          referencedInvoiceNumber: "MVM-1",
          grossAmount: "-27000",
        }),
      ],
    );
    const held = result.items.find((x) => x.id === row.id)!;
    assert.equal(held.outstanding, "100000");
    assert.deepEqual(held.credits, [
      {
        kindCode: "SS",
        documentNumber: "SS-9",
        issueDate: "2026-11-12",
        amount: "-27000",
        currency: "HUF",
        referencedInvoiceNumber: "MVM-1",
      },
    ]);
    assert.equal(held.unappliedCredits, undefined);
    const untouched = result.items.find((x) => x.id === other.id)!;
    assert.equal(untouched.outstanding, "50000");
    assert.equal(untouched.credits, undefined);
    assert.deepEqual(result.summary.totals, [
      { currency: "HUF", outstanding: "150000" },
    ]);
  });

  it("a fully credited invoice leaves the list, like a paid one", () => {
    const row = item({ documentNumber: "S-1", grossAmount: "127000" });
    const result = withCredits(
      [row],
      [credit({ referencedInvoiceNumber: "S-1", grossAmount: "-127000" })],
    );
    assert.equal(result.items.length, 0);
    assert.equal(result.summary.count, 0);
  });

  it("another supplier's, another currency's or a cancelled document is not subtracted, nor is a positive corrective", () => {
    const row = item({ documentNumber: "S-1", grossAmount: "127000" });
    const result = withCredits(
      [row],
      [
        credit({ referencedInvoiceNumber: "S-1", supplierName: "Más Kft." }),
        credit({ referencedInvoiceNumber: "S-1", currency: "EUR" }),
        credit({ referencedInvoiceNumber: "S-1", cancelled: true }),
        credit({ referencedInvoiceNumber: "S-1", grossAmount: "5000" }),
        credit({ referencedInvoiceNumber: "S-1", kindCode: "SZ" }),
      ],
    );
    assert.equal(result.items[0]!.outstanding, "127000");
    assert.equal(result.items[0]!.credits, undefined);
    assert.equal(result.items[0]!.unappliedCredits, undefined);
  });

  it("the same supplier by the tax number's core, even under another name", () => {
    const row = item({
      documentNumber: "S-1",
      supplierName: "MVM Next Energiakereskedelmi Zrt.",
      supplierTaxNumber: "12345678-2-44",
    });
    const result = withCredits(
      [row],
      [
        credit({
          documentNumber: "SAME-TAX",
          referencedInvoiceNumber: "S-1",
          supplierName: "MVM NEXT ZRT",
          supplierTaxNumber: "12345678244",
        }),
        credit({
          documentNumber: "SAME-NAME-OTHER-TAX",
          grossAmount: "-5000",
          referencedInvoiceNumber: "S-1",
          supplierName: "MVM Next Energiakereskedelmi Zrt.",
          supplierTaxNumber: "87654321-2-44",
        }),
      ],
    );
    assert.equal(result.items[0]!.outstanding, "100000");
    assert.deepEqual(
      result.items[0]!.credits?.map((x) => x.documentNumber),
      ["SAME-TAX"],
    );
  });

  it("a document without a reference is not subtracted: every open row of the supplier names it (the MVM case)", () => {
    const first = item({
      documentNumber: "845115932770",
      grossAmount: "238828",
    });
    const second = item({
      documentNumber: "845115932861",
      grossAmount: "316972",
    });
    const foreign = item({ supplierName: "Más Kft.", grossAmount: "1000" });
    const result = withCredits(
      [first, second, foreign],
      [
        credit({
          documentNumber: "845115932655",
          issueDate: "2026-12-08",
          grossAmount: "-78700",
          referencedInvoiceNumber: "  ",
        }),
      ],
    );
    for (const id of [first.id, second.id]) {
      const held = result.items.find((x) => x.id === id)!;
      assert.equal(held.credits, undefined);
      assert.deepEqual(held.unappliedCredits, [
        {
          kindCode: "HS",
          documentNumber: "845115932655",
          issueDate: "2026-12-08",
          amount: "-78700",
          currency: "HUF",
          referencedInvoiceNumber: null,
        },
      ]);
    }
    assert.equal(
      result.items.find((x) => x.id === first.id)!.outstanding,
      "238828",
    );
    assert.equal(
      result.items.find((x) => x.id === foreign.id)!.unappliedCredits,
      undefined,
    );
    assert.deepEqual(result.summary.totals, [
      { currency: "HUF", outstanding: "556800" },
    ]);
  });

  it("the reference meets the invoice whatever its spacing and case (barracuda 70804: an exact match let a storno vanish)", () => {
    const row = item({ documentNumber: "SZ2026/123", grossAmount: "127000" });
    const result = withCredits(
      [row],
      [credit({ kindCode: "SS", referencedInvoiceNumber: " sz 2026/123 " })],
    );
    assert.equal(result.items[0]!.outstanding, "100000");
    assert.equal(result.items[0]!.credits?.length, 1);
    assert.equal(result.items[0]!.unappliedCredits, undefined);
  });

  it("a document whose reference meets no listed row is not subtracted, and every open row of the supplier names it", () => {
    const first = item({ documentNumber: "S-1", grossAmount: "127000" });
    const second = item({ documentNumber: "S-2", grossAmount: "50000" });
    // the original is in the feed, but paid: not on the list, so the storno is named, not lost
    const paid = item({ documentNumber: "S-0", paymentState: "PAID" });
    const result = withCredits(
      [first, second, paid],
      [
        credit({
          kindCode: "SS",
          documentNumber: "SS-PAID",
          referencedInvoiceNumber: "S-0",
        }),
        credit({
          kindCode: "SS",
          documentNumber: "SS-NOWHERE",
          referencedInvoiceNumber: "S-999",
        }),
      ],
    );
    for (const id of [first.id, second.id]) {
      const held = result.items.find((x) => x.id === id)!;
      assert.equal(held.credits, undefined);
      assert.deepEqual(
        held.unappliedCredits?.map((x) => [
          x.documentNumber,
          x.referencedInvoiceNumber,
        ]),
        [
          ["SS-PAID", "S-0"],
          ["SS-NOWHERE", "S-999"],
        ],
      );
    }
    assert.deepEqual(result.summary.totals, [
      { currency: "HUF", outstanding: "177000" },
    ]);
  });

  it("a storno whose original is in the feed and cancelled did its job: it is neither subtracted nor named", () => {
    const open = item({ documentNumber: "S-1", grossAmount: "127000" });
    const cancelled = item({ documentNumber: "S-0", cancelled: true });
    const result = withCredits(
      [open, cancelled],
      [credit({ kindCode: "SS", referencedInvoiceNumber: "s-0" })],
    );
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0]!.outstanding, "127000");
    assert.equal("unappliedCredits" in result.items[0]!, false);
  });

  it("a credit applied to a row that then left the list as settled is not named on the others", () => {
    const settled = item({ documentNumber: "S-1", grossAmount: "27000" });
    const other = item({ documentNumber: "S-2", grossAmount: "50000" });
    const result = withCredits(
      [settled, other],
      [credit({ referencedInvoiceNumber: "S-1", grossAmount: "-27000" })],
    );
    assert.equal(result.items.length, 1);
    assert.equal("unappliedCredits" in result.items[0]!, false);
  });

  it("without credit documents the row carries no new field (the answer's shape is unchanged)", () => {
    const row = item();
    const held = withCredits([row], []).items[0]!;
    assert.equal("credits" in held, false);
    assert.equal("unappliedCredits" in held, false);
    assert.deepEqual(build([row]).items[0], held);
  });
});
