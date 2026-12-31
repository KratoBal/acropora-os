import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { OCEAMO_ORGANIC_LINES } from "../../testing/oceamo-organic-icp-lines.fixture.js";
import {
  SCREENING_PAGE,
  screeningPdf,
} from "../../testing/oceamo-screening-pdf.js";
import { readOceamoScreening } from "./adapters/oceamo-screening.js";
import type { IcpReportRepository } from "./icp-report.repository.js";
import { IcpReportService } from "./icp-report.service.js";
import { readIcpLines } from "./icp-reading.js";

const TODAY = "2026-12-11";
const read = (lines: readonly string[] = OCEAMO_ORGANIC_LINES) =>
  readIcpLines(lines, { today: TODAY });
const failure = (lines: readonly string[]) => {
  const outcome = read(lines);
  return outcome.ok ? "OK" : outcome.failure;
};
const replace = (from: string, to: string) =>
  OCEAMO_ORGANIC_LINES.map((line) => line.replace(from, to));
const report = () => {
  const outcome = read();
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.failure);
  return outcome.ok ? outcome.report : (undefined as never);
};
const row = (name: string) =>
  report().organic!.rows.find((r) => r.name === name)!;

/*
  OCEAMO'S ORGANIC ANALYSIS (card d9f9761f), on a SYNTHETIC report with the real one's structure. MI PIROSÍT: ha a szerves lelet
  elem-sorokat kap; ha a megrendelő neve bekerül; ha egy ismeretlen csoport vagy sor csendben kimarad; ha a névben álló szám értéknek
  olvasódik; ha a törött név második sora elvész; ha egy csonka jelentés átmegy; ha a jelerősség törött száma vagy kategóriája
  szétesik; ha a szélesebb szűrés hibája mellett a jelentés mentésre kerül.
*/
describe("readIcpLines on an Oceamo organic analysis", () => {
  it("is an organic report: its analysis number and days, no element results, no customer", () => {
    const r = report();
    assert.deepEqual(
      [r.laboratoryCode, r.reportNumber, r.sampledAt, r.arrivedAt, r.results],
      ["OCEAMO", "OMS000001", "2026-11-02", "2026-11-12", []],
    );
    assert.doesNotMatch(JSON.stringify(r), /Teszt Tulajdonos|Próba/);
  });

  it("reads the three shapes of a value and its ideal, and leaves out what was not measured", () => {
    const pick = (name: string) => {
      const r = row(name);
      return [r.value, r.ideal, r.idealNotDetected, r.unit, r.groupCode];
    };
    assert.deepEqual(pick("Pesticide 1"), [
      null,
      null,
      true,
      "µg/l",
      "PESTICIDES",
    ]);
    assert.deepEqual(pick("Folic acid"), [
      null,
      null,
      false,
      "µg/l",
      "VITAMINS",
    ]);
    assert.deepEqual(pick("Riboflavin"), [
      null,
      "0.3",
      false,
      "µg/l",
      "VITAMINS",
    ]);
    assert.deepEqual(pick("Nicotinamide"), [
      "0.02",
      null,
      false,
      "µg/l",
      "VITAMINS",
    ]);
    assert.deepEqual(pick("Alanine"), [
      "0.1",
      "0.45",
      false,
      "µg/l",
      "AMINO_ACIDS",
    ]);
    assert.deepEqual(pick("Dimethylphthalate"), [
      "0.15",
      null,
      true,
      "µg/l",
      "PLASTICISERS",
    ]);
    assert.equal(
      report().organic!.rows.some((r) => r.name === "Thiamine"),
      false,
    );
    // left out, but counted: the page says how many the laboratory did not measure
    assert.equal(report().organic!.notMeasured, 1);
  });

  it("drops the second line of an unmeasured row's wrapped name: it is not the row before's", () => {
    const at = OCEAMO_ORGANIC_LINES.findIndex((l) =>
      l.startsWith("Thiamine |"),
    );
    assert.ok(at > 0);
    const outcome = readIcpLines(
      [
        ...OCEAMO_ORGANIC_LINES.slice(0, at + 1),
        "(ILN)",
        ...OCEAMO_ORGANIC_LINES.slice(at + 1),
      ],
      { today: "2026-12-11" },
    );
    assert.ok(outcome.ok);
    assert.deepEqual(
      outcome.report.organic!.rows.map((r) => r.name),
      report().organic!.rows.map((r) => r.name),
    );
    assert.equal(outcome.report.organic!.notMeasured, 1);
  });

  it("reads a report whose very first row is unmeasured and wraps: there is no row before it", () => {
    const at = OCEAMO_ORGANIC_LINES.indexOf(
      "Parameter | Measured Value | Ideal Value | Rating",
    );
    const outcome = readIcpLines(
      [
        ...OCEAMO_ORGANIC_LINES.slice(0, at + 1),
        "Invented first | n.b | μg/l",
        "(IFN)",
        ...OCEAMO_ORGANIC_LINES.slice(at + 1),
      ],
      { today: "2026-12-11" },
    );
    assert.ok(outcome.ok);
    assert.deepEqual(
      outcome.report.organic!.rows.map((r) => r.name),
      report().organic!.rows.map((r) => r.name),
    );
    assert.equal(outcome.report.organic!.notMeasured, 2);
  });

  it("keeps a number inside a name, a wrapped name and a group carried over a page", () => {
    assert.equal(row("ABC - 264").notDetected, true);
    assert.equal(row("(E) - Invented").groupCode, "PESTICIDES");
    assert.equal(row("Carried over 20").groupCode, "PESTICIDES");
    assert.equal(row("Dimethylsulfopropionate (DMSP)").ideal, "1");
  });

  it("stops on an unknown group or line, a doubled name, a number that may hide a thousands mark, a mixed unit and a cut report", () => {
    assert.equal(failure(replace("Vitamines", "Hormones")), "AMBIGUOUS_ROWS");
    assert.equal(
      failure(replace("Folic acid | n.n. | μg/l", "See overleaf")),
      "AMBIGUOUS_ROWS",
    );
    assert.equal(
      failure(replace("Pesticide 2 |", "Pesticide 1 |")),
      "AMBIGUOUS_ROWS",
    );
    assert.equal(failure(replace("| 1.8 |", "| 1.800 |")), "NUMBER_FORMAT");
    assert.equal(
      failure(replace("| 0.74 | μg/l", "| 0.74 | mg/l")),
      "AMBIGUOUS_ROWS",
    );
    const end = OCEAMO_ORGANIC_LINES.indexOf("Untargeted Analysis");
    assert.equal(failure(OCEAMO_ORGANIC_LINES.slice(0, end)), "TOO_FEW_ROWS");
  });
});

describe("the non-targeted screening, read by the place of its texts", () => {
  it("puts a wrapped number and a category wrapped inside a word back together", async () => {
    assert.deepEqual(await readOceamoScreening(await screeningPdf()), [
      {
        name: "Invented acid",
        category: "Steroids/Vitamins/Hormones",
        signal: "518142.72",
      },
      {
        name: "Invented amide",
        category: "Natural Products/Medicines",
        signal: "22449183.0",
      },
      { name: "Unsorted substance", category: null, signal: "5995394.5" },
    ]);
  });

  it("stops on a row without its number, a stray text in the drawing's column and a missing end", async () => {
    const without = (text: string) =>
      SCREENING_PAGE.filter(([, , t]) => t !== text);
    for (const page of [
      without("518142.72"),
      without("No action required"),
      [...SCREENING_PAGE.slice(0, 6), [250, 170, "stray"] as const].concat(
        SCREENING_PAGE.slice(6),
      ),
    ])
      await assert.rejects(
        async () =>
          readOceamoScreening(
            await screeningPdf(page as typeof SCREENING_PAGE),
          ),
        /AMBIGUOUS_ROWS|NUMBER_FORMAT/,
      );
  });
});

describe("the service on an organic report", () => {
  function setup() {
    const saved: unknown[] = [];
    const failures: string[] = [];
    const service = new IcpReportService({
      persistRead: async (input: unknown) => {
        saved.push(input);
      },
      recordFailure: async (_a: string, _d: string, failure: string) => {
        failures.push(failure);
      },
      summaries: async () => new Map(),
    } as unknown as IcpReportRepository);
    const readDocument = (bytes: Uint8Array) =>
      service.readDocument("a1", "d1", bytes, {
        lines: async () => [...OCEAMO_ORGANIC_LINES],
        now: new Date("2026-12-11T10:00:00Z"),
      });
    return { readDocument, saved, failures };
  }

  it("saves the targeted rows together with the screening", async () => {
    const { readDocument, saved, failures } = setup();
    await readDocument(await screeningPdf());
    assert.deepEqual(failures, []);
    const { organic } = (
      saved[0] as {
        report: { organic: { rows: unknown[]; screening: unknown[] } };
      }
    ).report;
    assert.equal(organic.screening.length, 3);
    assert.ok(organic.rows.length > 100);
  });

  it("saves nothing when the screening cannot be read: it is the report's data", async () => {
    const { readDocument, saved, failures } = setup();
    await readDocument(await screeningPdf(SCREENING_PAGE.slice(0, 5)));
    assert.deepEqual([saved.length, failures], [0, ["AMBIGUOUS_ROWS"]]);
  });
});
