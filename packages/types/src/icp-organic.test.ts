import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  icpOrganicDirection,
  icpOrganicName,
  icpOrganicSections,
  type IcpOrganicResultRow,
} from "./icp-organic.js";

/** WHAT TURNS THIS RED: a row lost or shown twice between the sections, an arrow pointing the wrong way, an invented Hungarian name. */
const row = (
  name: string,
  extra: Partial<IcpOrganicResultRow> = {},
): IcpOrganicResultRow => ({
  groupCode: "OTHER",
  name,
  value: null,
  notDetected: true,
  unit: "µg/l",
  ideal: null,
  idealNotDetected: true,
  labRating: "GREEN",
  ...extra,
});
const found = { value: 1, notDetected: false };

describe("icpOrganicSections", () => {
  it("puts every row into exactly one section, the laboratory's flag first", () => {
    const rows = [
      row("red absent", { labRating: "RED" }),
      row("yellow found", { labRating: "YELLOW", ...found }),
      row("unwanted", found),
      row("fine found", { idealNotDetected: false, ...found }),
      row("unmarked found", { labRating: null, ...found }),
      row("absent toxin", { groupCode: "MARINE_TOXINS" }),
      row("absent other"),
    ];
    const s = icpOrganicSections(rows);
    const names = (list: IcpOrganicResultRow[]) => list.map((r) => r.name);
    assert.deepEqual(
      [names(s.red), names(s.yellow), names(s.unwanted), names(s.found)],
      [
        ["red absent"],
        ["yellow found"],
        ["unwanted", "unmarked found"],
        ["fine found"],
      ],
    );
    // the report's group order, and `tested` counts every row of the group
    assert.deepEqual(
      s.absent.map((g) => [g.groupCode, names(g.rows), g.tested]),
      [
        ["MARINE_TOXINS", ["absent toxin"], 1],
        ["OTHER", ["absent other"], 6],
      ],
    );
  });
});

describe("icpOrganicDirection", () => {
  it("compares with the ideal amount; not detected is below a positive one", () => {
    assert.deepEqual(
      [
        icpOrganicDirection({ value: null, notDetected: true, ideal: 0.5 }),
        icpOrganicDirection({ value: 0.004, notDetected: false, ideal: 0.5 }),
        icpOrganicDirection({ value: 1.8, notDetected: false, ideal: 0.7 }),
        icpOrganicDirection({ value: 0.5, notDetected: false, ideal: 0.5 }),
        icpOrganicDirection({ value: 2, notDetected: false, ideal: null }),
      ],
      ["DOWN", "DOWN", "UP", null, null],
    );
  });
});

describe("icpOrganicName", () => {
  it("names the sure ones and leaves the rest as the laboratory writes them", () => {
    assert.deepEqual(
      [
        icpOrganicName("Aspartic Acid"),
        icpOrganicName("Diethylphthalate"),
        icpOrganicName("Abamectin"),
      ],
      ["aszparaginsav", "dietil-ftalát", null],
    );
  });
});
