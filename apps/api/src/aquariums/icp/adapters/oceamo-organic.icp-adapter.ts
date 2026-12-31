import type { IcpOrganicGroup } from "@acropora/types";

import {
  IcpReadError,
  normalizeIcpUnit,
  type IcpLabAdapter,
  type IcpParsedOrganicRow,
  type IcpParsedReport,
} from "../icp-lab-adapter.js";
import { readOceamoMarks } from "./oceamo-marks.js";
import { readOceamoScreening } from "./oceamo-screening.js";
import { oceamoDay } from "./oceamo-day.js";
import { readOceamoLetter } from "./oceamo-letter.js";

/**
 * OCEAMO'S ORGANIC ANALYSIS ("Organo-MS", card d9f9761f).
 *
 * WHAT THE PDF LOOKS LIKE (measured on one 8-page sample of 2026-12-24):
 *   - "Targeted Analysis": a group is a title line, a header ("Parameter | Measured Value | Ideal Value | Rating") and rows of
 *     name | measured | ideal. Measured is "n.n." (not found) or "number | unit"; the ideal is "n.n.", "number | unit", or the unit
 *     alone (no ideal). A group runs over pages without a second header; a long name wraps ("Dimethylsulfopropionate" + "(DMSP)").
 *   - "Untargeted Analysis": signal strengths, not amounts, in a layout the text lines scramble: `oceamo-screening.ts` reads them
 *     by their place on the page.
 *   - then the legend of the marks and the laboratory's letter (`oceamo-letter.ts`).
 *
 * STRICT: between the first group and the screening every line must be a group, a header, the page footer or a row. The customer's
 * name in the report's head is never taken.
 */
const LABORATORY_CODE = "OCEAMO";

const GROUPS: Readonly<Record<string, IcpOrganicGroup>> = {
  pesticides: "PESTICIDES",
  "herbicides/pesticides": "HERBICIDES",
  antibiotics: "ANTIBIOTICS",
  "pharmaceutical residues": "PHARMACEUTICALS",
  "marine toxins": "MARINE_TOXINS",
  "biogenic amines": "BIOGENIC_AMINES",
  vitamines: "VITAMINS",
  "amino acids": "AMINO_ACIDS",
  "plasticisers/plastic additives": "PLASTICISERS",
  "environmental contaminants": "ENVIRONMENTAL",
  preservatives: "PRESERVATIVES",
  'pfas - "forever-chemicals"': "PFAS",
  other: "OTHER",
};

/** A full analysis has some 160 rows; far fewer means the pages were not all there. */
const MIN_ROWS = 100;

const HEADER = /^Parameter\s*\|\s*Measured Value\s*\|\s*Ideal Value/i;
const PAGE = /^(Advanced Reef Chemistry\b.*|===.*===)$/i;
const END = /^Untargeted Analysis$/i;
const NOT_DETECTED = /^n\.n\.?$/i;
const NOT_MEASURED = /^n\.b\.?$/i;
const NUMBER = /^\d+(\.\d+)?$/;

const cellsOf = (line: string) =>
  line
    .split("|")
    .map((c) => c.trim())
    .filter((c) => c !== "");

/** Where a row's measured value starts: "n.n.", "n.b", or a number with its unit after it (a number alone is part of a name). */
export function organicValueAt(cells: readonly string[]): number {
  return cells.findIndex(
    (cell, i) =>
      i > 0 &&
      (NOT_DETECTED.test(cell) ||
        NOT_MEASURED.test(cell) ||
        (NUMBER.test(cell) && normalizeIcpUnit(cells[i + 1] ?? "") !== null)),
  );
}

function number(token: string, name: string): string {
  // a thousands separator cannot be told from a decimal point: refused
  if (!NUMBER.test(token) || /^[1-9]\d{0,2}\.\d{3}$/.test(token))
    throw new IcpReadError("NUMBER_FORMAT", name);
  return token;
}

/** One row; `null` when the laboratory did not measure it. */
function rowOf(
  cells: readonly string[],
  at: number,
  groupCode: IcpOrganicGroup,
): IcpParsedOrganicRow | null {
  const name = cells.slice(0, at).join(" ");
  const rest = cells.slice(at);
  const measured = rest.shift()!;
  if (NOT_MEASURED.test(measured)) return null;
  const notDetected = NOT_DETECTED.test(measured);
  let unit: string | null = null;
  if (!notDetected) {
    unit = normalizeIcpUnit(rest.shift() ?? "");
    if (!unit) throw new IcpReadError("UNKNOWN_UNIT", name);
  }

  let ideal: string | null = null;
  let idealNotDetected = false;
  if (rest.length === 1 && NOT_DETECTED.test(rest[0]!)) idealNotDetected = true;
  else {
    const idealUnit = normalizeIcpUnit(rest.pop() ?? "");
    // a mg/l beside a µg/l would be a thousandfold doubt
    if (!idealUnit || (unit && idealUnit !== unit) || rest.length > 1)
      throw new IcpReadError("AMBIGUOUS_ROWS", name);
    unit = idealUnit;
    if (rest.length) ideal = number(rest[0]!, name);
  }
  return {
    groupCode,
    name,
    value: notDetected ? null : number(measured, name),
    notDetected,
    // a row with neither a value nor an ideal amount prints no unit: the report's own
    unit: unit ?? "µg/l",
    ideal,
    idealNotDetected,
  };
}

function rowsOf(lines: readonly string[]): {
  rows: IcpParsedOrganicRow[];
  notMeasured: number;
} {
  const trimmed = lines.map((l) => l.trim()).filter((l) => l !== "");
  const first = trimmed.findIndex((l) => HEADER.test(l)) - 1;
  if (first < 0) throw new IcpReadError("TOO_FEW_ROWS");
  const body = trimmed.slice(first);
  const rows: IcpParsedOrganicRow[] = [];
  const seen = new Set<string>();
  let group: IcpOrganicGroup | null = null;
  let ended = false;
  let notMeasured = 0;
  // the row just read was not measured: a second line of its name belongs to no row we keep
  let unmeasuredName = false;
  for (let i = 0; i < body.length; i++) {
    const line = body[i]!;
    if (END.test(line)) {
      ended = true;
      break;
    }
    if (HEADER.test(line) || PAGE.test(line)) continue;
    if (HEADER.test(body[i + 1] ?? "")) {
      group = GROUPS[line.toLowerCase()] ?? null;
      if (!group) throw new IcpReadError("AMBIGUOUS_ROWS", line);
      continue;
    }
    // the second line of a wrapped name: "(DMSP)"
    const last = rows.at(-1);
    if ((last || unmeasuredName) && /^\([^|]+\)$/.test(line)) {
      if (!unmeasuredName) last!.name = `${last!.name} ${line}`;
      continue;
    }
    const cells = cellsOf(line);
    const at = organicValueAt(cells);
    if (at < 0 || !group) throw new IcpReadError("AMBIGUOUS_ROWS", cells[0]);
    const row = rowOf(cells, at, group);
    unmeasuredName = !row;
    if (!row) {
      notMeasured++;
      continue;
    }
    if (seen.has(row.name)) throw new IcpReadError("AMBIGUOUS_ROWS", row.name);
    seen.add(row.name);
    rows.push(row);
  }
  if (!ended || rows.length < MIN_ROWS) throw new IcpReadError("TOO_FEW_ROWS");
  return { rows, notMeasured };
}

export const oceamoOrganicIcpAdapter: IcpLabAdapter = {
  key: "oceamo-organic",
  laboratoryCode: LABORATORY_CODE,

  matches(lines) {
    return (
      lines.some((l) => /\boceamo\b/i.test(l)) &&
      lines.some((l) => /^Targeted Analysis$/i.test(l.trim()))
    );
  },

  parse(lines): IcpParsedReport {
    let reportNumber: string | null = null;
    for (const line of lines) {
      const m = /^Analysis No:\s*\|\s*(OMS\d{4,9})\b/i.exec(line);
      if (m) reportNumber = m[1]!;
    }
    if (!reportNumber) throw new IcpReadError("NO_REPORT_NUMBER");
    return {
      laboratoryCode: LABORATORY_CODE,
      reportNumber,
      sampleNumber: null,
      sampledAt: oceamoDay(lines, /^Date of Sampling:/i),
      arrivedAt: oceamoDay(lines, /^Date of Analysis:/i),
      results: [],
      organic: { ...rowsOf(lines), letter: readOceamoLetter(lines) },
    };
  },

  // the whole line names the row here: "Atrazine - desethyl" is not "Atrazine"
  readMarks: (bytes) =>
    readOceamoMarks(bytes, (texts, wrapped) => {
      const at = organicValueAt(texts);
      if (at < 0) return null;
      return [...texts.slice(0, at), ...(wrapped ? [wrapped] : [])].join(" ");
    }),
  readScreening: readOceamoScreening,
};
