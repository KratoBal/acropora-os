import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { candidateDocument } from "../testing/billing-documents.fixture.js";
import {
  pairedSupplierDebits,
  type PairedSupplierDebitInput,
} from "./paired-supplier-debits.js";

/*
  MI PIROSÍT (acrobot 70834, kártya 4900497b): ha a kézi pár is bekerülne (a betöltő a saját táblájából már olvassa: kettős számítás); ha egy kártyás fizetés partner-számlaszáma
  szállítói számlaszám lenne; ha egy fizetési közvetítő (a terhelés partnere más, mint a számla szállítója) számlaszáma egy szállító kitöltéseként maradna meg; ha egy összeg-eltéréses vagy
  többszámlás pár bizonyíték lenne; ha egy nem NAV-forrású számla adószáma hitelesnek számítana; ha az üres partner-számlaszám bekerülne.
*/
const TAX = "12345678-2-13";
const input = (
  over: {
    debit?: Partial<PairedSupplierDebitInput["debit"]>;
    card?: boolean;
    outcome?: Partial<PairedSupplierDebitInput["outcome"]>;
    document?: Parameters<typeof candidateDocument>[0];
  } = {},
): PairedSupplierDebitInput => ({
  debit: {
    id: "d1",
    counterpartyName: "Szállító Kft.",
    counterpartyAccount: "11773016-11111018",
    ...over.debit,
  },
  card: over.card ?? false,
  outcome: {
    state: "FOUND",
    matchedBy: "RULE",
    amountDifference: undefined,
    documents: [
      candidateDocument({
        id: "doc1",
        supplierTaxNumber: TAX,
        ...over.document,
      }),
    ],
    ...over.outcome,
  },
});

describe("pairedSupplierDebits", () => {
  it("a szabállyal talált, egyértelmű, nem kártyás, névben egyező pár bizonyíték", () => {
    assert.deepEqual(pairedSupplierDebits([input()]), [
      {
        debitId: "d1",
        counterpartyAccount: "11773016-11111018",
        supplierTaxNumber: TAX,
      },
    ]);
  });

  it("az eredeti hiányzik állapot is egyértelmű pár", () => {
    assert.equal(
      pairedSupplierDebits([input({ outcome: { state: "ORIGINAL_MISSING" } })])
        .length,
      1,
    );
  });

  it("a kézi pár kimarad: azt a betöltő a saját táblájából olvassa", () => {
    assert.deepEqual(
      pairedSupplierDebits([input({ outcome: { matchedBy: "MANUAL" } })]),
      [],
    );
  });

  it("a kártyás terhelés kimarad", () => {
    assert.deepEqual(pairedSupplierDebits([input({ card: true })]), []);
  });

  it("a fizetési közvetítő kimarad: a terhelés partnere más, mint a számla szállítója", () => {
    assert.deepEqual(
      pairedSupplierDebits([
        input({
          debit: { counterpartyName: "SimplePay Zrt." },
          document: { id: "doc1", supplierName: "Példa Webshop Kft." },
        }),
      ]),
      [],
    );
  });

  it("az összeg-eltéréses pár kimarad", () => {
    assert.deepEqual(
      pairedSupplierDebits([
        input({
          outcome: {
            amountDifference: {
              amount: new Prisma.Decimal(-500),
              currency: "HUF",
            },
          },
        }),
      ]),
      [],
    );
  });

  it("a több számlás pár kimarad", () => {
    assert.deepEqual(
      pairedSupplierDebits([
        input({
          outcome: {
            documents: [
              candidateDocument({ id: "a", supplierTaxNumber: TAX }),
              candidateDocument({ id: "b", supplierTaxNumber: TAX }),
            ],
          },
        }),
      ]),
      [],
    );
  });

  it("a nem megvan állapotú pár kimarad", () => {
    for (const state of [
      "NOT_MATCHED",
      "NO_INVOICE",
      "DOUBLE_PAID",
      "PDF_MISSING",
    ] as const)
      assert.deepEqual(
        pairedSupplierDebits([input({ outcome: { state } })]),
        [],
        state,
      );
  });

  it("a nem NAV-forrású számla és az adószám nélküli számla kimarad", () => {
    assert.deepEqual(
      pairedSupplierDebits([
        input({ document: { id: "doc1", source: "MAILBOX" } }),
      ]),
      [],
    );
    assert.deepEqual(
      pairedSupplierDebits([
        input({ document: { id: "doc1", supplierTaxNumber: null } }),
      ]),
      [],
    );
  });

  it("az üres partner-számlaszám és az üres partner-név kimarad", () => {
    assert.deepEqual(
      pairedSupplierDebits([input({ debit: { counterpartyAccount: "  " } })]),
      [],
    );
    assert.deepEqual(
      pairedSupplierDebits([input({ debit: { counterpartyAccount: null } })]),
      [],
    );
    assert.deepEqual(
      pairedSupplierDebits([input({ debit: { counterpartyName: null } })]),
      [],
    );
  });
});
