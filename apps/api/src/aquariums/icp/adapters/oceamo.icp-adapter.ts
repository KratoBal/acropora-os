import {
  IcpReadError,
  normalizeIcpUnit,
  type IcpLabAdapter,
  type IcpParsedReport,
  type IcpParsedResult,
  type IcpParsedSampleKind,
} from "../icp-lab-adapter.js";
import { readOceamoMarks } from "./oceamo-marks.js";

/**
 * OCEAMO'S ICP REPORT (card d9f9761f). Everything that is Oceamo's is in this file.
 *
 * WHAT THE PDF LOOKS LIKE (measured on one 4-page sample of 2026-12-18, from its text lines):
 *   - a table is a title line ("Main Elements"), a header ("Parameter | Measured Value | Ideal Value | Rating") and rows of
 *     name | value | unit | ideal | unit. A value that was not detected is "n.n." and has NO unit after it; "n.b" means not measured.
 *   - the ideal is a single number (a target), "a - b", "< b", or "n.n." (ideally nothing: no limit is stored).
 *   - a table may run over the page footer and go on without a second header.
 *   - THE DATES ARE DAY.MONTH.YEAR. There is no sample number and no arrival date: the analysis date stands in the arrival's place
 *     (sampling <= analysis <= today).
 *   - values use a decimal point, some ideal ranges a decimal comma, neither a thousands separator: a number that could carry one
 *     ("10.800") is a failure, never a guess.
 *   - the tables end at the legend of the colour marks; the letter and the dosing advice after it are not read.
 * The colour mark of a row ("Rating") is a picture beside it, not text: `oceamo-marks.ts` reads it from the drawing. It is never
 * worked out from the ideal (the laboratory marks some values outside its own range as fine).
 *
 * STRICT: between the first table and the legend every line must be a title, a header, the page footer or a known row. One sample is
 * not the whole layout, so anything else stops the reading instead of being left out.
 */
const LABORATORY_CODE = "OCEAMO";

const CODES: Readonly<Record<string, string>> = {
  salinity: "SALINITY",
  "alkalinity (kh)": "KH",
  sac254: "SAC254",
  calcium: "Ca",
  boron: "B",
  bromide: "Br",
  chloride: "Cl",
  potassium: "K",
  magnesium: "Mg",
  sodium: "Na",
  strontium: "Sr",
  sulfate: "SO4",
  barium: "Ba",
  chromium: "Cr",
  cobalt: "Co",
  iron: "Fe",
  fluoride: "F",
  iodine: "I",
  copper: "Cu",
  lithium: "Li",
  manganese: "Mn",
  molybdenum: "Mo",
  nickel: "Ni",
  rubidium: "Rb",
  selenium: "Se",
  vanadium: "V",
  zinc: "Zn",
  tin: "Sn",
  aluminium: "Al",
  bismuth: "Bi",
  lead: "Pb",
  mercury: "Hg",
  antimony: "Sb",
  titanium: "Ti",
  cadmium: "Cd",
  uranium: "U",
  beryllium: "Be",
  arsenic: "As",
  lanthanum: "La",
  thallium: "Tl",
  "phosphate (photometric)": "PO4_ORTHO",
  "total phosphorus (icp)": "P",
  phosphorus: "P",
  nitrate: "NO3",
  nitrite: "NO2",
  silicon: "Si",
};

const TABLES: Readonly<Record<string, IcpParsedSampleKind>> = {
  "main parameters": "TANK",
  "main elements": "TANK",
  "trace elements": "TANK",
  pollutants: "TANK",
  nutrients: "TANK",
  osmose: "RO_WATER",
};

const cellsOf = (line: string) =>
  line
    .split("|")
    .map((c) => c.trim())
    .filter((c) => c !== "");

const HEADER = (line: string) =>
  /^Parameter\s*\|\s*Measured Value\s*\|\s*Ideal Value/i.test(line);
const FOOTER = (line: string) =>
  /^Advanced Reef Chemistry\b/i.test(line) || /^===.*===$/.test(line);
const LEGEND = (line: string) =>
  /^(no action required|interpretation)\b/i.test(line);

const NOT_DETECTED = /^n\.n\.?$/i;
const NOT_MEASURED = /^n\.b\.?$/i;

/** The name of a row's first cell, without the osmosis mark. */
const nameOf = (cells: readonly string[]) =>
  (cells[0] ?? "").replace(/\s*\(RO\)$/i, "").toLowerCase();

/** A line that would be a result row: a known name with a value and a unit (the letter and the advice have neither shape). */
const isKnownRow = (line: string) => {
  const cells = cellsOf(line);
  return cells.length >= 3 && CODES[nameOf(cells)] !== undefined;
};

/** A decimal as text with a "." point; anything that may hide a thousands separator is a failure. */
function number(token: string, code: string): string {
  if (!/^\d+([.,]\d+)?$/.test(token) || /^[1-9]\d{0,2}[.,]\d{3}$/.test(token))
    throw new IcpReadError("NUMBER_FORMAT", code);
  return token.replace(",", ".");
}

/** The units of the main parameters are not element units; SAC254 is printed as "m | - | 1". */
function unitOf(text: string, code: string): string {
  if (text === "1/m") return "1/m";
  const unit = normalizeIcpUnit(text);
  if (!unit) throw new IcpReadError("UNKNOWN_UNIT", code);
  return unit;
}

/** One row of a table, `null` when the laboratory did not measure it. */
function resultOf(
  cells: readonly string[],
  code: string,
  sampleKind: IcpParsedSampleKind,
): IcpParsedResult | null {
  const rest = cells
    .slice(1)
    .join(" ")
    .replace(/(^|\s)m\s*-\s*1(?=\s|$)/g, "$11/m")
    .split(/\s+/);
  const unit = unitOf(rest.pop() ?? "", code);
  const measured = rest.shift() ?? "";
  if (NOT_MEASURED.test(measured)) return null;
  const notDetected = NOT_DETECTED.test(measured);
  const value = notDetected ? null : number(measured, code);
  // a measured value carries its own unit, and it must be the ideal's: a mg/l beside a µg/l is a thousandfold doubt
  if (!notDetected && unitOf(rest.shift() ?? "", code) !== unit)
    throw new IcpReadError("AMBIGUOUS_ROWS", code);

  const ideal = rest.join(" ");
  let minimum: string | null = null;
  let target: string | null = null;
  let maximum: string | null = null;
  const range = /^(\S+) - (\S+)$/.exec(ideal);
  const upper = /^< ?(\S+)$/.exec(ideal);
  if (range) {
    minimum = number(range[1]!, code);
    maximum = number(range[2]!, code);
  } else if (upper) maximum = number(upper[1]!, code);
  else if (/^\S+$/.test(ideal)) {
    if (!NOT_DETECTED.test(ideal)) target = number(ideal, code);
  } else throw new IcpReadError("AMBIGUOUS_ROWS", code);

  return {
    sampleKind,
    elementCode: code,
    value,
    notDetected,
    unit,
    minimum,
    maximum,
    target,
  };
}

/** `DD.MM.YYYY` in the line that starts with the label, as `YYYY-MM-DD`. */
function dayAfter(lines: readonly string[], label: RegExp): string {
  const line = lines.find((l) => label.test(l)) ?? "";
  const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(line);
  if (!m) throw new IcpReadError("DATE_UNREADABLE");
  const [, day, month, year] = m as unknown as [string, string, string, string];
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  )
    throw new IcpReadError("DATE_UNREADABLE");
  return `${year}-${month}-${day}`;
}

export const oceamoIcpAdapter: IcpLabAdapter = {
  key: "oceamo",
  laboratoryCode: LABORATORY_CODE,
  readMarks: (bytes) =>
    readOceamoMarks(bytes, (name) => {
      const code = CODES[nameOf([name])];
      if (!code) return null;
      return `${/\(RO\)$/i.test(name) ? "RO_WATER" : "TANK"}:${code}`;
    }),

  // the organic report is Oceamo's too and has none of the element tables: it is not this adapter's
  matches(lines) {
    return (
      lines.some((l) => /\boceamo\b/i.test(l)) &&
      lines.some((l) => /^main elements$/i.test(l.trim()))
    );
  },

  parse(lines): IcpParsedReport {
    let reportNumber: string | null = null;
    for (const line of lines) {
      const m = /^Analysis No:\s*\|\s*(OC\d{4,9})\b/i.exec(line);
      if (m) reportNumber = m[1]!;
    }
    if (!reportNumber) throw new IcpReadError("NO_REPORT_NUMBER");
    const sampledAt = dayAfter(lines, /^Date of Sampling:/i);
    const arrivedAt = dayAfter(lines, /^Date of Analysis:/i);

    const results: IcpParsedResult[] = [];
    const seen = new Set<string>();
    let kind: IcpParsedSampleKind | null = null;
    const first = lines.findIndex((l) => TABLES[l.trim().toLowerCase()]);
    const body = first < 0 ? [] : lines.slice(first).map((l) => l.trim());
    for (let i = 0; i < body.length; i++) {
      const line = body[i]!;
      if (LEGEND(line)) {
        // the legend ends the tables: a table, or rows carried over a page without a header, would be lost without a word
        if (body.slice(i).some((l) => HEADER(l) || isKnownRow(l)))
          throw new IcpReadError("AMBIGUOUS_ROWS", "rows after the legend");
        break;
      }
      if (line === "" || HEADER(line) || FOOTER(line)) continue;
      const table: IcpParsedSampleKind | undefined = TABLES[line.toLowerCase()];
      if (table) {
        kind = table;
        continue;
      }
      const cells = cellsOf(line);
      const code = CODES[nameOf(cells)];
      if (!code || !kind || cells.length < 3)
        throw new IcpReadError("AMBIGUOUS_ROWS", cells[0]);
      const key = `${kind}:${code}`;
      if (seen.has(key)) throw new IcpReadError("AMBIGUOUS_ROWS", key);
      seen.add(key);
      const result = resultOf(cells, code, kind);
      if (result) results.push(result);
    }

    return {
      laboratoryCode: LABORATORY_CODE,
      reportNumber,
      sampleNumber: null,
      sampledAt,
      arrivedAt,
      results,
    };
  },
};
