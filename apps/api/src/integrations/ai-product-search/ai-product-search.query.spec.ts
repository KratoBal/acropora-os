import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { everyWord, questionPieces } from "./ai-product-search.query.js";

const beginnings = (query: string) =>
  questionPieces(query).map((piece) => piece.beginnings);

describe("questionPieces", () => {
  it("leaves out the words that ask, with or without accents and punctuation", () => {
    assert.deepEqual(beginnings("Mennyibe kerül az Acropora szárazkő?"), [
      "Acropora:*",
      "szárazkő:*",
    ]);
    assert.deepEqual(beginnings("Szia! Van-e raktaron TUNZE hűtő??"), [
      "TUNZE:*",
      "hűtő:*",
    ]);
  });

  it("splits a hyphen, a dot and a slash, and keeps the typed form beside it for the index's own parser", () => {
    assert.deepEqual(questionPieces("(Mag-Float, 7028.900 350l/h /100g)"), [
      { texts: ["Mag-Float"], beginnings: "Mag:* & Float:*" },
      { texts: ["7028.900"], beginnings: "7028:* & 900:*" },
      { texts: ["350l/h"], beginnings: "350l:* & h:*" },
      { texts: ["/100g", "100g"], beginnings: "100g:*" },
    ]);
  });

  it("a filler word beside a product stays, and does not stop the search", () => {
    assert.deepEqual(beginnings("Mikor lesz megint Tunze hűtő?"), [
      "Mikor:*",
      "lesz:*",
      "megint:*",
      "Tunze:*",
      "hűtő:*",
    ]);
  });

  it("a control character and a mark without a space end a word; a decimal comma does not", () => {
    assert.deepEqual(
      questionPieces("Szia,Tunze\u0000hűtő?Van 0,04").map((p) => p.texts),
      [["Tunze"], ["hűtő"], ["0,04"]],
    );
  });

  it("a word of the shop's services stays required beside others", () => {
    assert.deepEqual(beginnings("Mikor érkezik meg a rendelésem?"), [
      "Mikor:*",
      "érkezik:*",
      "rendelésem:*",
    ]);
  });

  it("a product whose name begins like a service word is still a product", () => {
    for (const query of [
      "Mennyibe kerül a szállítódoboz?",
      "Van szállítótasak?",
      "Mennyi a cserefej?",
      "Mennyi a csomag?",
    ])
      assert.notDeepEqual(questionPieces(query), [], query);
  });

  it("a question about the shop alone asks for no product", () => {
    for (const query of [
      "Van raktáron?",
      "Mennyibe kerül a szállítás?",
      "Mennyi lesz a szállítás?",
      "Mennyibe kerül majd a szállítás?",
      "Hány nap a szállítás?",
      "Mikor lesz meg a rendelésem?",
      "Mennyi az ára?",
      // the endings of the service words (card 9a183cf4)
      "Hány év garancia van?",
      "Mennyi garanciát adtok?",
      "Mennyi a garanciája?",
      "Mennyi a szállítástok?",
      "Mennyi a szállítotok?",
      "Hogyan tudok rendelni?",
      "Meddig lehetséges a visszaküldés?",
      "Mennyi idő a szavatosság?",
      "Mennyi a fizetési idő?",
      " - ",
      "",
    ])
      assert.deepEqual(questionPieces(query), [], query);
  });
});

it("everyWord is the search as it was: each word glued together, nothing left out", () => {
  assert.deepEqual(everyWord("  Van Mag-Float 7028.900 - hűtő? "), [
    "Van",
    "MagFloat",
    "7028900",
    "hűtő",
  ]);
});
