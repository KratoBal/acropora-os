import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { externalWhere, listWhere } from "./billing-document-list.js";
import {
  MAX_SELECTED_PREFIXES,
  numberPrefixFacets,
  numberPrefixOf,
  numberPrefixWhere,
  parseNumberPrefixes,
} from "./billing-number-prefix.js";

/*
  A SZÁMLASZÁM ELŐTAGJA (Luca, 2026-12-16): az Acrobot által mért számok: ACRW 551, E-CRPR 25, CRPR 19, D-CRPR 3. MI PIROSÍT: ha az `E-CRPR` előtagja
  `E`-nek számít (a kötőjeles előtag kettéesik); ha az évszám az előtag része; ha a `CRPR` kiválasztása az `E-CRPR` / `D-CRPR` számokat is hozza (vagy egy
  `CRPRX-` számot); ha az `E` kiválasztása az `E-CRPR`-t hozza; ha a saját számla feed-ikre kétszer számít a választékban; ha egy érvénytelen kérés
  előtag (SQL-minta, szóköz, szám) átmegy; ha a szűrő nélkül a lista szűkülne.
*/

/** A Prisma `startsWith` + `mode: insensitive` + `AND/OR/NOT` kiértékelése egy szövegen: így a szűrő JELENTÉSÉT mérjük, nem az alakját. */
type Node = Record<string, unknown>;
function matches(where: Node, value: string | null): boolean {
  if ("OR" in where)
    return (where.OR as Node[]).some((node) => matches(node, value));
  if ("AND" in where)
    return (where.AND as Node[]).every((node) => matches(node, value));
  if ("NOT" in where) return !matches(where.NOT as Node, value);
  const field = Object.values(where)[0] as { startsWith: string };
  return (
    value !== null &&
    value.toUpperCase().startsWith(field.startsWith.toUpperCase())
  );
}

const NUMBERS = [
  "ACRW-2026/00515",
  "ACRW-2026/00516",
  "E-CRPR-2026-7",
  "E-CRPR-2026-8",
  "CRPR-2026-3",
  "D-CRPR-2026-1",
  "CRPRX-2026-1",
  "EINV-2026-5",
  "E-2026-1",
  "TESZT-2026-0F8D40B6",
];
const KNOWN = numberPrefixFacets(NUMBERS, []).map((f) => f.prefix);

const pick = (selected: string[], field = "invoiceNumber") => {
  const where = numberPrefixWhere<Node>(
    field as "invoiceNumber",
    selected,
    KNOWN,
  );
  return NUMBERS.filter((n) => matches(where as Node, n));
};

describe("a számlaszám előtagja", () => {
  it("a szám elején álló betűcsoport, kötőjellel kapcsolt betűcsoportokkal, az évszám nélkül", () => {
    assert.equal(numberPrefixOf("ACRW-2026/00515"), "ACRW");
    assert.equal(numberPrefixOf("E-CRPR-2026-7"), "E-CRPR");
    assert.equal(numberPrefixOf("D-CRPR-2026-1"), "D-CRPR");
    assert.equal(numberPrefixOf("crpr-2026-3"), "CRPR");
    assert.equal(numberPrefixOf("2026/01212920"), null);
    assert.equal(numberPrefixOf(null), null);
    assert.equal(numberPrefixOf(""), null);
  });

  it("a kérés előtagjai: nagybetűsítve, egyszer, érvénytelen alak nélkül, korlátozott számban", () => {
    assert.deepEqual(parseNumberPrefixes("acrw, E-CRPR,acrw"), [
      "ACRW",
      "E-CRPR",
    ]);
    assert.deepEqual(parseNumberPrefixes("ACRW,%,1-2,E--X,;DROP"), ["ACRW"]);
    assert.deepEqual(parseNumberPrefixes(undefined), []);
    assert.deepEqual(parseNumberPrefixes(""), []);
    const many = Array.from({ length: 40 }, (_, i) => `AB${"C".repeat(i)}`);
    assert.equal(
      parseNumberPrefixes(many.join(",")).length,
      MAX_SELECTED_PREFIXES,
    );
  });

  it("a választék: előtagok és darabszám, ábécében; a saját számla feed-ikre egyszer számít", () => {
    assert.deepEqual(
      numberPrefixFacets(
        ["ACRW-2026/1", "E-CRPR-2026-7", null],
        // ACRW-2026/1 a feedben is megvan (iker), E-CRPR-2026-9 csak ott
        ["ACRW-2026/1", "EINV-2026-5", "E-CRPR-2026-9", null],
      ),
      [
        { prefix: "ACRW", count: 1 },
        { prefix: "E-CRPR", count: 2 },
        { prefix: "EINV", count: 1 },
      ],
    );
  });
});

describe("a szűrő jelentése (a számokon kiértékelve)", () => {
  it("a CRPR csak a CRPR-t hozza, sem az E-CRPR-t, sem a D-CRPR-t, sem a CRPRX-et", () => {
    assert.deepEqual(pick(["CRPR"]), ["CRPR-2026-3"]);
  });

  it("az E csak az E- számokat hozza, az E-CRPR-t és az EINV-t nem", () => {
    assert.deepEqual(pick(["E"]), ["E-2026-1"]);
  });

  it("több előtag együtt: a találatok uniója, a hosszabb előtag is választható", () => {
    assert.deepEqual(pick(["ACRW", "E-CRPR"]), [
      "ACRW-2026/00515",
      "ACRW-2026/00516",
      "E-CRPR-2026-7",
      "E-CRPR-2026-8",
    ]);
    // ha az E és az E-CRPR is választott, az E-CRPR számai nem esnek ki a hosszabb-kizárás miatt
    assert.deepEqual(pick(["E", "E-CRPR"]), [
      "E-CRPR-2026-7",
      "E-CRPR-2026-8",
      "E-2026-1",
    ]);
  });

  it("a kis- és nagybetű mindegy, és a külső számokra (documentNumber) ugyanaz áll", () => {
    assert.deepEqual(pick(["crpr"]), ["CRPR-2026-3"]);
    assert.deepEqual(pick(["EINV"], "documentNumber"), ["EINV-2026-5"]);
  });

  it("a szám nélküli sor (vázlat) nem jön előtag-szűrővel", () => {
    const where = numberPrefixWhere<Node>("invoiceNumber", ["ACRW"], KNOWN);
    assert.equal(matches(where as Node, null), false);
  });
});

describe("a lista szűrői", () => {
  it("előtag nélkül a szűrő nem változik, előtaggal a saját és a külső sorokra is rákerül", () => {
    const without = listWhere({});
    assert.equal((without.AND as unknown[]).length, 1);
    const own = listWhere({ numberPrefix: "ACRW,E-CRPR" }, KNOWN);
    assert.equal((own.AND as unknown[]).length, 2);
    assert.equal(externalWhere({})?.AND, undefined);
    const external = externalWhere({ numberPrefix: "ACRW" }, [], KNOWN);
    assert.ok(external?.AND);
    // érvénytelen előtag (csak ez): nincs szűrő, nem 500 és nem minta
    assert.equal(
      (listWhere({ numberPrefix: "%" }, KNOWN).AND as unknown[]).length,
      1,
    );
  });
});
