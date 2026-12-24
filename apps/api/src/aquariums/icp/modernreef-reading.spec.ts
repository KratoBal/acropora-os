import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MODERNREEF_ICP_LINES } from "../../testing/modernreef-icp-lines.fixture.js";
import { readIcpLines } from "./icp-reading.js";

const TODAY = "2026-12-11";

const read = (
  lines: readonly string[] = MODERNREEF_ICP_LINES,
  sampledAt: string | undefined = "2026-11-02",
) => readIcpLines(lines, { today: TODAY, sampledAt });
const failure = (lines: readonly string[], sampledAt = "2026-11-02") => {
  const outcome = read(lines, sampledAt);
  return outcome.ok ? "OK" : outcome.failure;
};
const replace = (from: string, to: string) =>
  MODERNREEF_ICP_LINES.map((line) => line.replace(from, to));
const report = () => {
  const outcome = read();
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.failure);
  return outcome.ok ? outcome.report : (undefined as never);
};
const one = (code: string) =>
  report().results.find((r) => r.elementCode === code);
const numbers = (code: string) => {
  const r = one(code)!;
  return [r.value, r.minimum, r.target, r.maximum, r.unit];
};

/*
  THE MODERN REEF READER (card d9f9761f), on a SYNTHETIC report with the real ones' structure. MI PIROSÍT: a mintavétel napja kitalálva
  (az eredmény dátumából vagy a mai napból); egy eredmény utáni megadott nap elfogadva; egy "u." sor bekerül akár értékként, akár
  nem kimutathatóként; a két soros sor elcsúszik (a név a szomszéd értékéhez kötődik); egy ismeretlen sor vagy csoport csendben
  kimarad; egy tizedesvesszős szám átmegy.
*/
describe("readIcpLines on a Modern Reef report", () => {
  it("asks again for a day more than a year before the result: a slip in the year", () => {
    for (const day of ["1999-01-01", "0026-01-01", "2025-11-08"])
      assert.equal(
        failure(MODERNREEF_ICP_LINES, day),
        "SAMPLING_DATE_NEEDED",
        day,
      );
    assert.equal(failure(MODERNREEF_ICP_LINES, "2025-11-09"), "OK");
  });

  it("stops on a row after the end of the report instead of dropping it", () => {
    const after = (...lines: string[]) =>
      failure([...MODERNREEF_ICP_LINES, "Powered by", ...lines]);
    assert.equal(after("3.1 μg/l | 0 μg/l", "Sn | Tin"), "AMBIGUOUS_ROWS");
    assert.equal(after("POLLUTANTS GROUP"), "AMBIGUOUS_ROWS");
    assert.equal(after("Invented footer"), "OK");
  });

  it("is the sample's barcode, has no sample number, and takes the sampling day from the person who uploads", () => {
    const r = report();
    assert.deepEqual(
      [
        r.laboratoryCode,
        r.reportNumber,
        r.sampleNumber,
        r.sampledAt,
        r.arrivedAt,
      ],
      [
        "MODERNREEF",
        "IC26-AAAA-BBBB-CCCC-DDDD",
        null,
        "2026-11-02",
        "2026-11-09",
      ],
    );
  });

  it("asks for the sampling day when none is given, and again when it is after the result", () => {
    const none = readIcpLines(MODERNREEF_ICP_LINES, { today: TODAY });
    assert.equal(none.ok ? "OK" : none.failure, "SAMPLING_DATE_NEEDED");
    assert.equal(
      failure(MODERNREEF_ICP_LINES, "2026-11-10"),
      "SAMPLING_DATE_NEEDED",
    );
    assert.equal(
      failure(MODERNREEF_ICP_LINES, "02.11.2026"),
      "SAMPLING_DATE_NEEDED",
    );
  });

  it("asks for the day only of a report that is otherwise readable", () => {
    const broken = replace("Ca | Name", "Xx | Name");
    const outcome = readIcpLines(broken, { today: TODAY });
    assert.equal(outcome.ok ? "OK" : outcome.failure, "AMBIGUOUS_ROWS");
  });

  it("reads each value with the label below it, and the laboratory's range or single setpoint", () => {
    assert.deepEqual(numbers("Ca"), ["421", "390", null, "440", "mg/l"]);
    assert.deepEqual(numbers("Sn"), ["3.1", null, "0", null, "µg/l"]);
    assert.deepEqual(numbers("SG"), ["1.026", "1.0249", null, "1.0264", "sg"]);
    assert.deepEqual(numbers("PAR_LOSS"), ["10.5", "1.7", null, "5.27", "%"]);
    assert.deepEqual(numbers("TURBIDITY"), ["27", "7", null, "15", "MRNU"]);
    assert.deepEqual(numbers("PO4_TOTAL"), [
      "0.39",
      "0.018",
      null,
      "0.07",
      "mg/l",
    ]);
  });

  it("leaves every u. row out: the report does not say what it means", () => {
    for (const code of ["KH", "PH", "F", "Se", "NO3", "As"])
      assert.equal(one(code), undefined, code);
    assert.equal(
      report().results.some((r) => r.notDetected || r.value === null),
      false,
    );
    assert.equal(report().results.length, 31);
  });

  it("refuses a row, a group or a line it does not know", () => {
    assert.equal(failure(replace("Ca | Name", "Xx | Name")), "AMBIGUOUS_ROWS");
    assert.equal(
      failure(replace("POLLUTANTS GROUP", "ORGANICS GROUP")),
      "AMBIGUOUS_ROWS",
    );
    assert.equal(
      failure(MODERNREEF_ICP_LINES.filter((l) => l !== "Ba | Name")),
      "AMBIGUOUS_ROWS",
    );
  });

  it("refuses a value in another unit than its setpoint, and a decimal comma", () => {
    assert.equal(failure(replace("421 mg/l", "421 μg/l")), "AMBIGUOUS_ROWS");
    assert.equal(failure(replace("5.3 mg/l", "5,3 mg/l")), "NUMBER_FORMAT");
  });

  it("needs a full report, its barcode and its result date", () => {
    assert.equal(failure(replace("377 mg/l | ", "u. | ")), "TOO_FEW_ROWS");
    assert.equal(
      failure(replace("Barcode: | IC26", "Barcode: | ic26")),
      "NO_REPORT_NUMBER",
    );
    assert.equal(
      failure(replace("9 November, 2026", "09.11.2026")),
      "DATE_UNREADABLE",
    );
  });
});
