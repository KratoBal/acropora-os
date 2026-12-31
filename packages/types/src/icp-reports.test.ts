import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  icpElementLabel,
  icpRowRank,
  icpRangePosition,
  icpReportNote,
} from "./icp-reports.js";

/** The rule with no target unless the case is about one. */
const position = (
  row: Omit<Parameters<typeof icpRangePosition>[0], "target"> & {
    target?: number | null;
  },
) => icpRangePosition({ target: null, ...row });

/** WHAT TURNS THIS RED: a limit counted as outside (the limit itself is within), a missing limit judged as if it were zero or infinite, a not-detected value given a verdict. */
describe("icpRangePosition", () => {
  const range = { minimum: 10, maximum: 20 };

  it("marks below, within and above the laboratory's limits, the limits themselves within", () => {
    assert.equal(
      position({ elementCode: "Ca", value: 9.99, ...range }),
      "BELOW",
    );
    assert.equal(
      position({ elementCode: "Ca", value: 10, ...range }),
      "WITHIN",
    );
    assert.equal(
      position({ elementCode: "Ca", value: 15, ...range }),
      "WITHIN",
    );
    assert.equal(
      position({ elementCode: "Ca", value: 20, ...range }),
      "WITHIN",
    );
    assert.equal(
      position({ elementCode: "Ca", value: 20.01, ...range }),
      "ABOVE",
    );
  });

  /*
    The laboratory's own mark wins (2026-12-24). WHAT TURNS IT RED: a green copper or iron that is not detected, or a green value
    outside the printed range, called low or high; a red value inside the limits called fine; a row without a mark judged any
    other way than by its limits.
  */
  it("never contradicts the laboratory's mark, and without one only the limits decide", () => {
    const cases = [
      ["Cu", null, 1, 3],
      ["Fe", null, 1, 3],
      ["Li", 168, 50, 150],
      ["Ba", 1.9, 10, 100],
      ["Ca", 420, 400, 440],
    ] as const;
    const marked = (labRating: "GREEN" | "YELLOW" | "RED" | null) =>
      cases.map(([elementCode, value, minimum, maximum]) =>
        position({ elementCode, value, minimum, maximum, labRating }),
      );
    assert.deepEqual(marked(null), [
      "BELOW",
      "BELOW",
      "ABOVE",
      "BELOW",
      "WITHIN",
    ]);
    assert.deepEqual(marked("GREEN"), [
      "WITHIN",
      "WITHIN",
      "WITHIN",
      "WITHIN",
      "WITHIN",
    ]);
    for (const rating of ["YELLOW", "RED"] as const)
      assert.deepEqual(marked(rating), [
        "BELOW",
        "BELOW",
        "ABOVE",
        "BELOW",
        null,
      ]);
    // a row no limit judges stays unjudged whatever the mark says
    for (const labRating of ["GREEN", "RED"] as const)
      assert.equal(
        position({
          elementCode: "Ba",
          value: 4,
          labRating,
          minimum: null,
          maximum: null,
        }),
        null,
      );
  });

  it("judges against the one limit there is, and gives no verdict without a value or without any limit", () => {
    assert.equal(
      position({
        elementCode: "Ca",
        value: 0,
        minimum: null,
        maximum: 1.9,
      }),
      "WITHIN",
    );
    assert.equal(
      position({
        elementCode: "Ca",
        value: 2,
        minimum: null,
        maximum: 1.9,
      }),
      "ABOVE",
    );
    assert.equal(
      position({
        elementCode: "Ca",
        value: 0.5,
        minimum: 1,
        maximum: null,
      }),
      "BELOW",
    );
    assert.equal(
      position({
        elementCode: "Ca",
        value: 5,
        minimum: null,
        maximum: null,
      }),
      null,
    );
  });

  it("a not detected pollutant gets no mark even with a lower limit; not detected iodine is low", () => {
    const limits = { value: null, minimum: 2, maximum: 10 };
    assert.equal(position({ elementCode: "La", ...limits }), null);
    assert.equal(position({ elementCode: "I", ...limits }), "BELOW");
    for (const elementCode of ["Bi", "U", "Tl"])
      assert.equal(position({ elementCode, ...limits }), null);
    // a MEASURED pollutant is still judged against what the laboratory prints
    assert.equal(
      position({
        elementCode: "La",
        value: 1,
        minimum: 2,
        maximum: 10,
      }),
      "BELOW",
    );
  });

  it("a not detected value is below a lower limit above zero, and gets no mark without one", () => {
    assert.equal(
      position({
        elementCode: "Ca",
        value: null,
        minimum: 1,
        maximum: 2,
      }),
      "BELOW",
    );
    assert.equal(
      position({
        elementCode: "Ca",
        value: null,
        minimum: 0.03,
        maximum: null,
      }),
      "BELOW",
    );
    for (const limits of [
      { minimum: null, maximum: null },
      { minimum: null, maximum: 0.5 },
      { minimum: 0, maximum: 5 },
    ])
      assert.equal(
        position({ elementCode: "Ca", value: null, ...limits }),
        null,
      );
  });

  it("a pollutant found where the target is zero is DETECTED: neutral, and only without a limit", () => {
    const tin = { elementCode: "Sn", minimum: null, maximum: null, target: 0 };
    assert.equal(position({ ...tin, value: 3.12 }), "DETECTED");
    assert.equal(position({ ...tin, value: 0 }), null);
    assert.equal(position({ ...tin, value: null }), null);
    assert.equal(position({ ...tin, value: 3.12, target: 5 }), null);
    // with a limit the limit speaks
    assert.equal(position({ ...tin, value: 3.12, maximum: 2 }), "ABOVE");
    // no pollutant: a zero target says nothing
    assert.equal(position({ ...tin, elementCode: "Fe", value: 3.12 }), null);
  });

  it("orders outside the limits, then the lab's yellow and red, then detected, then the rest", () => {
    assert.deepEqual(
      [
        { position: "WITHIN" as const },
        { position: "DETECTED" as const },
        { position: null, labRating: "RED" as const },
        { position: "WITHIN" as const, labRating: "YELLOW" as const },
        { position: "WITHIN" as const, labRating: "GREEN" as const },
        { position: "ABOVE" as const, labRating: "GREEN" as const },
        { position: "BELOW" as const },
      ].map(icpRowRank),
      [3, 2, 1, 1, 3, 0, 0],
    );
    assert.equal(icpElementLabel("SAC254"), "SAC254, fényelnyelés 254 nm-en");
    assert.match(icpReportNote("MODERNREEF")!, /„u\.” jelű sorai/);
    assert.equal(icpReportNote("OCEAMO"), null);
  });
});
