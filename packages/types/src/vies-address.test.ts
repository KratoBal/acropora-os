import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  navFill,
  normalizeEuTaxNumber,
  splitViesAddress,
  viesCountry,
  viesFill,
} from "./vies-address.js";

/** The answers measured on stage (exchange/vies/vies-nyers-stage-2026-10-07.json). */
describe("a VIES-cím mezőkre bontva", () => {
  it("NL: a kitöltött házszám nullái nélkül, az irányítószám és a város külön", () => {
    assert.deepEqual(splitViesAddress("VOLDERSGRACHT 00001\n2611ET DELFT"), {
      addressLine1: "VOLDERSGRACHT 1",
      postalCode: "2611ET",
      city: "DELFT",
    });
    assert.equal(
      splitViesAddress("WEENA 00664\n3012CN ROTTERDAM").addressLine1,
      "WEENA 664",
    );
  });

  it("AT: az irányítószám ország-előtagja leválik", () => {
    assert.deepEqual(splitViesAddress("Europastraße 3\nAT-5020 Salzburg"), {
      addressLine1: "Europastraße 3",
      postalCode: "5020",
      city: "Salzburg",
    });
  });

  it("CZ: a középső sor (városrész) az utcához tartozik, a dupla szóköz egy lesz", () => {
    assert.deepEqual(
      splitViesAddress(
        "tř. Václava Klementa 869\nMLADÁ BOLESLAV II\n293 01  MLADÁ BOLESLAV 1",
      ),
      {
        addressLine1: "tř. Václava Klementa 869, MLADÁ BOLESLAV II",
        postalCode: "293 01",
        city: "MLADÁ BOLESLAV 1",
      },
    );
  });

  it("IE: egysoros cím, irányítószám nélkül: egészben az utcába, kitalált város nélkül", () => {
    assert.deepEqual(
      splitViesAddress("3RD FLOOR, GORDON HOUSE, BARROW STREET, DUBLIN 4"),
      {
        addressLine1: "3RD FLOOR, GORDON HOUSE, BARROW STREET, DUBLIN 4",
        postalCode: "",
        city: "",
      },
    );
  });

  it("LU, PL, PT: az egybetűs előtag és a kötőjeles irányítószámok", () => {
    assert.deepEqual(splitViesAddress("RUE DE LA GARE 1\nL-1611 LUXEMBOURG"), {
      addressLine1: "RUE DE LA GARE 1",
      postalCode: "1611",
      city: "LUXEMBOURG",
    });
    assert.equal(
      splitViesAddress("UL. PROSTA 20\n00-850 WARSZAWA").postalCode,
      "00-850",
    );
    assert.deepEqual(splitViesAddress("AV. DA LIBERDADE 10\n1250-147 LISBOA"), {
      addressLine1: "AV. DA LIBERDADE 10",
      postalCode: "1250-147",
      city: "LISBOA",
    });
  });

  it("az ország a VIES-előtagból, Görögország EL helyett GR", () => {
    assert.equal(viesCountry("NL810433941B01"), "NL");
    assert.equal(viesCountry("EL123456789"), "GR");
    assert.equal(viesCountry("123"), null);
  });
});

describe("a VIES-kitöltés soha nem ír felül kérdés nélkül", () => {
  const answer = {
    name: "COOLBLUE B.V.",
    address: "WEENA 00664\n3012CN ROTTERDAM",
    taxNumber: "NL810433941B01",
  };

  it("az üres mezőket kitölti", () => {
    const { fill, conflicts } = viesFill(
      { name: "", country: "", addressLine1: "", postalCode: "", city: "" },
      answer,
    );
    assert.deepEqual(fill, {
      name: "COOLBLUE B.V.",
      country: "NL",
      addressLine1: "WEENA 664",
      postalCode: "3012CN",
      city: "ROTTERDAM",
    });
    assert.deepEqual(conflicts, []);
  });

  it("a beírt, eltérő értéket ütközésnek adja, nem írja felül; az egyezőt békén hagyja", () => {
    const { fill, conflicts } = viesFill(
      { name: "Coolblue", country: "NL", city: "rotterdam", postalCode: "" },
      answer,
    );
    assert.deepEqual(fill, { postalCode: "3012CN" });
    assert.deepEqual(conflicts, [
      { field: "name", current: "Coolblue", vies: "COOLBLUE B.V." },
    ]);
  });

  it("a belső dupla szóköz nem eltérés", () => {
    const { conflicts } = viesFill({ name: "COOLBLUE  B.V." }, answer);
    assert.deepEqual(conflicts, []);
  });

  it("olyan mezőt, ami az űrlapon nincs, nem javasol", () => {
    const { fill } = viesFill({ name: "" }, answer);
    assert.deepEqual(fill, { name: "COOLBLUE B.V." });
  });
});

describe("a közösségi adószám tárolt alakja", () => {
  it("országkód és szám, nagybetűvel, elválasztók nélkül; más alak null", () => {
    assert.deepEqual(
      [
        normalizeEuTaxNumber("sk 2020-123.456"),
        normalizeEuTaxNumber("ATU12345678"),
        normalizeEuTaxNumber("12345678"),
        normalizeEuTaxNumber("S"),
        normalizeEuTaxNumber(""),
      ],
      ["SK2020123456", "ATU12345678", null, null, null],
      "TAX-EU-NORMALIZE",
    );
  });
});

describe("a NAV-válasz mezőkre", () => {
  const answer = {
    name: "Aqua Kft.",
    address: { postalCode: "1138", city: "Budapest", line1: "Váci út 117." },
  };
  const empty = { name: "", addressLine1: "", postalCode: "", city: "" };

  it("üres mezőbe kitölt, országot nem javasol", () => {
    assert.deepEqual(navFill(empty, answer), {
      fill: {
        name: "Aqua Kft.",
        addressLine1: "Váci út 117.",
        postalCode: "1138",
        city: "Budapest",
      },
      conflicts: [],
    });
  });

  it("az azonos érték (kisbetű, szóköz eltérés) nem eltérés, a más érték az, és nem kerül a kitöltésbe", () => {
    const r = navFill(
      {
        name: "  aqua   kft. ",
        addressLine1: "",
        postalCode: "1139",
        city: "",
      },
      answer,
    );
    assert.deepEqual(r.fill, {
      addressLine1: "Váci út 117.",
      city: "Budapest",
    });
    assert.deepEqual(r.conflicts, [
      { field: "postalCode", current: "1139", vies: "1138" },
    ]);
  });

  it("cím nélküli válasznál csak a név, és a hiányzó mezőt nem találja ki", () => {
    assert.deepEqual(navFill(empty, { name: "Aqua Kft.", address: null }), {
      fill: { name: "Aqua Kft." },
      conflicts: [],
    });
  });

  it("a mezőt, amit az űrlap nem ad át, nem javasolja", () => {
    assert.deepEqual(navFill({ name: "" }, answer).fill, { name: "Aqua Kft." });
  });
});
