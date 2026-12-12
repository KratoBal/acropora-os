import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dueInvoiceCreditNotes } from "./due-invoices.js";

/*
  THE CREDIT LINES UNDER A DUE ROW (card 74aae2d1). MI PIROSÍT: ha a levont és a hivatkozás nélküli jóváíró nem különböztethető meg a
  szövegben; ha a fajta szava, a szám vagy az összeg hiányzik; ha jóváíró nélkül sor kerül a cella alá.
*/
describe("dueInvoiceCreditNotes", () => {
  it("names the subtracted ones as subtracted and the unreferenced ones as not, with kind, number and amount", () => {
    assert.deepEqual(
      dueInvoiceCreditNotes({
        credits: [
          {
            kindCode: "SS",
            documentNumber: "E-SA1-2026-452",
            issueDate: "2026-11-16",
            amount: "-352494",
            currency: "HUF",
            referencedInvoiceNumber: "E-SA1-2026-369",
          },
        ],
        unappliedCredits: [
          {
            kindCode: "HS",
            documentNumber: "845115932655",
            issueDate: "2026-12-08",
            amount: "-78700",
            currency: "HUF",
            referencedInvoiceNumber: null,
          },
        ],
      }),
      [
        "levonva: sztornó E-SA1-2026-452 (-352\u00a0494 Ft)",
        "hivatkozás nélküli helyesbítő 845115932655 (-78\u00a0700 Ft), nincs levonva: utalás előtt ellenőrizd",
      ],
    );
  });

  it("an unapplied credit with a reference names the invoice it points to", () => {
    assert.deepEqual(
      dueInvoiceCreditNotes({
        unappliedCredits: [
          {
            kindCode: "SS",
            documentNumber: "CR-1",
            issueDate: "2026-09-25",
            amount: "-85000",
            currency: "HUF",
            referencedInvoiceNumber: "4042A0000031808",
          },
        ],
      }),
      [
        "sztornó CR-1 (-85\u00a0000 Ft) a listán nem szereplő 4042A0000031808 számlára hivatkozik, nincs levonva: utalás előtt ellenőrizd",
      ],
    );
  });

  it("no credits, no lines", () => {
    assert.deepEqual(dueInvoiceCreditNotes({}), []);
    assert.deepEqual(
      dueInvoiceCreditNotes({ credits: [], unappliedCredits: [] }),
      [],
    );
  });
});
