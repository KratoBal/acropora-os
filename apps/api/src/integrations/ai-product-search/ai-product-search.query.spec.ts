import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  asksOnlyAboutServices,
  everyWord,
  onlyAsks,
  piecesFirst,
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

  it("asks for the word without its ending beside the typed one", () => {
    for (const [typed, without] of [
      ["Saltot", "Salt"],
      ["Saltból", "Salt"],
      ["saltbol", "salt"],
      ["Salthoz", "Salt"],
      ["Saltnak", "Salt"],
      ["Tunzéról", "Tunzé"],
      ["Tunzétól", "Tunzé"],
      ["Tunzénál", "Tunzé"],
      ["Tunzéért", "Tunzé"],
      ["Tunzéban", "Tunzé"],
      ["Tunzéra", "Tunzé"],
      ["sóból", "só"],
      // "Salt" itself ends like one; the typed word is there too, so nothing is lost
      ["Salt", "Sal"],
    ] as const)
      assert.deepEqual(
        questionPieces(typed).map(({ texts }) => texts),
        [[typed, without]],
        typed,
      );
    for (const whole of [
      "Reef",
      "Kit",
      "só",
      "ból",
      "Trace",
      "Amtra",
      "Agent",
      "kimért",
    ])
      assert.deepEqual(questionPieces(whole)[0]?.texts, [whole], whole);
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

it("piecesFirst: only when a word that asks was left out or it holds a size, and a product is left", () => {
  assert.deepEqual(
    piecesFirst("Mennyibe kerül a Trace 1?"),
    questionPieces("Trace 1"),
  );
  for (const query of [
    "Trace 1",
    "Mag-Float",
    "Mennyibe kerül a szállítás?",
    "Mennyi az ára?",
    "",
  ])
    assert.deepEqual(piecesFirst(query), [], query);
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

/*
  WHAT TURNS THESE RED: "22 kg" and "22kg" asked for differently; a number without its unit; the last step losing the two words of a size.
*/
describe("a size is one piece", () => {
  const pieces = (query: string) => piecesFirst(query);

  it("the same whichever way it is written", () => {
    for (const same of [
      [
        "Reef Salt 22 kg",
        "Reef Salt 22kg",
        "Reef Salt 22 kg-os",
        "Reef Salt (22 KG)",
        "Reef Salt 22 kilós",
        "Reef Salt 22 kiló",
      ],
      ["AMIN 1000 ml", "AMIN 1000ml", "AMIN 1000 ml-es"],
      ["Schego 350 l/h", "Schego 350l/h", "Schego 350 liter/h"],
      ["só 7,5 kg", "só 7,5kg", "só 7.5 kg"],
    ])
      for (const query of same)
        assert.deepEqual(pieces(query), pieces(same[0]!), query);
    assert.equal(pieces("Reef Salt 22 kg").length, 3);
  });

  it("a number beside something else, and a unit without a number, are words as before", () => {
    for (const query of [
      "Trace 1 bárium",
      "Hydra 32 HD",
      "tengeri só /kg",
      "Radion XR15 G5",
    ])
      assert.deepEqual(pieces(query), [], query);
  });

  it("the last step has the number and the unit apart, as the index may", () => {
    assert.deepEqual(
      questionPieces("Reef Salt 22 kg").map(({ beginnings }) => beginnings),
      ["Reef:*", "Salt:*", "22:*", "kg:*"],
    );
  });

  it("the tank it is for is no size of the product, a tank for sale keeps its size", () => {
    const words = (query: string) =>
      piecesFirst(query).map(({ beginnings }) => beginnings);
    for (const tank of [
      "200 literes akváriumhoz",
      "200l akváriumomba",
      "1 200 l-es tengeri medencémbe",
      "112,5 liter rendszerre",
      "200 literes akvariumhoz",
      "1.200 literes medencebe",
    ])
      assert.deepEqual(words(`szűrő ${tank}`), ["szűrő:*"], tank);
    assert.deepEqual(words("Jó a Hydra 32 200 literes akváriumhoz?"), [
      "Hydra:*",
      "32:*",
    ]);
    for (const kept of [
      "Juwel 200 literes akvárium",
      "szűrő 200 literes akvárium",
    ])
      assert.ok(words(kept).join().includes("200"), kept);
  });

  it("how much of it, and for how much water, is not the product's", () => {
    const words = (query: string) =>
      piecesFirst(query).map(({ beginnings }) => beginnings);
    for (const query of [
      "Hány kiló Reef Salt kell?",
      "hany kilo Reef Salt kell",
      "Hány kg-ot vegyek, Reef Salt?",
      "Hány g Reef Salt kell 1 liter vízhez?",
      "Hány grammot adjak, Reef Salt?",
      "Mennyi Reef Salt-et adjak 200 literre?",
      "Mennyi Reef Salt kell egy 300 literes akváriumhoz?",
      "Mennyi Reef Salt kell 1 000 l-re?",
      "Mennyi Reef Salt kell 100 liter sós vízhez?",
      "Mennyi Reef Salt kell egy 20 literes vízcseréhez?",
      "Mennyi Reef Salt kell literenként, ha 35 g/l a cél?",
      "Mennyi Reef Salt kell a 35 ppt célértékhez?",
      "Mennyi Reef Salt-ot oldjak fel 100 liter ozmózisvízben?",
      "Mennyi Reef Salt-ot kell tenni a vízbe?",
      "Hány literes akváriumhoz jó a Reef Salt?",
      "Hány csepp Reef Salt kell 200 literbe?",
      "Hány liter Reef Salt kell 200 literhez?",
      "Mennyi Reef Salt szükséges 200 literhez?",
      "Hány Reef Salt kell 200 literhez?",
      "Hány kg Reef Salt 200 literhez?",
      "Reef Salt adagja 100 literre?",
      // everyday words for the same (barracuda on #3713)
      "Mennyi Reef Salt-ot öntsek 200 literhez?",
      "Mennyi Reef Salt-ot rakjak bele 200 literhez?",
      "Mennyi Reef Salt-ot vegyek 200 literhez?",
      "Mennyi Reef Salt-ot csepegtessünk 200 literre?",
      "Mennyi Reef Salt megy 200 literhez?",
      "Mennyi Reef Salt menjen 200 literhez?",
      "Mennyi Reef Salt-ra van szükség 200 literhez?",
      "Mennyi Reef Salt-ra van szükségem 200 literhez?",
      "Hány zsák Reef Salt kell 500 literhez?",
      "hany vodor Reef Salt eleg 500 literhez",
      "Hány vödör Reef Salt-ot rendeljek 500 literhez?",
      "Hány teáskanál Reef Salt 200 literhez?",
      "Hány mérőkanál Reef Salt kell?",
    ])
      assert.deepEqual(words(query), ["Reef:*", "Salt:*"], query);
    for (const query of [
      "Mennyit adjak 200 literre?",
      "Hány liter kell?",
      "Mennyit öntsek?",
      "Mennyi megy bele?",
      "Mennyi pénz kell?",
    ])
      assert.equal(onlyAsks(query), true, query);
  });

  it("the size of the pack stays beside the amount, and the litres stay in a question for which one", () => {
    const joined = (query: string) =>
      piecesFirst(query)
        .map(({ beginnings }) => beginnings)
        .join();
    assert.deepEqual(
      piecesFirst("Hány 22 kg-os Reef Salt kell 500 literhez?"),
      piecesFirst("22kg Reef Salt"),
    );
    for (const kept of [
      "Milyen lehabzót adjak 200 literhez?",
      // the price, the size or the kind is asked, not the amount (barracuda on #3713)
      "Mennyi egy lehabzó 200 literhez?",
      "Lehabzó 200 literhez, mennyi az ára?",
      "Mennyi a 200 literhez kell lehabzó ára?",
      "Hány forint egy lehabzó 200 literhez?",
      "Hány forint egy lehabzó, ami 200 literhez kell?",
      "Hány literes lehabzó kell 200 literhez?",
      "Mit adjak a halaknak 200 literbe?",
      "Mennyibe kerül egy lehabzó 200 literhez?",
      "Mennyi a 200 literes hordó?",
      "Mennyi pénz kell egy lehabzóhoz 200 literre?",
      "Mekkora lehabzót adjak 200 literhez?",
    ])
      assert.ok(joined(kept).includes("200"), kept);
    assert.ok(
      !joined("Mennyi ideig elég az AMIN 200 literre?").includes("200"),
    );
    // only a question for an amount loses these words
    assert.ok(joined("Szükséges a 22 kg Reef Salt?").includes("Szükséges"));
    assert.ok(!joined("Adj egy lehabzót 200 literhez!").includes("Adj"));
    // a type name that begins like a unit, and a water product
    assert.ok(joined("Mennyi G6 lámpa kell?").includes("G6"));
    assert.ok(joined("Mennyi cseppentő kell?").includes("cseppentő"));
    assert.ok(joined("Mennyi ozmózis vizet tegyek bele?").includes("vizet"));
  });

  it("the pack is what is asked for when nothing it holds is named right after it", () => {
    for (const query of [
      "Hány zsák kell?",
      "Hány zsák van raktáron?",
      "Hány zsák a készlet?",
      "Hány zsák legyen a szűrőben?",
      "Mennyi zsák kell a szűrőbe?",
      "Mennyi egy zsák Reef Salt?",
    ])
      assert.equal(piecesFirst(query)[0]?.beginnings, "zsák:*", query);
  });

  it("a skimmer is looked for with its litres first and without them last, however it is asked", () => {
    const joined = (pieces: { beginnings: string }[]) =>
      pieces.map(({ beginnings }) => beginnings).join();
    for (const query of [
      "Mennyi egy lehabzó, ami 200 literhez kell?",
      "Mennyi lenne egy lehabzó, ha 200 literhez kell?",
      "Mennyi egy lehabzó, ami elég 200 literhez?",
      "Hány lehabzó kell 200 literhez?",
      "Mennyi lehabzó kell 200 literhez?",
      "Hány darab lehabzó kell 200 literhez?",
    ]) {
      const first = joined(piecesFirst(query)).replace(",ami:*", "");
      assert.ok(first.startsWith("lehabzó") && first.includes("200"), query);
      assert.equal(
        joined(questionPieces(query)).replace(",ami:*", ""),
        first.split(",")[0],
        query,
      );
    }
    // the other devices do not say their litres, and a skimmer's part is no skimmer
    for (const [device, asked] of [
      ["fűtő", "fűtőt"],
      ["hűtő", "akváriumhűtőt"],
      ["szivattyú", "szivattyút"],
      ["pumpa", "pumpát"],
      ["szűrő", "szűrőt"],
      ["lámpa", "UV lámpát"],
      ["világítás", "világítást"],
      ["áramoltató", "áramoltatót"],
      ["sterilizáló", "sterilizálót"],
      ["lehabzópohár", "lehabzópoharat"],
    ])
      for (const query of [
        `Hány ${device} kell 200 literhez?`,
        ...(device === "lehabzópohár"
          ? []
          : [
              `Mekkora ${device} kell 1 200 literhez?`,
              `Milyen ${device} kell 200 l-re?`,
              `Milyen ${asked} ajánlasz 200 literhez?`,
              `Hány wattos ${device} kell 200 literhez?`,
              `Van ${device} 200 literhez?`,
              `Mennyibe kerül egy ${device} 200 literre?`,
            ]),
      ]) {
        const first = joined(piecesFirst(query));
        assert.ok(first && !/\d|watt/.test(first), `${query} ${first}`);
      }
    // what goes into a device is chosen as before, and so is a size that is not of the water
    for (const query of [
      "Milyen szűrőanyag kell 200 literhez?",
      "Milyen fűtő van 200 wattos?",
    ])
      assert.ok(joined(piecesFirst(query)).includes("200"), query);
  });

  it("the price beside the amount does not bring the litres back", () => {
    for (const query of [
      "Mennyi Reef Salt kell 200 literhez és mennyi az ára?",
      "Mennyi Reef Salt kell 200 literre és mennyibe kerül?",
    ])
      assert.deepEqual(
        piecesFirst(query).map(({ beginnings }) => beginnings),
        ["Reef:*", "Salt:*"],
        query,
      );
  });

  it('"adj" asks as a verb, and names a pump otherwise', () => {
    for (const query of [
      "Van Newa ADJ?",
      "van newa adj?",
      "Mennyi az ADJ 1900?",
    ])
      assert.ok(
        piecesFirst(query).some(({ beginnings }) => /^adj:/i.test(beginnings)),
        query,
      );
    for (const query of ["Adj egy AMIN-t!", "Szia! adj még AMIN-t"])
      assert.deepEqual(
        piecesFirst(query).map(({ beginnings }) => beginnings),
        ["AMIN:*"],
        query,
      );
  });

  it("beside a service alone it names no product", () => {
    assert.equal(asksOnlyAboutServices("Mennyi a szállítás 25 kg-ra?"), true);
    assert.equal(asksOnlyAboutServices("25 kg só szállítása?"), false);
  });
});
