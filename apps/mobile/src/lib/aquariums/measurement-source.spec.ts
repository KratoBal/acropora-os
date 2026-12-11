import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  AQUAWIZ_MEASUREMENT_SOURCE,
  MEASUREMENT_SOURCE_FILTERS,
  matchesMeasurementSource,
} from "./measurement-source";

/*
  THE AQUARIUM SCREEN'S SOURCE FILTER (task os-aquawiz-meresnaplo-szuro). WHAT TURNS THIS RED: "Manual" letting an AquaWiz row in or
  dropping a row a person made; "AquaWiz" letting anything else in; "All" dropping a row; the app's AquaWiz source drifting from the one
  the import writes (then the filter would silently find nothing).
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
const IMPORT = join(
  "..",
  "api",
  "src",
  "integrations",
  "aquawiz",
  "aquawiz-sync.service.ts",
);

describe("the aquarium screen's measurement source filter", () => {
  it("offers All, Manual and AquaWiz, All first", () => {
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

  it("the AquaWiz source is the one the import writes", () => {
    const written = /const SOURCE = "([^"]+)"/.exec(
      readFileSync(IMPORT, "utf8"),
    )?.[1];
    assert.equal(written, AQUAWIZ_MEASUREMENT_SOURCE);
  });
});
