import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  asksOnlyAboutServices,
  everyWord,
  onlyAsks,
  piecesBesideAsking,
  questionPieces,
} from "./ai-product-search.query.js";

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
      { texts: ["7028.900", "-7028.900"], beginnings: "7028:* & 900:*" },
      { texts: ["350l/h", "-350l/h"], beginnings: "350l:* & h:*" },
      { texts: ["/100g", "100g"], beginnings: "100g:*" },
    ]);
  });

  it("leaves out the words that ask of the dosing and the use; a name's own word stays", () => {
    for (const query of [
      "Mennyi az AMIN adagolása?",
      "Hogyan kell adagolni az AMIN terméket?",
      "Hogyan adagoljam az AMIN-t?",
      "Mennyit adjak naponta az AMIN-ból?",
      "Hogyan kell használni az AMIN-t?",
      "Mire jó az AMIN?",
    ])
      assert.deepEqual(beginnings(query), ["AMIN:*"], query);
    assert.deepEqual(beginnings("Trident reagens (2 havi adag)"), [
      "Trident:*",
      "reagens:*",
      "2:*",
      "havi:*",
      "adag:*",
    ]);
  });

  it("cuts a typed ending, and keeps the whole for a name that has one", () => {
    assert.deepEqual(
      questionPieces("AMIN-t 250ml-es (12cm)-t 32/64-hez Bio-S"),
      [
        { texts: ["AMIN", "AMIN-t"], beginnings: "AMIN:*" },
        { texts: ["250ml", "250ml-es", "-250ml"], beginnings: "250ml:*" },
        { texts: ["12cm", "12cm)-t", "-12cm"], beginnings: "12cm:*" },
        { texts: ["32/64", "32/64-hez", "-32/64"], beginnings: "32:* & 64:*" },
        { texts: ["Bio-S"], beginnings: "Bio:* & S:*" },
      ],
    );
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
      [["Tunze"], ["hűtő"], ["0,04", "-0,04"]],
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
      "Van személyes átvétel?",
      "Mennyi a szállítási költség?",
      "Van ingyenes szállítás?",
      "Van házhoz szállítás?",
      "Van 2 év garancia?",
      " - ",
      "",
    ])
      assert.deepEqual(questionPieces(query), [], query);
  });
});

it("piecesBesideAsking: only when a word that asks was left out, and a product is left", () => {
  assert.deepEqual(
    piecesBesideAsking("Mennyibe kerül a Trace 1?"),
    questionPieces("Trace 1"),
  );
  for (const query of [
    "Trace 1",
    "Mag-Float",
    "Mennyibe kerül a szállítás?",
    "Mennyi az ára?",
    "",
  ])
    assert.deepEqual(piecesBesideAsking(query), [], query);
});

it("onlyAsks: every word asks, and nothing is left to look for", () => {
  for (const query of [
    "Mennyi az ára?",
    "Mennyibe kerül?",
    "És mennyi az adagolása?",
    "Hogyan adagoljam?",
    "Mire jó?",
    "Van raktáron?",
  ])
    assert.equal(onlyAsks(query), true, query);
  for (const query of [
    "Mennyi az AMIN ára?",
    "20",
    "Van 20?",
    "Mikor?",
    " - ",
    "",
  ])
    assert.equal(onlyAsks(query), false, query);
});

it("asksOnlyAboutServices: a service is named, and nothing that may be a product", () => {
  for (const query of [
    "Van személyes átvétel?",
    "Átvehetem személyesen?",
    "Mennyi a szállítási díj?",
    "Van garancia?",
    "Van 2 év garancia?",
  ])
    assert.equal(asksOnlyAboutServices(query), true, query);
  for (const query of [
    // no service is named: the first step runs as before, whatever the words are
    "Van raktáron?",
    "személyes",
    "20",
    "",
    // a product, or a type number, beside the service
    "Van személyes átvétel a Tunze hűtőre?",
    "Van garancia a 6045 típusra?",
    "6045 garancia",
    "Van szállítódoboz?",
    "Van ingyenes csomag?",
  ])
    assert.equal(asksOnlyAboutServices(query), false, query);
});

it("a short number is still searched for when no service is named", () => {
  assert.notDeepEqual(questionPieces("Van 20?"), []);
});

it("everyWord is the search as it was: each word glued together, nothing left out", () => {
  assert.deepEqual(everyWord("  Van Mag-Float 7028.900 - hűtő? "), [
    "Van",
    "MagFloat",
    "7028900",
    "hűtő",
  ]);
});
