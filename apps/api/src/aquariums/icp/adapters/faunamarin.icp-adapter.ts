import {
  ICP_REQUIRED_TANK_ELEMENTS,
  IcpReadError,
  normalizeIcpUnit,
  type IcpLabAdapter,
  type IcpParsedReport,
  type IcpParsedResult,
  type IcpParsedSampleKind,
} from "../icp-lab-adapter.js";

/**
 * FAUNA MARIN ICP LAB, "Reef ICP Total" (task os-icp-faunamarin). Everything that is Fauna Marin's is in this file.
 *
 * THE IDENTITY OF A REPORT IS THE ANALYSIS NUMBER (341202), NOT THE SAMPLE NUMBER (21600340): a re-analysis of the same sample gets
 * another analysis number and is rightly another report (barracuda, plan review 70482). The sample number is kept next to it.
 *
 * WHAT THE PDF LOOKS LIKE (measured on the 5-page sample of 2026-11-23, from its text lines):
 *   - the cells of a table row are separated by a `|` token, and a row is: name | symbol | VALUE | lower limit | `- target -` | upper limit
 *     | the previous measurement. A limit may be missing, and a value or a limit may be `n.d.` (not detected); an upper-limit-only
 *     range reads `n.d. | - | max. 1,9`. A polyatomic ion's symbol breaks into cells ("SO" | "4"): the subscript is a cell of its own.
 *   - THE DATES ARE MONTH-DAY-YEAR (11-23-2026), not day-month. A swap is caught again by the common check (sampling <= arrival <= today).
 *   - THE NUMBER FORMAT IS FIXED HERE: digits, a decimal COMMA, no thousands separator ("11391", "4,56"). Anything else that looks like
 *     a number ("11.391", "1,453,2") is a failure: 11.391 and 1,453 are ambiguous, and a guess would be a thousandfold error.
 *   - the tables: "basic values" (salinity, pH, KH, conductivity), the absolute element tables (titles with "elements" or "macro
 *     nutrients"), and the reverse-osmosis water table. The other tables ("values" relative to the salinity, the "organic" ratios)
 *     repeat the same element names with other numbers: their rows are NOT results and are never read. A table starts at its header
 *     line ("reference range measured"); the title above it says which table it is.
 *   - the unit of an element table is in the title (mg/l or µg/l), and a line of its own can change it inside the table.
 * The page 5 dosing advice is not read (a recommendation is a separate decision).
 */
const LABORATORY_CODE = "FAUNAMARIN";

const SYMBOLS = new Set(
  (
    "Na K Mg Ca Sr B Br Cl F I S P Si Li Al Ba Cr Co Cu Fe Pb Mn Mo Ni Se V Zn Cd Hg As Sn Ti Sb Ag Au Pt W U Tl Zr Ce La Nd Be Bi Cs Ga Ge " +
    "Hf In Nb Rb Re Rh Ru Sc Ta Te Th Y Yb Dy Er Eu Gd Ho Lu Pr Pm Sm Tb Tm"
  ).split(" "),
);

type SectionKind = "BASIC" | "ELEMENTS" | "OSMOSIS" | "SKIP";

/** `n.d.`, or a number in the fixed format; `undefined` for a word; a failure for something that looks like a number but is not one. */
const ND = "ND" as const;
function item(token: string): string | typeof ND | undefined {
  if (/^n\.d\.?$/i.test(token)) return ND;
  if (/^\d+(,\d+)?$/.test(token)) return token.replace(",", ".");
  if (/^[<>]?\s?\d[\d.,]*$/.test(token) && /[.,]/.test(token))
    throw new IcpReadError("NUMBER_FORMAT");
  return undefined;
}

/**
 * THE TOKENS OF A ROW'S VALUE PART: a number (as text), `n.d.`, a dash, or the "max." marker of an upper-limit-only range. The limits
 * are read from the DASHES, never from how many numbers there are (barracuda, review of #3423): a row may or may not carry the
 * previous measurement, and a count-based reading would then take it for a limit.
 */
type Tok = { t: "NUM"; v: string } | { t: "ND" } | { t: "DASH" } | { t: "MAX" };

/** Name keywords of the polyatomic rows: their symbol is split over cells, so the NAME decides. */
function polyatomicCode(name: string): string | null {
  if (/\bsul(ph|f)ate\b/i.test(name)) return "SO4";
  if (/\bnitrate\b/i.test(name)) return "NO3";
  if (/\bnitrite\b/i.test(name)) return "NO2";
  if (/\bsilicate\b/i.test(name)) return "SIO2";
  if (/phosphate/i.test(name))
    return /ortho/i.test(name) ? "PO4_ORTHO" : "PO4_TOTAL";
  return null;
}

interface Row {
  code: string;
  /** whether the code came from a polyatomic name (its first cell is the subscript) */
  polyatomic: boolean;
  /** the tokens right of the label, in order; words are dropped */
  tokens: Tok[];
}

/** One table row: the code and the items after the label, or `null` when the line is no row. */
function rowOf(line: string, kind: SectionKind): Row | null {
  const cells = line
    .split("|")
    .map((c) => c.trim())
    .filter((c) => c !== "");
  if (cells.length < 3) return null;
  let code: string | null = null;
  let polyatomic = false;
  let from = 0;
  if (kind === "BASIC") {
    // salinity / pH / KH / conductivity have no symbol cell: the label decides
    const label = cells[0]!;
    const whole = cells.join(" ");
    if (/salinity/i.test(label) && /psu/i.test(whole)) code = "SALINITY";
    else if (/^ph\b/i.test(label) && !/4[.,]3/.test(whole)) code = "PH";
    else if (/conductiv/i.test(whole) && /mS\/cm/i.test(whole))
      code = "CONDUCTIVITY";
    else if (/dkh/i.test(whole)) code = "KH";
    from = 1;
  } else {
    const named = polyatomicCode(cells[0]!);
    if (named) {
      code = named;
      polyatomic = true;
      from = 1;
    } else {
      const at = cells.findIndex((c, i) => i >= 1 && i <= 3 && SYMBOLS.has(c));
      if (at > 0) {
        code = cells[at]!;
        from = at + 1;
      }
    }
  }
  if (!code) return null;
  const tokens: Tok[] = [];
  const values = () => tokens.filter((t) => t.t === "NUM" || t.t === "ND");
  for (const cell of cells.slice(from)) {
    // a polyatomic ion's subscript ("SO" | "4") is a cell of its own with a single digit, before the value
    if (polyatomic && values().length === 0 && /^\d$/.test(cell)) continue;
    for (const token of cell.split(/\s+/)) {
      if (/^[-–]$/.test(token)) tokens.push({ t: "DASH" });
      else if (/^max\.?$/i.test(token)) tokens.push({ t: "MAX" });
      else {
        const parsed = item(token);
        if (parsed === ND) tokens.push({ t: "ND" });
        else if (parsed !== undefined) tokens.push({ t: "NUM", v: parsed });
      }
    }
  }
  return values().length === 0 ? null : { code, polyatomic, tokens };
}

/**
 * A ROW'S VALUE PART INTO VALUE AND LIMITS, by the dashes:
 *
 *     value  lower  -  [target  -]  [max.]  upper  [previous measurement]
 *
 * Before the first dash: the value and the lower limit (a basic row may carry a reference temperature before them: the last two
 * count). Between two dashes: the target. After the last dash: the upper limit, and then, if there is one more number, the
 * previous measurement, which is dropped. Without a dash a row has a value and nothing else (the "n.d." that may follow it is no
 * limit). More numbers than this allows is AMBIGUOUS_ROWS: never a guess, and never a previous measurement taken for a limit.
 */
function resultOf(
  row: Row,
  basic: boolean,
  sampleKind: IcpParsedSampleKind,
  unit: string,
): IcpParsedResult {
  const ambiguous = () => new IcpReadError("AMBIGUOUS_ROWS", row.code);
  const isValue = (t: Tok): t is Extract<Tok, { t: "NUM" | "ND" }> =>
    t.t === "NUM" || t.t === "ND";
  const text = (t: Tok | undefined) => (t && t.t === "NUM" ? t.v : null);
  const dash = row.tokens.findIndex((t) => t.t === "DASH");
  let first: Tok | undefined;
  let minimum: string | null = null;
  let target: string | null = null;
  let maximum: string | null = null;
  if (dash < 0) {
    const values = row.tokens.filter(isValue);
    if (values.length > 2) throw ambiguous();
    first = values[0];
  } else {
    let before = row.tokens.slice(0, dash).filter(isValue);
    if (basic && before.length > 2) before = before.slice(-2);
    if (before.length === 0 || before.length > 2) throw ambiguous();
    first = before[0];
    minimum = text(before[1]);
    let after = row.tokens.slice(dash + 1);
    const second = after.findIndex((t) => t.t === "DASH");
    if (second >= 0) {
      const middle = after.slice(0, second).filter(isValue);
      if (middle.length > 1) throw ambiguous();
      target = text(middle[0]);
      after = after.slice(second + 1);
    }
    const rest = after.filter(isValue);
    if (rest.length > 2 || after.some((t) => t.t === "DASH")) throw ambiguous();
    maximum = text(rest[0]);
  }
  const notDetected = first?.t === "ND";
  return {
    sampleKind,
    elementCode: row.code,
    value: first?.t === "NUM" ? first.v : null,
    notDetected,
    unit,
    minimum,
    maximum,
    target,
  };
}

const BASIC_UNITS: Readonly<Record<string, string>> = {
  SALINITY: "psu",
  PH: "",
  KH: "°dKH",
  CONDUCTIVITY: "mS/cm",
};

const HEADER = (line: string) =>
  /reference/i.test(line) && /range/i.test(line) && /measured/i.test(line);

/**
 * WHICH TABLE A HEADER OPENS, from the title line right above it (measured: the relative-values table's title says "values", the
 * absolute tables' titles say "elements" or "macro nutrients", the ratio table's says "organic"; the line two above can belong to the
 * previous table's footnote and says "values" too, so only the line directly above decides).
 */
function sectionKindOf(title: string): SectionKind {
  if (/osmosis/i.test(title)) return "OSMOSIS";
  if (/basic/i.test(title)) return "BASIC";
  if (/\bvalues\b|\borganic\b|\bratios?\b/i.test(title)) return "SKIP";
  if (/elements|macro\s+nutrients/i.test(title)) return "ELEMENTS";
  return "SKIP";
}

/** The unit as the titles print it: `mg/Liter`, `μg/Liter` (also `mg/l`, `ug/l`). */
const UNIT_IN_LINE = /(?:^|[^\w/])(mg|[µμu]g)\/l(?:iter|itre)?(?!\w)/gi;

/** Every distinct unit a line names (normalised). */
function unitsIn(line: string): Set<string> {
  const found = new Set<string>();
  for (const match of line.matchAll(UNIT_IN_LINE)) {
    const unit = normalizeIcpUnit(`${match[1]}/l`);
    if (unit) found.add(unit);
  }
  return found;
}

/**
 * THE UNIT OF AN ELEMENT TABLE: from the title line directly above its header and from the header line itself, and from nowhere else
 * (barracuda, review of #3423: the line two above can be the PREVIOUS table's footnote, and a µg/Liter there must not beat the
 * title's mg/Liter: a thousandfold error on a trace element, where no plausibility check stands). No unit there, or two different
 * ones, is `null`: the first row of the table then fails with UNKNOWN_UNIT.
 */
function tableUnit(title: string, header: string): string | null {
  const units = new Set([...unitsIn(title), ...unitsIn(header)]);
  return units.size === 1 ? [...units][0]! : null;
}

function dayOf(match: RegExpExecArray): string | null {
  // MONTH-DAY-YEAR (the laboratory's own order)
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return `${match[3]}-${match[1]}-${match[2]}`;
}

export const faunaMarinIcpAdapter: IcpLabAdapter = {
  key: "faunamarin",
  laboratoryCode: LABORATORY_CODE,

  matches(lines) {
    return (
      lines.some((l) => /fauna\s*marin/i.test(l)) &&
      lines.some((l) => /reef\s*icp/i.test(l))
    );
  },

  /*
    THE PLAIN "REEF ICP" MEASURES NO CHLORIDE (card a3a7da21, measured on a plain sample: no chlorine row at all). The package is
    what the report calls itself in its upgrade offer ("Upgrade options for a Reef ICP:" against "... a Reef ICP Total:"),
    never guessed from the missing row; anything else is held to the full set.
  */
  requiredTankElements(lines) {
    const text = lines.map((line) => line.replace(/\s*\|\s*/g, " "));
    const plain =
      text.some((l) => /upgrade options for a reef\s*icp\s*:/i.test(l)) &&
      !text.some((l) => /reef\s*icp\s*total/i.test(l));
    return plain
      ? ICP_REQUIRED_TANK_ELEMENTS.filter((code) => code !== "Cl")
      : ICP_REQUIRED_TANK_ELEMENTS;
  },

  parse(lines): IcpParsedReport {
    const firstHeader = lines.findIndex(HEADER);
    const head = firstHeader < 0 ? lines : lines.slice(0, firstHeader);

    let sampleNumber: string | null = null;
    let reportNumber: string | null = null;
    for (const line of head) {
      if (/\d{2}-\d{2}-\d{4}/.test(line)) continue;
      if (sampleNumber === null && /sample/i.test(line)) {
        const m = /\b(\d{7,9})\b/.exec(line);
        if (m) sampleNumber = m[1]!;
      }
    }
    for (const line of head) {
      if (reportNumber === null && /analy[sz]/i.test(line)) {
        const m = [...line.matchAll(/\b(\d{5,7})\b/g)].find(
          (x) => x[1] !== sampleNumber,
        );
        if (m) reportNumber = m[1]!;
      }
    }
    if (!sampleNumber) throw new IcpReadError("NO_SAMPLE_NUMBER");
    if (!reportNumber) throw new IcpReadError("NO_REPORT_NUMBER");

    const days: string[] = [];
    for (const line of head)
      for (const m of line.matchAll(/(\d{2})-(\d{2})-(\d{4})/g)) {
        const day = dayOf(m as unknown as RegExpExecArray);
        if (!day) throw new IcpReadError("DATE_UNREADABLE");
        days.push(day);
      }
    if (days.length < 2) throw new IcpReadError("DATE_UNREADABLE");
    const [sampledAt, arrivedAt] = days as [string, string];

    const results: IcpParsedResult[] = [];
    const seen = new Map<string, IcpParsedResult>();
    let kind: SectionKind = "SKIP";
    let unit: string | null = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (HEADER(line)) {
        const title = lines[i - 1] ?? "";
        kind = sectionKindOf(title);
        unit =
          kind === "ELEMENTS" || kind === "OSMOSIS"
            ? tableUnit(title, line)
            : null;
        continue;
      }
      if (kind === "SKIP") continue;
      const row = rowOf(line, kind);
      if (!row) {
        // a line of its own can change the unit inside an element table
        if (kind !== "BASIC") {
          const named = unitsIn(line);
          // a line that names exactly one unit and no number (the osmosis table's "in μg/Liter"); two units on it is a doubt, not a change
          if (!/\d/.test(line.replace(UNIT_IN_LINE, "")))
            unit =
              named.size === 1 ? [...named][0]! : named.size > 1 ? null : unit;
        }
        continue;
      }
      const basic = kind === "BASIC";
      const rowUnit = basic ? (BASIC_UNITS[row.code] ?? "") : unit;
      if (rowUnit === null) throw new IcpReadError("UNKNOWN_UNIT", row.code);
      const sampleKind: IcpParsedSampleKind =
        kind === "OSMOSIS" ? "RO_WATER" : "TANK";
      const result = resultOf(row, basic, sampleKind, rowUnit);
      const key = `${sampleKind}:${result.elementCode}`;
      const earlier = seen.get(key);
      if (earlier) {
        // the same element twice in one sample with other numbers: ambiguous, never "first wins"
        if (
          earlier.value !== result.value ||
          earlier.notDetected !== result.notDetected
        )
          throw new IcpReadError("AMBIGUOUS_ROWS", key);
        continue;
      }
      seen.set(key, result);
      results.push(result);
    }

    return {
      laboratoryCode: LABORATORY_CODE,
      reportNumber,
      sampleNumber,
      sampledAt,
      arrivedAt,
      results,
    };
  },
};
