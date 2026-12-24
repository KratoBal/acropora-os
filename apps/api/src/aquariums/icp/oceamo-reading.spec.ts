import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { OCEAMO_ICP_LINES } from "../../testing/oceamo-icp-lines.fixture.js";
import { readIcpLines } from "./icp-reading.js";

const TODAY = "2026-12-11";

const read = (lines: readonly string[] = OCEAMO_ICP_LINES) =>
  readIcpLines(lines, { today: TODAY });
const failure = (lines: readonly string[]) => {
  const outcome = read(lines);
  return outcome.ok ? "OK" : outcome.failure;
};
const replace = (from: string, to: string) =>
  OCEAMO_ICP_LINES.map((line) => line.replace(from, to));
const report = () => {
  const outcome = read();
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.failure);
  return outcome.ok ? outcome.report : (undefined as never);
};
const one = (code: string, kind: "TANK" | "RO_WATER" = "TANK") =>
  report().results.find((r) => r.elementCode === code && r.sampleKind === kind);
const numbers = (code: string, kind: "TANK" | "RO_WATER" = "TANK") => {
  const r = one(code, kind)!;
  return [r.value, r.minimum, r.target, r.maximum, r.unit];
};

/*
  THE OCEAMO ICP READER (card d9f9761f), on a SYNTHETIC report with the real one's structure. MI PIROSÍT: a nap és a hónap felcserélése;
  a tizedespontos érték vagy a tizedesvesszős céltartomány elveszik; egy n.n. sor nullát kap; egy n.b (nem mért) sor bekerül; az
  ozmózisvíz a tankba keveredik; a lábléc után fejléc nélkül folytatódó tábla sora elveszik; a levél számai eredménnyé válnak; egy
  ismeretlen sor vagy tábla csendben kimarad.
*/
describe("readIcpLines on an Oceamo report", () => {
  it("reads the identity: the analysis number, no sample number, day-month-year dates", () => {
    const r = report();
    assert.deepEqual(
      [
        r.laboratoryCode,
        r.reportNumber,
        r.sampleNumber,
        r.sampledAt,
        r.arrivedAt,
      ],
      ["OCEAMO", "OC100777", null, "2026-11-03", "2026-11-09"],
    );
  });

  it("reads the value with the laboratory's ideal: a single target, a range, an upper limit only", () => {
    assert.deepEqual(numbers("Ca"), ["421", null, "440", null, "mg/l"]);
    assert.deepEqual(numbers("Li"), ["177", "50", null, "150", "µg/l"]);
    assert.deepEqual(numbers("Al"), ["11.2", null, null, "40", "µg/l"]);
    assert.deepEqual(numbers("PO4_ORTHO"), [
      "0.06",
      "0.03",
      null,
      "0.1",
      "mg/l",
    ]);
    assert.deepEqual(numbers("P"), ["21", "10", null, "50", "µg/l"]);
  });

  it("reads the main parameters in their own units", () => {
    assert.deepEqual(numbers("SALINITY"), ["34.8", null, "35", null, "psu"]);
    assert.deepEqual(numbers("KH"), ["7.90", null, "7.5", null, "°dKH"]);
    assert.deepEqual(numbers("SAC254"), ["3.10", "2", null, "8", "1/m"]);
  });

  it("keeps an n.n. row as not detected, with its ideal, and leaves an n.b (not measured) row out", () => {
    const fe = one("Fe")!;
    assert.deepEqual(
      [fe.notDetected, fe.value, fe.minimum, fe.maximum, fe.unit],
      [true, null, "1", "3", "µg/l"],
    );
    const lead = one("Pb")!;
    assert.deepEqual(
      [lead.notDetected, lead.minimum, lead.target, lead.maximum],
      [true, null, null, null],
    );
    assert.equal(one("Zn"), undefined);
  });

  it("goes on in the trace table after the page footer", () => {
    assert.equal(one("Sn")!.notDetected, true);
  });

  it("keeps the osmosis water apart from the tank", () => {
    assert.deepEqual(numbers("Si"), ["120", "50", null, "250", "µg/l"]);
    assert.equal(one("Si", "RO_WATER")!.value, "140");
    assert.equal(one("Cu", "RO_WATER")!.notDetected, true);
    assert.equal(one("P", "RO_WATER")!.notDetected, true);
  });

  it("reads nothing from the legend, the letter or the dosing advice", () => {
    assert.equal(report().results.length, 38);
  });

  it("refuses a row it does not know instead of leaving it out", () => {
    assert.equal(
      failure(replace("Rubidium |", "Unobtainium |")),
      "AMBIGUOUS_ROWS",
    );
  });

  it("refuses a table it does not know", () => {
    assert.equal(failure(replace("Pollutants", "Organics")), "AMBIGUOUS_ROWS");
  });

  it("refuses a table after the legend instead of losing it", () => {
    const legend = OCEAMO_ICP_LINES.findIndex((l) => l.startsWith("No action"));
    const osmosis = OCEAMO_ICP_LINES.indexOf("Osmose");
    const moved = [
      ...OCEAMO_ICP_LINES.slice(0, osmosis),
      OCEAMO_ICP_LINES[legend]!,
      ...OCEAMO_ICP_LINES.slice(osmosis, legend),
    ];
    assert.equal(failure(moved), "AMBIGUOUS_ROWS");
  });

  it("refuses rows carried over after the legend without a header", () => {
    const legend = OCEAMO_ICP_LINES.findIndex((l) => l.startsWith("No action"));
    const tin = OCEAMO_ICP_LINES.findIndex((l) => l.startsWith("Tin |"));
    const moved = [
      ...OCEAMO_ICP_LINES.slice(0, tin),
      OCEAMO_ICP_LINES[legend]!,
      OCEAMO_ICP_LINES[tin]!,
      ...OCEAMO_ICP_LINES.slice(legend + 1),
    ];
    assert.equal(failure(moved), "AMBIGUOUS_ROWS");
  });

  it("refuses a value printed in another unit than its ideal", () => {
    assert.equal(
      failure(replace("Calcium | 421 | mg/l", "Calcium | 421 | μg/l")),
      "AMBIGUOUS_ROWS",
    );
    assert.equal(failure(replace("440 | mg/l", "440 | ppm")), "UNKNOWN_UNIT");
  });

  it("refuses a number that may carry a thousands separator", () => {
    assert.equal(
      failure(replace("Sodium | 10800", "Sodium | 10.800")),
      "NUMBER_FORMAT",
    );
  });

  it("refuses the same element twice in one sample", () => {
    assert.equal(
      failure(replace("Boron | 4.6", "Calcium | 4.6")),
      "AMBIGUOUS_ROWS",
    );
  });

  it("needs a full report: a missing main element refuses it", () => {
    assert.equal(
      failure(OCEAMO_ICP_LINES.filter((line) => !line.startsWith("Strontium"))),
      "TOO_FEW_ROWS",
    );
  });

  it("refuses a report without its number or its dates", () => {
    assert.equal(
      failure(replace("Analysis No: | OC100777", "Analysis No: |")),
      "NO_REPORT_NUMBER",
    );
    assert.equal(
      failure(replace("Date of Sampling: | 03.11.2026", "Date of Sampling: |")),
      "DATE_UNREADABLE",
    );
  });
});
