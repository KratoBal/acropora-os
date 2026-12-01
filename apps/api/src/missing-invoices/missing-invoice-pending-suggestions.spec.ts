import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  pendingSuggestionsFor,
  type PendingSuggestionDocument,
} from "./missing-invoice-pending-suggestions.js";

/*
  A JAVASOLT SZÁMLÁK KÖZÖTT VÁRÓ DOKUMENTUM JELZÉSE (kártya 3e166786, J1). Az eset: Aquarioom, terhelés 2026-11-27, 379 312 Ft (eredetiben
  1010,96 EUR), a számla 11-30-án érkezett contact@aquarioom.com-ról, és UNASSIGNED-ként várt. MI PIROSÍT: ha az eredeti devizaösszeg nem
  számít; ha az összeg nem fillérre vagy nem a pénznemmel együtt egyezik; ha egy jóváhagyott (null állapotú) dokumentum is jelzést ad; ha az
  időablak nem áll; ha a feladó-jel a partner első jellemző szava helyett bármilyen szóra elsülne; ha a sorrend nem az összeg-egyezést teszi előre.
*/
const ITEM = {
  bookingDate: "2026-11-27",
  partner: "AQUARIOOM S.L.",
  amount: "379312",
  currency: "HUF",
  original: { amount: "1010.96", currency: "EUR" },
};
const doc = (
  over: Partial<PendingSuggestionDocument> = {},
): PendingSuggestionDocument => ({
  id: "cmx2ytzb528t8qt079xa91d1f",
  reviewState: "UNASSIGNED",
  fileName: "FA00009368.pdf",
  sender: "Aquarioom <contact@aquarioom.com>",
  receivedAt: new Date("2026-11-30T07:46:00Z"),
  createdAt: new Date("2026-11-30T08:00:00Z"),
  textReading: { gross: "1010.96", currency: "EUR" },
  ...over,
});

describe("pendingSuggestionsFor", () => {
  it("the Aquarioom case: the EUR invoice matches the debit's original amount, and is shown with where it waits", () => {
    assert.deepEqual(pendingSuggestionsFor(ITEM, [doc()]), [
      {
        documentId: "cmx2ytzb528t8qt079xa91d1f",
        state: "UNASSIGNED",
        fileName: "FA00009368.pdf",
        sender: "Aquarioom <contact@aquarioom.com>",
        receivedAt: "2026-11-30T07:46:00.000Z",
        gross: "1010.96",
        currency: "EUR",
        match: "AMOUNT",
      },
    ]);
  });

  it("without a read amount the sender alone shows it: the partner's first distinctive word stands in the sender's domain", () => {
    const [hint] = pendingSuggestionsFor(ITEM, [doc({ textReading: {} })]);
    assert.equal(hint?.match, "SENDER");
  });

  it("CONTROL: another amount from an unrelated sender is no hint; the amount must agree to the cent AND in its currency", () => {
    const other = { sender: "Számlázó <szamla@masik.hu>" };
    for (const textReading of [
      { gross: "1010.95", currency: "EUR" },
      { gross: "1010.96", currency: "USD" },
      { gross: "1010.96" },
      { gross: "0", currency: "EUR" },
    ])
      assert.deepEqual(
        pendingSuggestionsFor(ITEM, [doc({ ...other, textReading })]),
        [],
        JSON.stringify(textReading),
      );
    assert.equal(
      pendingSuggestionsFor(ITEM, [
        doc({ ...other, textReading: { gross: "379312", currency: "HUF" } }),
      ])[0]?.match,
      "AMOUNT",
    );
  });

  it("CONTROL: an approved document (no review state) or one outside the window is no hint", () => {
    assert.deepEqual(
      pendingSuggestionsFor(ITEM, [doc({ reviewState: null })]),
      [],
    );
    assert.deepEqual(
      pendingSuggestionsFor(ITEM, [
        doc({ receivedAt: new Date("2027-02-01T00:00:00Z") }),
      ]),
      [],
    );
    assert.equal(
      pendingSuggestionsFor(ITEM, [doc({ reviewState: "SUGGESTED" })])[0]
        ?.state,
      "SUGGESTED",
    );
  });

  it("CONTROL: a generic word of the partner name does not make a sender match (S.L., Kft, Zrt are not signs)", () => {
    assert.deepEqual(
      pendingSuggestionsFor({ ...ITEM, partner: "Korall Trade Kft." }, [
        doc({ sender: "x <x@korallshop.hu>", textReading: {} }),
      ]).length,
      1,
    );
    assert.deepEqual(
      pendingSuggestionsFor({ ...ITEM, partner: "Kft." }, [
        doc({ sender: "x <x@kft.hu>", textReading: {} }),
      ]),
      [],
    );
  });

  it("the amount match comes first, then the nearer day; at most three", () => {
    const hints = pendingSuggestionsFor(ITEM, [
      doc({
        id: "s-far",
        textReading: {},
        receivedAt: new Date("2026-12-20T00:00:00Z"),
      }),
      doc({
        id: "s-near",
        textReading: {},
        receivedAt: new Date("2026-11-28T00:00:00Z"),
      }),
      doc({ id: "a" }),
      doc({
        id: "s-mid",
        textReading: {},
        receivedAt: new Date("2026-12-05T00:00:00Z"),
      }),
    ]);
    assert.deepEqual(
      hints.map((h) => h.documentId),
      ["a", "s-near", "s-mid"],
    );
  });
});
