import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEASUREMENT_SOURCE_FILTERS,
  matchesMeasurementSource,
} from "./measurement-source.js";

/*
  THE MEASUREMENT LOG'S SOURCE FILTER (task os-aquawiz-meresnaplo-szuro). WHAT TURNS THIS RED: "Manual" letting an AquaWiz row in, or
  dropping a row a person made (no source, a typed note, a ReefClub customer's); "AquaWiz" letting anything else in; "All" dropping a row.
*/
const SOURCES = [
  undefined,
  null,
  "",
  "Salifert teszt",
  "REEFCLUB_MANUAL",
  "AQUAWIZ",
  "aquawiz",
];

describe("the measurement log's source filter", () => {
  it("offers All, Manual and AquaWiz, All first (the default)", () => {
    assert.deepEqual(
      MEASUREMENT_SOURCE_FILTERS.map((f) => f.label),
      ["Mind", "Kézi", "AquaWiz"],
    );
  });

  it("All keeps every row, AquaWiz only the controller's, Manual every other", () => {
    assert.deepEqual(
      SOURCES.map((s) => matchesMeasurementSource(s, "all")),
      SOURCES.map(() => true),
    );
    assert.deepEqual(
      SOURCES.map((s) => matchesMeasurementSource(s, "aquawiz")),
      [false, false, false, false, false, true, false],
    );
    assert.deepEqual(
      SOURCES.map((s) => matchesMeasurementSource(s, "manual")),
      [true, true, true, true, true, false, true],
    );
  });
});
