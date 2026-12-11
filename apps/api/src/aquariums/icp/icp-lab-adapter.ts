/**
 * THE LABORATORY'S ICP REPORT, READ FROM ITS PDF TEXT (task os-icp-faunamarin, slice 1).
 *
 * One adapter per laboratory, the same shape as the supplier invoice adapters (`SUPPLIER_PDF_ADAPTERS`): a stable `key`, `matches(lines)`
 * decides from the CONTENT whether the report is this lab's, `parse(lines)` returns the report or throws an `IcpReadError` with one code
 * of the closed list below. The lines come from `pdfTextLines`. It is NOT the supplier adapter: that one returns an invoice, this one a
 * measurement; only the form is shared.
 *
 * A reading is all or nothing: a failure writes nothing (a half-read report would be a wrong report), and the code is what the surface
 * shows next to the kept document (`IcpDocumentRead.reasonCode`).
 */
export const ICP_READ_FAILURES = [
  /** the PDF has no text layer (a scan): nothing to read */
  "NO_TEXT_LAYER",
  "UNKNOWN_LAB",
  "NO_SAMPLE_NUMBER",
  "NO_REPORT_NUMBER",
  /** a date that is missing, not a date, or against the order sampling <= arrival <= today (a day-month swap is caught here) */
  "DATE_UNREADABLE",
  /** fewer rows than a report has, or a main element missing */
  "TOO_FEW_ROWS",
  /** a number in a format the laboratory's adapter does not fix (11.391 / 1,453 are ambiguous) */
  "NUMBER_FORMAT",
  /** a section without a known unit (mg/l against µg/l is a thousandfold error) */
  "UNKNOWN_UNIT",
  /** a main element far outside what sea water can hold: a decimal-mark slip must not reach the report */
  "PLAUSIBILITY",
  /** the same element twice in one sample with different values */
  "AMBIGUOUS_ROWS",
  /** the reader's own limits (slice 2: the time and page limit of the synchronous read) */
  "TIMEOUT",
  "TOO_LARGE",
] as const;
export type IcpReadFailure = (typeof ICP_READ_FAILURES)[number];

export class IcpReadError extends Error {
  constructor(
    readonly code: IcpReadFailure,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "IcpReadError";
  }
}

/** The aquarium's own water, or the reverse-osmosis water the report measures next to it (the schema's `IcpSampleKind`). */
export type IcpParsedSampleKind = "TANK" | "RO_WATER";

export interface IcpParsedResult {
  sampleKind: IcpParsedSampleKind;
  elementCode: string;
  /** A decimal as text (a "." point); `null` ONLY when `notDetected` (the database CHECK says the same). */
  value: string | null;
  notDetected: boolean;
  unit: string;
  minimum: string | null;
  maximum: string | null;
  target: string | null;
}

export interface IcpParsedReport {
  laboratoryCode: string;
  /** The lab's ANALYSIS number, the report's identity (a re-analysis of the same sample is another report). */
  reportNumber: string;
  sampleNumber: string;
  /** `YYYY-MM-DD` */
  sampledAt: string;
  /** `YYYY-MM-DD`: when the sample reached the laboratory */
  arrivedAt: string;
  results: IcpParsedResult[];
}

export interface IcpLabAdapter {
  /** Short, stable name for logs and tests. */
  readonly key: string;
  readonly laboratoryCode: string;
  matches(lines: readonly string[]): boolean;
  parse(lines: readonly string[]): IcpParsedReport;
}

/**
 * THE UNITS A RESULT MAY HAVE, spelled the way the reports print them (normalised to the stored form). An unknown unit is a failure,
 * never a guess: mg/l and µg/l swapped is a thousandfold error.
 */
export function normalizeIcpUnit(text: string): string | null {
  const t = text.trim();
  if (/^mg\/l$/i.test(t)) return "mg/l";
  if (/^[µμu]g\/l$/i.test(t)) return "µg/l";
  if (/^psu$/i.test(t)) return "psu";
  if (/^mS\/cm$/i.test(t)) return "mS/cm";
  if (/^°?dKH$/i.test(t)) return "°dKH";
  return null;
}

/**
 * A MAIN ELEMENT'S SANE RANGE, per sample kind TANK and unit (barracuda, plan review 70482, point b). Wide on purpose: it catches a
 * decimal-mark slip (11.391 read as 11,391 is fine; 1,453 read as 1.453 is not), not a bad tank.
 */
export const ICP_PLAUSIBLE_TANK_RANGES: Readonly<
  Record<string, { unit: string; min: number; max: number }>
> = {
  Na: { unit: "mg/l", min: 5000, max: 15000 },
  Mg: { unit: "mg/l", min: 800, max: 2000 },
  Ca: { unit: "mg/l", min: 200, max: 700 },
  K: { unit: "mg/l", min: 100, max: 800 },
  Cl: { unit: "mg/l", min: 10000, max: 30000 },
  SALINITY: { unit: "psu", min: 20, max: 45 },
  PH: { unit: "", min: 6.5, max: 9.5 },
  KH: { unit: "°dKH", min: 2, max: 20 },
};

/** The elements without which a report is not a report: the six a salt-water analysis always carries. */
export const ICP_REQUIRED_TANK_ELEMENTS = [
  "Na",
  "Mg",
  "Ca",
  "K",
  "Sr",
  "Cl",
] as const;
export const ICP_MIN_TANK_ROWS = 25;
