import {
  ICP_REQUIRED_TANK_ELEMENTS,
  IcpReadError,
  normalizeIcpUnit,
  type IcpLabAdapter,
  type IcpParsedReport,
  type IcpParsedResult,
} from "../icp-lab-adapter.js";

/**
 * MODERN REEF'S WATER ANALYSIS, the full one and the "ICP Flex" package (card d9f9761f). Everything that is Modern Reef's is in this
 * file.
 *
 * WHAT THE PDF LOOKS LIKE (measured on one sample of each package, from the text lines and the page images):
 *   - THE LABORATORY'S NAME IS NOT IN THE TEXT (it is a picture): the report is recognised by its own head.
 *   - A ROW IS TWO LINES: "value unit | setpoint unit", then "SYMBOL | Name". The setpoint is a range "a - b unit" or one number.
 *   - decimals use a point, there is no thousands separator ("1.026 sg" is a number); a comma is a failure.
 *   - the report's identity is the BARCODE of the sample. The "Aquarium Id" is the tank's, the same on every report of it.
 *   - THERE IS NO SAMPLING DATE, only the "Last Result Date" ("19 June, 2026"): the sampling day is asked from the person who uploads.
 *   - "u." HAS NO LEGEND anywhere in the report, and the Flex package prints it for KH and pH, which a tank cannot lack. Whether it
 *     means "not measured" or "not detected" cannot be decided, so such a row is LEFT OUT (the detail page says so).
 *   - no dosing advice is printed; the colour bar beside a row is a picture and is not read.
 *
 * STRICT: between the first group and the end every line must be a group, a column header, a page number or a known row.
 */
const LABORATORY_CODE = "MODERNREEF";

const ELEMENTS =
  "Ca Cl B Br K Mg F Na S Sr Ba Co Cr Cu Fe I Li Mn Mo Ni Se V Zn P Si Al As Ag Be Bi Cd Ga Ge Hg La In Nb Pb Sb Sc Sn Te Ti Tl W Zr".split(
    " ",
  );
const CODES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(ELEMENTS.map((symbol) => [symbol, symbol])),
  PSU: "SALINITY",
  SG: "SG",
  "mS/cm": "CONDUCTIVITY",
  Kh: "KH",
  pH: "PH",
  CO2: "CO2",
  MRNU: "TURBIDITY",
  PARL: "PAR_LOSS",
  No3: "NO3",
  // computed from the phosphorus of the same report (39.28 µg/l P beside 0.12 mg/l): the total phosphate, not a photometric one
  Po4: "PO4_TOTAL",
};

/** The units that are not element concentrations, as printed and as stored. */
const OTHER_UNITS: Readonly<Record<string, string>> = {
  sg: "sg",
  pH: "",
  MRNU: "MRNU",
  "%": "%",
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const GROUP =
  /^(FUNDAMENTALS|MAJOR ELEMENTS|MINOR ELEMENTS|NUTRIENTS|POLLUTANTS) GROUP$/;
const COLUMNS = /^ANALYSIS\s*\|\s*(CALCULATED )?SETPOINT$/;
const PAGE = /^(\d+ \/ \d+|===.*===)$/;
const END = /^Powered by\b/i;

const cellsOf = (line: string) =>
  line
    .split("|")
    .map((c) => c.trim())
    .filter((c) => c !== "");

/** A group head, a column head or a row's label line: what a line of the report's data looks like. */
function isData(line: string): boolean {
  const cells = cellsOf(line);
  return (
    GROUP.test(line) ||
    COLUMNS.test(line) ||
    (cells.length === 2 && CODES[cells[0]!] !== undefined)
  );
}

function unitOf(text: string, code: string): string {
  const other = OTHER_UNITS[text];
  if (other !== undefined) return other;
  const unit = normalizeIcpUnit(text);
  if (!unit) throw new IcpReadError("UNKNOWN_UNIT", code);
  return unit;
}

function number(token: string, code: string): string {
  if (!/^\d+(\.\d+)?$/.test(token))
    throw new IcpReadError("NUMBER_FORMAT", code);
  return token;
}

/** One row from its two lines; `null` for a "u." row, which is left out. */
function resultOf(
  measured: string,
  setpoint: string,
  code: string,
): IcpParsedResult | null {
  const ideal = /^(\S+)(?: - (\S+))? (\S+)$/.exec(setpoint);
  if (!ideal) throw new IcpReadError("AMBIGUOUS_ROWS", code);
  const unit = unitOf(ideal[3]!, code);
  if (measured === "u.") return null;
  const value = /^(\S+) (\S+)$/.exec(measured);
  if (!value || unitOf(value[2]!, code) !== unit)
    throw new IcpReadError("AMBIGUOUS_ROWS", code);
  const range = ideal[2] !== undefined;
  return {
    sampleKind: "TANK",
    elementCode: code,
    value: number(value[1]!, code),
    notDetected: false,
    unit,
    minimum: range ? number(ideal[1]!, code) : null,
    maximum: range ? number(ideal[2]!, code) : null,
    target: range ? null : number(ideal[1]!, code),
  };
}

/** "Last Result Date: | 19 June, 2026" as `YYYY-MM-DD`. */
function resultDay(lines: readonly string[]): string {
  const m = lines
    .map((l) =>
      /^Last Result Date:\s*\|\s*(\d{1,2}) ([A-Za-z]+), (\d{4})$/.exec(l),
    )
    .find(Boolean);
  const month = m ? MONTHS.indexOf(m[2]!) + 1 : 0;
  if (!m || !month) throw new IcpReadError("DATE_UNREADABLE");
  const day = Number(m[1]);
  const date = new Date(Date.UTC(Number(m[3]), month - 1, day));
  if (date.getUTCDate() !== day) throw new IcpReadError("DATE_UNREADABLE");
  return `${m[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export const modernReefIcpAdapter: IcpLabAdapter = {
  key: "modernreef",
  laboratoryCode: LABORATORY_CODE,

  matches(lines) {
    return (
      lines.some((l) => /^(Reef|ICP Flex) Water Analysis$/.test(l.trim())) &&
      lines.some((l) => /^Aquarium Id:\s*R\d+/.test(l)) &&
      lines.some((l) => /^Setpoint Template:/.test(l))
    );
  },

  // the same main elements in both packages: the full set
  requiredTankElements: () => ICP_REQUIRED_TANK_ELEMENTS,

  parse(lines): IcpParsedReport {
    const barcode = lines
      .map((l) => /^Barcode:\s*\|\s*([A-Z0-9-]{10,40})$/.exec(l))
      .find(Boolean);
    if (!barcode) throw new IcpReadError("NO_REPORT_NUMBER");
    const arrivedAt = resultDay(lines);

    const results: IcpParsedResult[] = [];
    const seen = new Set<string>();
    const first = lines.findIndex((l) => GROUP.test(l.trim()));
    const body = (first < 0 ? [] : lines.slice(first))
      .map((l) => l.trim())
      .filter((l) => l !== "");
    for (let i = 0; i < body.length; i++) {
      const line = body[i]!;
      if (END.test(line)) {
        // rows after the end would be lost without a word
        if (body.slice(i + 1).some(isData))
          throw new IcpReadError("AMBIGUOUS_ROWS", line);
        break;
      }
      if (GROUP.test(line) || COLUMNS.test(line) || PAGE.test(line)) continue;
      const cells = cellsOf(line);
      const label = cellsOf(body[i + 1] ?? "");
      const code = label.length === 2 ? CODES[label[0]!] : undefined;
      if (cells.length !== 2 || !code)
        throw new IcpReadError("AMBIGUOUS_ROWS", line);
      i += 1;
      if (seen.has(code)) throw new IcpReadError("AMBIGUOUS_ROWS", code);
      seen.add(code);
      const result = resultOf(cells[0]!, cells[1]!, code);
      if (result) results.push(result);
    }

    return {
      laboratoryCode: LABORATORY_CODE,
      reportNumber: barcode[1]!,
      sampleNumber: null,
      sampledAt: null,
      arrivedAt,
      results,
    };
  },
};
