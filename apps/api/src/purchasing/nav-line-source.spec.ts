import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  NO_NAV_LINE_SOURCE,
  navLineSource,
  navLineVatRate,
  navSourceLines,
  pairExistingLines,
} from "./nav-line-source.js";

describe("navSourceLines: a tárolt NAV adat sorai", () => {
  it("a parser alakja: sorszám és szöveg", () => {
    assert.deepEqual(
      navSourceLines({
        supplierName: "X",
        lines: [
          { lineNumber: 1, description: "Só", quantity: "1" },
          { lineNumber: 2, description: "Pumpa" },
        ],
      }),
      [
        { lineNumber: 1, description: "Só", vatRatePercent: null },
        { lineNumber: 2, description: "Pumpa", vatRatePercent: null },
      ],
    );
  });

  it("nincs adat vagy más alak: null", () => {
    for (const ertek of [null, undefined, "x", 5, {}, { lines: "x" }])
      assert.equal(navSourceLines(ertek), null, JSON.stringify(ertek));
  });

  it("szöveg nélküli elem kimarad; rossz sorszám null-ra vált, de a szöveg marad", () => {
    assert.deepEqual(
      navSourceLines({
        lines: [
          { lineNumber: 1 },
          { lineNumber: 2, description: "" },
          null,
          { lineNumber: 1.5, description: "tört" },
          { lineNumber: 0, description: "nulla" },
          { lineNumber: "3", description: "szöveges szám" },
          { lineNumber: 2_147_483_648, description: "túl nagy" },
          { lineNumber: 2_147_483_647, description: "legnagyobb" },
        ],
      }),
      [
        { lineNumber: null, description: "tört", vatRatePercent: null },
        { lineNumber: null, description: "nulla", vatRatePercent: null },
        {
          lineNumber: null,
          description: "szöveges szám",
          vatRatePercent: null,
        },
        { lineNumber: null, description: "túl nagy", vatRatePercent: null },
        {
          lineNumber: 2_147_483_647,
          description: "legnagyobb",
          vatRatePercent: null,
        },
      ],
    );
  });
});

describe("navLineSource: egy új sor forrása", () => {
  const SOROK = [
    { lineNumber: 1, description: "Só", vatRatePercent: 27 },
    { lineNumber: 2, description: "Pumpa A", vatRatePercent: 27 },
    { lineNumber: 2, description: "Pumpa B", vatRatePercent: 5 },
    { lineNumber: null, description: "rossz", vatRatePercent: 27 },
  ];

  it("pontosan egy egyező sorszám: a NAV szövege", () => {
    assert.deepEqual(navLineSource(SOROK, 1), {
      navLineNumber: 1,
      navLineDescription: "Só",
    });
  });

  it("nincs ilyen, kétszer áll, nincs sorszám vagy nincs NAV adat: mindkettő null", () => {
    assert.deepEqual(navLineSource(SOROK, 9), NO_NAV_LINE_SOURCE);
    assert.deepEqual(navLineSource(SOROK, 2), NO_NAV_LINE_SOURCE);
    assert.deepEqual(navLineSource(SOROK, undefined), NO_NAV_LINE_SOURCE);
    assert.deepEqual(navLineSource(null, 1), NO_NAV_LINE_SOURCE);
  });

  /**
   * A `null` NEM KERESHETŐ ÉRTÉK. A DTO `@IsOptional` kapuja átengedi, és a
   * fenti `SOROK`-ban pontosan egy `null` sorszámú tétel áll: egy egyenlőség
   * alapú keresés azt forrásnak adná ki ("rossz" szöveggel).
   */
  it("a null sorszám nem párosul egy null sorszámú NAV-tétellel", () => {
    assert.deepEqual(navLineSource(SOROK, null), NO_NAV_LINE_SOURCE);
  });
});

describe("pairExistingLines: a meglévő sorok visszatöltése", () => {
  const sor = (
    id: string,
    sourceDescription: string | null,
    navLineNumber: number | null = null,
  ) => ({ id, sourceDescription, navLineNumber });

  it("csak a pontos, mindkét oldalon egyszer álló szöveg párosul", () => {
    const eredmeny = pairExistingLines(
      [
        sor("a", "Reef Salt 20kg"),
        sor("b", "reef salt 20kg"),
        sor("c", "Pumpa"),
        sor("d", "Pumpa"),
        sor("e", "Szűrő"),
        sor("f", null),
        sor("g", ""),
        sor("h", "Kézi tétel"),
        sor("i", "Lámpa", 7),
        sor("j", "Rossz sorszám"),
      ],
      [
        { lineNumber: 1, description: "Reef Salt 20kg" },
        { lineNumber: 2, description: "Pumpa" },
        { lineNumber: 3, description: "Szűrő" },
        { lineNumber: 4, description: "Szűrő" },
        { lineNumber: 5, description: "Lámpa" },
        { lineNumber: null, description: "Rossz sorszám" },
      ],
    );
    assert.deepEqual(eredmeny.pairs, [
      { id: "a", navLineNumber: 1, navLineDescription: "Reef Salt 20kg" },
    ]);
    assert.deepEqual(eredmeny.skipped, {
      alreadySet: 1,
      noText: 2,
      noMatch: 2,
      ambiguous: 3,
      invalidLineNumber: 1,
    });
  });

  it("minden sor pontosan egy helyre kerül: párba vagy egy okhoz", () => {
    const sorok = [
      sor("a", "x"),
      sor("b", "y"),
      sor("c", "y"),
      sor("d", null),
      sor("e", "z", 1),
    ];
    const { pairs, skipped } = pairExistingLines(sorok, [
      { lineNumber: 1, description: "x" },
      { lineNumber: 2, description: "y" },
    ]);
    const osszes =
      pairs.length + Object.values(skipped).reduce((a, b) => a + b, 0);
    assert.equal(osszes, sorok.length);
  });
});

/*
  A NAV-SOR ÁFA-KULCSA (kártya f95615b5). MI PIROSÍT: ha a parser törtből szorzott szövege („7.000000000000001”) nem két
  tizedesre kerekítve jön; ha egy kulcs nélküli (mentes, fordított adózású) sor kulcsot kap; ha egy nem egyértelmű sorszám
  (két egyező sor) kulcsot ad.
*/
describe("navLineVatRate: a NAV-sor ÁFA-kulcsa", () => {
  const sorok = navSourceLines({
    lines: [
      { lineNumber: 1, description: "Só", vatRatePercent: "27" },
      {
        lineNumber: 2,
        description: "Könyv",
        vatRatePercent: "7.000000000000001",
      },
      { lineNumber: 3, description: "Mentes tétel" },
      { lineNumber: 4, description: "Rossz", vatRatePercent: "x" },
      { lineNumber: 5, description: "Kettő", vatRatePercent: "27" },
      { lineNumber: 5, description: "Kettő", vatRatePercent: "5" },
    ],
  });

  it("the line's own rate, rounded to two decimals; none where the NAV line has none", () => {
    assert.equal(navLineVatRate(sorok, 1), 27);
    assert.equal(navLineVatRate(sorok, 2), 7);
    assert.equal(navLineVatRate(sorok, 3), null);
    assert.equal(navLineVatRate(sorok, 4), null);
  });

  it("CONTROL: an ambiguous, missing or unknown line number gives no rate", () => {
    assert.equal(navLineVatRate(sorok, 5), null);
    assert.equal(navLineVatRate(sorok, 9), null);
    assert.equal(navLineVatRate(sorok, null), null);
    assert.equal(navLineVatRate(null, 1), null);
  });
});
