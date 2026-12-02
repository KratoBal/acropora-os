import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  sortReport,
  sortSuggestions,
  type SortDeps,
  type SortRow,
} from "./suggestion-sort.js";

/*
  AZ EGYSZERI ÁTSOROLÁS (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures; acrobot 64550, 64562). MI PIROSÍT: a száraz futás ír; a kupacba kerül, ami számla;
  a számla kupacba megy; a nyugta nem a számlájához kerül (a listán lévőhöz, a tárolthoz); a Jev javaslata (SUGGESTED) átsorolódik; az írás nem feltételes.
*/
const row = (
  id: string,
  fileName: string,
  reading: Record<string, unknown> | null,
  subject: string | null = null,
  sender: string | null = "billing@vendor.example",
): SortRow => ({
  id,
  fileName,
  subject,
  sender,
  sha256: `sha-${id}`,
  kind: "INVOICE",
  receivedAt: new Date("2026-11-20T00:00:00Z"),
  textReading: reading,
});

function deps(pending: SortRow[], stored: SortRow[] = []) {
  const writes: { pile: [string[], string][]; attach: [string, string][] } = {
    pile: [],
    attach: [],
  };
  const d: SortDeps = {
    pending: async () => pending,
    stored: async () => stored,
    pile: async (ids, reason) => (
      writes.pile.push([[...ids], reason]),
      ids.length
    ),
    attach: async (receiptId, mainId) => (
      writes.attach.push([receiptId, mainId]),
      1
    ),
  };
  return { d, writes };
}

const PENDING = [
  row("oc", "ORDERCONFIRMATION_1.pdf", {
    invoiceNumber: "1",
    gross: "10",
    currency: "EUR",
  }),
  row("pf", "proforma-5.pdf", {
    invoiceNumber: "P5",
    gross: "10",
    currency: "EUR",
  }),
  row("un", "AF_x.pdf", null, "Fwd", "balazs@acropora.hu"),
  row("inv", "Invoice-A1.pdf", {
    invoiceNumber: "A1",
    gross: "5",
    currency: "EUR",
  }),
  row("rec", "Receipt-9.pdf", { invoiceNumber: "A1" }),
  row("rec2", "Receipt-8.pdf", { invoiceNumber: "STORED-1" }),
  row(
    "dup1",
    "inv.pdf",
    { invoiceNumber: "D1", gross: "5", currency: "EUR" },
    null,
    "x@dupe.example",
  ),
  row(
    "dup2",
    "inv(1).pdf",
    { invoiceNumber: "D1", gross: "5", currency: "EUR" },
    null,
    "x@dupe.example",
  ),
];
const STORED = [
  row("st", "Invoice-STORED-1.pdf", {
    invoiceNumber: "STORED-1",
    gross: "7",
    currency: "USD",
  }),
];

describe("sortSuggestions", () => {
  it("a dry run writes nothing and reports where each document would go", async () => {
    const { d, writes } = deps(PENDING, STORED);
    const report = await sortSuggestions(d, false);
    assert.deepEqual(writes, { pile: [], attach: [] });
    assert.equal(report.total, 8);
    assert.deepEqual(report.pile.ORDER_CONFIRMATION, ["oc"]);
    assert.deepEqual(report.pile.PROFORMA, ["pf"]);
    assert.deepEqual(report.pile.UNREADABLE, ["un"]);
    assert.equal(report.invoices, 5);
    assert.deepEqual(report.receipts, [
      { receiptId: "rec", mainId: "inv", mainIsStored: false },
      { receiptId: "rec2", mainId: "st", mainIsStored: true },
    ]);
    assert.equal(report.copyGroups, 1);
    assert.equal(report.copies, 1);
  });

  it("--apply writes the pile by reason and attaches the receipts, deleting nothing", async () => {
    const { d, writes } = deps(PENDING, STORED);
    const report = await sortSuggestions(d, true);
    assert.deepEqual(writes.pile, [
      [["oc"], "ORDER_CONFIRMATION"],
      [["pf"], "PROFORMA"],
      [["un"], "UNREADABLE"],
    ]);
    assert.deepEqual(writes.attach, [
      ["rec", "inv"],
      ["rec2", "st"],
    ]);
    assert.deepEqual(report.written, { pile: 3, receipts: 2 });
    assert.match(
      sortReport(report, true),
      /átírva: kupac 3 \/ 3, nyugta 2 \/ 2/,
    );
  });

  it("the report names the reasons in Hungarian and the copies the page folds into one row", async () => {
    const { d } = deps(PENDING, STORED);
    const text = sortReport(await sortSuggestions(d, false), false);
    assert.match(text, /Rendelés-visszaigazolás: 1/);
    assert.match(text, /Díjbekérő: 1/);
    assert.match(text, /Olvashatatlan \(nincs számlaszám\): 1/);
    assert.match(
      text,
      /a lap egy sorba vonja a másolatokat: 1 számlaszám, 1 másolat/,
    );
    assert.match(text, /tárolt számlához: 1/);
  });

  // a két élő TESZT-2026 sor (t-20261202-teritett-teszt-level): a rendező --apply-ja a kupacba teszi, okkal
  it("--apply puts the test server's redirected mail on the pile with its own reason", async () => {
    const teszt = row(
      "teszt",
      "TESZT-2026-1D83C4D9.pdf",
      { invoiceNumber: "TESZT-2026-1D83C4D9", gross: "12700", currency: "HUF" },
      "[eredeti: e2e-c-resz-utalas1@example.test] Acropora: TESZT-2026-1D83C4D9",
      "ticket@acropora.hu",
    );
    const { d, writes } = deps([teszt], []);
    const report = await sortSuggestions(d, true);
    assert.deepEqual(writes.pile, [[["teszt"], "TEST_REDIRECT"]]);
    assert.match(
      sortReport(report, true),
      /A teszt szerver levele \(próbacímre terítve\): 1/,
    );
  });

  // a nulla összegű Google-számla (t-20261202-nulla-osszegu-szamla): a rendező --apply-ja a kupacba teszi, okkal
  it("--apply puts a zero-total invoice on the pile with its own reason", async () => {
    const zero = row(
      "zero",
      "5770057062.pdf",
      { invoiceNumber: "5770057062", gross: "0", currency: "USD" },
      null,
      "payments-noreply@google.com",
    );
    const { d, writes } = deps([zero], []);
    const report = await sortSuggestions(d, true);
    assert.deepEqual(writes.pile, [[["zero"], "ZERO_TOTAL"]]);
    assert.match(sortReport(report, true), /Nulla összegű számla: 1/);
  });

  // az értesítő és a tárgyában emlékeztető levél (t-20261202-javasolt-67-atnezes): a rendező a saját okával teszi a kupacba
  it("--apply puts a notice and a subject-only reminder on the pile with their reasons", async () => {
    const gls = row(
      "gls",
      "100031291_20260827.pdf",
      { invoiceNumber: "100031291" },
      "Kompenzációs értesítő",
      "dunning@gls-hungary.com",
    );
    const rem = row(
      "rem",
      "invoice-MR57993.pdf",
      { invoiceNumber: "MR57993", gross: "2450.19", currency: "EUR" },
      "Payment Reminder – Order MR57993",
      "cargo@modernreef.eu",
    );
    const { d, writes } = deps([gls, rem], []);
    const report = await sortSuggestions(d, true);
    assert.deepEqual(writes.pile, [
      [["rem"], "REMINDER"],
      [["gls"], "NOTICE"],
    ]);
    assert.match(sortReport(report, true), /Értesítő, munkalap vagy űrlap: 1/);
  });
});
