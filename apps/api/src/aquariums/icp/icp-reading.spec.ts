import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FAUNAMARIN_ICP_LINES } from "../../testing/faunamarin-icp-lines.fixture.js";
import { normalizeIcpUnit } from "./icp-lab-adapter.js";
import { readIcpLines } from "./icp-reading.js";

const TODAY = "2026-12-11";

const read = (lines: readonly string[] = FAUNAMARIN_ICP_LINES) =>
  readIcpLines(lines, { today: TODAY });
const failure = (lines: readonly string[]) => {
  const outcome = read(lines);
  return outcome.ok ? "OK" : outcome.failure;
};
const replace = (from: string | RegExp, to: string) =>
  FAUNAMARIN_ICP_LINES.map((line) => line.replace(from, to));
const report = () => {
  const outcome = read();
  assert.equal(outcome.ok, true);
  return outcome.ok ? outcome.report : (undefined as never);
};
const one = (code: string, kind: "TANK" | "RO_WATER" = "TANK") =>
  report().results.find((r) => r.elementCode === code && r.sampleKind === kind);

/*
  THE FAUNA MARIN ICP READER (task os-icp-faunamarin, slice 1), on a SYNTHETIC report with the real one's structure. MI PIROSÍT: a
  jelentés azonosítója a mintaszám az elemzésszám helyett; a dátum nap-hó olvasata; a relatív és arány-táblák sorai a tank értékei
  helyett kerülnek be (ugyanaz az elemnév, más szám); az ozmózisvíz a tankba keveredik; egy n.d. sor nullát kap; a mg/l és µg/l
  felcserélődik; a tizedesjel-csúszás a jelentésbe kerül; egy félig olvasott jelentés is megíródik.
*/
describe("readIcpLines on a Fauna Marin report", () => {
  it("reads the identity: the ANALYSIS number is the report, the sample number is kept apart, the dates are month-day-year", () => {
    const r = report();
    assert.deepEqual(
      [
        r.laboratoryCode,
        r.reportNumber,
        r.sampleNumber,
        r.sampledAt,
        r.arrivedAt,
      ],
      ["FAUNAMARIN", "341777", "21600777", "2026-11-02", "2026-11-06"],
    );
  });

  it("reads a value with its laboratory range: lower, target (the middle number), upper, and not the previous measurement", () => {
    assert.deepEqual(
      [
        one("Na")!.value,
        one("Na")!.minimum,
        one("Na")!.target,
        one("Na")!.maximum,
        one("Na")!.unit,
      ],
      ["10874", "9500", "10700", "11500", "mg/l"],
    );
    // the decimal COMMA becomes a point
    assert.deepEqual(
      [
        one("Sr")!.value,
        one("Sr")!.minimum,
        one("Sr")!.target,
        one("Sr")!.maximum,
      ],
      ["7.41", "6.5", "8.0", "9.0"],
    );
  });

  it("reads the ranges by their count: lower+upper, upper only, and the dash-separated target", () => {
    assert.deepEqual(
      [one("Si")!.minimum, one("Si")!.target, one("Si")!.maximum],
      ["0.1", null, "0.2"],
    );
    // "n.d. | n.d. | - | max. | 1,9": not detected, an upper limit only
    assert.deepEqual(
      [one("Co")!.notDetected, one("Co")!.minimum, one("Co")!.maximum],
      [true, null, "1.9"],
    );
    // "n.d. | n.d.": nothing but the value
    assert.deepEqual(
      [one("As")!.notDetected, one("As")!.minimum, one("As")!.maximum],
      [true, null, null],
    );
    // a lower limit of "n.d." is no limit, not a zero
    assert.deepEqual(
      [one("NO2")!.value, one("NO2")!.minimum, one("NO2")!.maximum],
      ["0.03", null, "0.15"],
    );
  });

  it("a not-detected row has NO value (never a zero), and a detected row always has one", () => {
    for (const r of report().results) {
      assert.equal(
        r.notDetected,
        r.value === null,
        `${r.sampleKind} ${r.elementCode}`,
      );
      if (r.value !== null) assert.notEqual(Number(r.value), Number.NaN);
    }
    assert.equal(one("Co")!.value, null);
  });

  it("reads the split ion rows (the subscript is a cell of its own) under their own codes", () => {
    assert.deepEqual(
      [
        one("SO4")!.value,
        one("NO3")!.value,
        one("NO2")!.value,
        one("PO4_TOTAL")!.value,
        one("PO4_ORTHO")!.value,
        one("SIO2")!.value,
      ],
      ["2610", "2.4", "0.03", "0.095", "0.061", "0.3"],
    );
    // the subscript digit is not the value, and a bromine row with a parenthesis cell still finds its symbol
    assert.deepEqual(
      [one("Br")!.value, one("I")!.value, one("P")!.value],
      ["66", "0.061", "0.031"],
    );
  });

  it("reads the basic values with their own units, and not the reference temperature, the density, the alkalinity or the pH 4.3 line", () => {
    assert.deepEqual(
      ["CONDUCTIVITY", "SALINITY", "PH", "KH"].map((c) => [
        c,
        one(c)!.value,
        one(c)!.unit,
      ]),
      [
        ["CONDUCTIVITY", "53.1", "mS/cm"],
        ["SALINITY", "35.2", "psu"],
        ["PH", "8.19", ""],
        ["KH", "7.4", "°dKH"],
      ],
    );
    assert.equal(one("DENSITY"), undefined);
  });

  it("takes the unit from the table title: mg/l for the main elements, µg/l for the trace elements", () => {
    assert.deepEqual(
      [one("Mg")!.unit, one("Zn")!.unit, one("Al")!.unit, one("Ba")!.unit],
      ["mg/l", "µg/l", "µg/l", "µg/l"],
    );
  });

  it("NEVER reads the relative-values and ratio tables: they repeat the element names with other numbers", () => {
    const tank = report().results.filter((r) => r.sampleKind === "TANK");
    assert.equal(one("Na")!.value, "10874"); // the relative table says 9999
    assert.equal(one("Mg")!.value, "1296"); // ... and 40,6
    assert.equal(tank.filter((r) => r.elementCode === "Mg").length, 1);
    assert.equal(one("KH")!.value, "7.4"); // the relative table's KH row says 1,02
    assert.equal(
      tank.some((r) => r.value === "39.3" || r.value === "3.15"),
      false,
    );
  });

  it("reads the reverse-osmosis water as its own sample kind, with the unit change inside its table", () => {
    const ro = report().results.filter((r) => r.sampleKind === "RO_WATER");
    assert.deepEqual(
      ro.map((r) => [r.elementCode, r.value, r.unit]),
      [
        ["B", null, "mg/l"],
        ["Ca", null, "mg/l"],
        ["Na", "1.9", "mg/l"],
        ["PO4_TOTAL", "0.03", "mg/l"],
        ["Si", "0.18", "mg/l"],
        ["Ba", "1.1", "µg/l"],
        ["Pb", null, "µg/l"],
      ],
    );
    // the tank's sodium is still the tank's
    assert.equal(one("Na")!.value, "10874");
  });

  it("does not read the dosing page", () => {
    assert.equal(
      report().results.some((r) => r.elementCode === "Elementals"),
      false,
    );
  });

  it("is a pure read of the lines: the same lines give the same report", () => {
    assert.deepEqual(report(), report());
  });
});

/*
  A ROW WITH THE PREVIOUS MEASUREMENT (barracuda, review of #3423). The limits come from the dashes and the "max." marker, never from how
  many numbers a row has: a previous measurement after the upper limit is dropped, never taken for a limit. MI PIROSÍT: ha az előző
  mérés a felső határ helyére (vagy a cél helyére) kerül; ha az érték eldobódik egy előző méréses alapértéksoron.
*/
describe("readIcpLines: limits are read from the dashes", () => {
  const withRow = (from: string, to: string) => {
    const lines = replace(from, to);
    assert.notDeepEqual(
      lines,
      [...FAUNAMARIN_ICP_LINES],
      `no such row: ${from}`,
    );
    const outcome = read(lines);
    assert.equal(outcome.ok, true);
    return outcome.ok ? outcome.report : (undefined as never);
  };
  const row = (r: ReturnType<typeof report>, code: string) =>
    r.results.find((x) => x.elementCode === code && x.sampleKind === "TANK")!;

  it("a two-limit nutrient with a previous measurement keeps lower and upper", () => {
    const r = row(
      withRow(
        "Nitrate | NO | 3 | 2,4 | 1 | - | 10",
        "Nitrate | NO | 3 | 2,4 | 1 | - | 10 | 3,1",
      ),
      "NO3",
    );
    assert.deepEqual(
      [r.value, r.minimum, r.target, r.maximum],
      ["2.4", "1", null, "10"],
    );
  });

  it("an upper-limit-only trace element with a previous measurement keeps the upper limit", () => {
    const r = row(
      withRow(
        "Cobalt | Co | n.d. | n.d. | - | max. | 1,9",
        "Cobalt | Co | n.d. | n.d. | - | max. | 1,9 | 0,4",
      ),
      "Co",
    );
    assert.deepEqual(
      [r.notDetected, r.minimum, r.target, r.maximum],
      [true, null, null, "1.9"],
    );
  });

  it("a main element with target, upper limit and a previous measurement is read the same as without it", () => {
    const r = row(
      withRow(
        "Sodium | Na | 10874 | 9500 | - 10700 - | 11500 | 10910",
        "Sodium | Na | 10874 | 9500 | - 10700 - | 11500 | 10910 | 10900x",
      ),
      "Na",
    );
    assert.deepEqual(
      [r.value, r.minimum, r.target, r.maximum],
      ["10874", "9500", "10700", "11500"],
    );
  });

  it("a basic row with a previous measurement keeps its value (and a reference temperature is still dropped)", () => {
    const ph = row(
      withRow(
        "pH value | 8,19 | 7,9 | - 8,3 - | 8,4",
        "pH value | 8,19 | 7,9 | - 8,3 - | 8,4 | 8,1",
      ),
      "PH",
    );
    assert.deepEqual(
      [ph.value, ph.minimum, ph.target, ph.maximum],
      ["8.19", "7.9", "8.3", "8.4"],
    );
    const ec = row(
      withRow(
        "| mS/cm | 25 | 53,1 | 51,7 | - 53,0 - | 54,5",
        "| mS/cm | 25 | 53,1 | 51,7 | - 53,0 - | 54,5 | 53,0",
      ),
      "CONDUCTIVITY",
    );
    assert.deepEqual(
      [ec.value, ec.minimum, ec.target, ec.maximum],
      ["53.1", "51.7", "53.0", "54.5"],
    );
  });

  it("more numbers than the markers allow is AMBIGUOUS_ROWS, not a guess", () => {
    assert.equal(
      failure(
        replace(
          "Nitrate | NO | 3 | 2,4 | 1 | - | 10",
          "Nitrate | NO | 3 | 2,4 | 1 | - | 10 | 3,1 | 5",
        ),
      ),
      "AMBIGUOUS_ROWS",
    );
    assert.equal(
      failure(
        replace(
          "Sodium | Na | 10874 | 9500 | - 10700 - | 11500",
          "Sodium | Na | 10874 | 9500 | - 10700 - 10800 - | 11500",
        ),
      ),
      "AMBIGUOUS_ROWS",
    );
    assert.equal(
      failure(
        replace(
          "Sodium | Na | 10874 | 9500",
          "Sodium | Na | 10874 | 9500 | 9400",
        ),
      ),
      "AMBIGUOUS_ROWS",
    );
  });
});

/*
  THE UNIT OF A TABLE COMES FROM ITS TITLE LINE AND ITS HEADER ONLY. MI PIROSÍT: ha az előző tábla μg/Liter lábjegyzete (a cím fölötti
  sor) felülírja a cím mg/Liter-ét (ezerszeres hiba egy nyomelemnél); ha cím nélküli egység a lábjegyzetből jön; ha két különböző egység
  közül az egyik nyer.
*/
describe("readIcpLines: the unit of a table", () => {
  const TITLE = "Main elements and ion balance | Concentration in mg/Liter";
  const above = (extra: string, title = TITLE) => {
    const at = FAUNAMARIN_ICP_LINES.indexOf(TITLE);
    assert.ok(at > 0);
    return [
      ...FAUNAMARIN_ICP_LINES.slice(0, at),
      extra,
      title,
      ...FAUNAMARIN_ICP_LINES.slice(at + 1),
    ];
  };

  it("a μg/Liter footnote above an mg/Liter title does not change the unit", () => {
    const outcome = read(above("Footnote | all trace values in μg/Liter"));
    assert.equal(outcome.ok, true);
    assert.equal(
      outcome.ok
        ? outcome.report.results.find((r) => r.elementCode === "Mg")!.unit
        : "",
      "mg/l",
    );
  });

  it("a title without a unit is UNKNOWN_UNIT even when a footnote above it names one", () => {
    assert.equal(
      failure(
        above(
          "Footnote | all values in μg/Liter",
          "Main elements and ion balance | Concentration",
        ),
      ),
      "UNKNOWN_UNIT",
    );
  });

  it("a title that names two different units is UNKNOWN_UNIT", () => {
    assert.equal(
      failure(
        above(
          "Footnote",
          "Main elements | Concentration in mg/Liter or μg/Liter",
        ),
      ),
      "UNKNOWN_UNIT",
    );
  });
});

describe("readIcpLines: a reading is all or nothing", () => {
  it("UNKNOWN_LAB: another laboratory's report", () => {
    assert.equal(failure(replace(/Fauna Marin/g, "Other Lab")), "UNKNOWN_LAB");
  });

  it("NO_TEXT_LAYER: a scan has (almost) no lines", () => {
    assert.equal(failure(["", "x"]), "NO_TEXT_LAYER");
  });

  it("NO_SAMPLE_NUMBER and NO_REPORT_NUMBER", () => {
    assert.equal(failure(replace("21600777", "")), "NO_SAMPLE_NUMBER");
    assert.equal(failure(replace("341777", "")), "NO_REPORT_NUMBER");
  });

  it("DATE_UNREADABLE: an impossible day, the arrival before the sampling, the arrival after today", () => {
    assert.equal(
      failure(replace("11-02-2026", "13-45-2026")),
      "DATE_UNREADABLE",
    );
    // sampling 11-09, arrival 11-06: a day-month swap shows up as this
    assert.equal(
      failure(replace("11-02-2026", "11-09-2026")),
      "DATE_UNREADABLE",
    );
    assert.equal(
      failure(replace("11-06-2026", "12-20-2026")),
      "DATE_UNREADABLE",
    );
    assert.equal(
      failure(FAUNAMARIN_ICP_LINES.filter((l) => !/Sample arrival/.test(l))),
      "DATE_UNREADABLE",
    );
  });

  it("NUMBER_FORMAT: a thousands point is ambiguous and never guessed", () => {
    assert.equal(
      failure(replace("Sodium | Na | 10874", "Sodium | Na | 10.874")),
      "NUMBER_FORMAT",
    );
    assert.equal(
      failure(replace("Magnesium | Mg | 1296", "Magnesium | Mg | 1.296")),
      "NUMBER_FORMAT",
    );
  });

  it("PLAUSIBILITY: a decimal-comma slip in a main element is not written (1296 read as 1,296)", () => {
    assert.equal(
      failure(replace("Magnesium | Mg | 1296", "Magnesium | Mg | 1,296")),
      "PLAUSIBILITY",
    );
    assert.equal(
      failure(replace("Calcium | Ca | 412", "Calcium | Ca | 4120")),
      "PLAUSIBILITY",
    );
  });

  it("PLAUSIBILITY: a conductivity row with the temperature but no lower limit would read the temperature as the value, and is caught", () => {
    assert.equal(
      failure(
        replace(
          "25 | 53,1 | 51,7 | - 53,0 - | 54,5",
          "25 | 53,1 | - 53,0 - | 54,5",
        ),
      ),
      "PLAUSIBILITY",
    );
  });

  it("PLAUSIBILITY: mg/l and µg/l swapped is a thousandfold error and is caught on the main elements", () => {
    assert.equal(
      failure(
        replace("Concentration in mg/Liter", "Concentration in μg/Liter"),
      ),
      "PLAUSIBILITY",
    );
  });

  it("UNKNOWN_UNIT: an element table without a known unit is never guessed", () => {
    assert.equal(
      failure(replace(/Concentration in mg\/Liter/g, "Concentration in ppm")),
      "UNKNOWN_UNIT",
    );
  });

  it("TOO_FEW_ROWS: a main element missing, or far fewer rows than a report has", () => {
    assert.equal(
      failure(FAUNAMARIN_ICP_LINES.filter((l) => !/^Strontium \| Sr/.test(l))),
      "TOO_FEW_ROWS",
    );
    const cut = FAUNAMARIN_ICP_LINES.findIndex((l) =>
      /^Trace elements \|/.test(l),
    );
    assert.equal(failure(FAUNAMARIN_ICP_LINES.slice(0, cut)), "TOO_FEW_ROWS");
  });

  it("AMBIGUOUS_ROWS: the same element twice with different values, but an exact repeat is harmless", () => {
    const at = FAUNAMARIN_ICP_LINES.findIndex((l) => /^Potassium \| K/.test(l));
    const with_ = (extra: string) => [
      ...FAUNAMARIN_ICP_LINES.slice(0, at + 1),
      extra,
      ...FAUNAMARIN_ICP_LINES.slice(at + 1),
    ];
    assert.equal(
      failure(with_("Potassium | K | 399 | 380 | - 395 - | 420 | 388")),
      "AMBIGUOUS_ROWS",
    );
    assert.equal(failure(with_(FAUNAMARIN_ICP_LINES[at]!)), "OK");
  });

  it("a failed reading names the adapter that recognised the report, and none for an unknown laboratory", () => {
    const known = read(replace("10874", "10.874"));
    const unknown = read(replace(/Fauna Marin/g, "Other Lab"));
    assert.deepEqual(
      [
        known.ok ? null : known.adapterKey,
        unknown.ok ? null : unknown.adapterKey,
      ],
      ["faunamarin", null],
    );
  });
});

describe("normalizeIcpUnit", () => {
  it("knows the printed spellings, and nothing else", () => {
    assert.deepEqual(
      [
        "mg/l",
        "MG/L",
        "ug/l",
        "μg/l",
        "µg/l",
        "psu",
        "mS/cm",
        "dKH",
        "°dKH",
      ].map(normalizeIcpUnit),
      ["mg/l", "mg/l", "µg/l", "µg/l", "µg/l", "psu", "mS/cm", "°dKH", "°dKH"],
    );
    assert.equal(normalizeIcpUnit("ppm"), null);
    assert.equal(normalizeIcpUnit("g/l"), null);
  });
});

/*
  THE PLAIN "REEF ICP" (card a3a7da21): it measures no chloride, so it must not be refused for missing it; a Total report
  without a chloride row is still a half-read report. Synthetic: the Total lines without chloride, named as the plain
  package in the upgrade offer, which is how the real one names itself.
*/
describe("readIcpLines: what a package must carry", () => {
  const withoutChloride = FAUNAMARIN_ICP_LINES.filter(
    (line) => !line.startsWith("Chloride |"),
  );
  const plain = [
    ...withoutChloride.map((line) =>
      line.replace("Reef ICP Total", "Reef ICP"),
    ),
    "Upgrade options for a Reef ICP:",
  ];

  it("a plain report without chloride is read", () => {
    assert.equal(failure(plain), "OK");
  });

  it("a Total report without chloride is refused, and so is one that does not say its package", () => {
    assert.equal(
      failure([...withoutChloride, "Upgrade options for a Reef ICP Total:"]),
      "TOO_FEW_ROWS",
    );
    assert.equal(failure(withoutChloride), "TOO_FEW_ROWS");
    // the plain offer line in a report that also calls itself Total does not loosen it
    assert.equal(
      failure([...withoutChloride, "Upgrade options for a Reef ICP:"]),
      "TOO_FEW_ROWS",
    );
  });

  it("a plain report still needs the other main elements", () => {
    assert.equal(
      failure(plain.filter((line) => !line.startsWith("Calcium |"))),
      "TOO_FEW_ROWS",
    );
  });
});
