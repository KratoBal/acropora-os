/**
 * THE LABORATORY'S ICP REPORT, READ FROM ITS PDF TEXT (task os-icp-faunamarin, slice 1).
 *
 * One adapter per laboratory, the same shape as the supplier invoice adapters (`SUPPLIER_PDF_ADAPTERS`): a stable `key`, `matches(lines)`
 * decides from the CONTENT whether the report is this lab's, `parse(lines)` returns the report or throws an `IcpReadError` with one code
 * of the closed list below. The lines come from `pdfTextLines`. It is NOT the supplier adapter: that one returns an invoice, this one a
 * measurement; only the form is shared.
 *
 * A reading is all or nothing: a failure writes nothing (a half-read report would be a wrong report), and the code is what the surface
 * shows next to the kept document (`IcpDocumentRead.reasonCode`). THE LIST OF CODES lives in `@acropora/types` (`ICP_READ_FAILURES`): the
 * surface says each one in Hungarian from there.
 */
import {
  ICP_READ_FAILURES,
  type IcpLabRating,
  type IcpOrganicGroup,
  type IcpReadFailure,
} from "@acropora/types";

export { ICP_READ_FAILURES, type IcpReadFailure };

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
  /** the laboratory's colour mark, where the report's picture could be tied to this row */
  labRating?: IcpLabRating | null;
}

/** One row of a targeted organic analysis. */
export interface IcpParsedOrganicRow {
  groupCode: IcpOrganicGroup;
  /** the laboratory's own name of the substance */
  name: string;
  /** A decimal as text; `null` ONLY when `notDetected`. */
  value: string | null;
  notDetected: boolean;
  unit: string;
  /** the laboratory's ideal amount; `null` where it prints none, or where the ideal is "not detected" */
  ideal: string | null;
  idealNotDetected: boolean;
  labRating?: IcpLabRating | null;
}

/** A substance of a wider search: its SIGNAL STRENGTH, which is not an amount. */
export interface IcpParsedScreeningHit {
  name: string;
  category: string | null;
  signal: string;
}

export interface IcpParsedReport {
  laboratoryCode: string;
  /** The lab's ANALYSIS number, the report's identity (a re-analysis of the same sample is another report). */
  reportNumber: string;
  /** `null` when the laboratory gives none (Oceamo). */
  sampleNumber: string | null;
  /** `YYYY-MM-DD`; `null` when the laboratory prints none (Modern Reef): the person who uploads gives it, it is never guessed. */
  sampledAt: string | null;
  /** `YYYY-MM-DD`: when the sample reached the laboratory, or, where it prints no such day, the day of the analysis */
  arrivedAt: string;
  results: IcpParsedResult[];
  /** present on an ORGANIC report only, which has no element results */
  organic?: {
    rows: IcpParsedOrganicRow[];
    /** rows the laboratory did not measure: left out of `rows`, only counted */
    notMeasured: number;
    /** filled after the text is read, from the page (`readScreening`) */
    screening?: IcpParsedScreeningHit[];
    /** the laboratory's letter, names masked; null where it could not be taken safely */
    letter?: string | null;
  };
}

export interface IcpLabAdapter {
  /** Short, stable name for logs and tests. */
  readonly key: string;
  readonly laboratoryCode: string;
  matches(lines: readonly string[]): boolean;
  parse(lines: readonly string[]): IcpParsedReport;
  /** The main elements THIS report's package measures; without it the full set is required. */
  requiredTankElements?(lines: readonly string[]): readonly string[];
  /**
   * The colour marks of the rows, read from the PDF's pictures (they are not in the text), keyed `${sampleKind}:${elementCode}`, on
   * an organic report by the substance's name. A row whose mark is doubtful is absent; a failure here never fails the reading.
   */
  readMarks?(bytes: Uint8Array): Promise<ReadonlyMap<string, IcpLabRating>>;
  /** The wider search of an organic report, read by the place of its texts. It is data of the report: a failure here FAILS the reading. */
  readScreening?(bytes: Uint8Array): Promise<IcpParsedScreeningHit[]>;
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
  // a basic row with a reference temperature but no lower limit would take the temperature for the value (barracuda, #3423 review)
  CONDUCTIVITY: { unit: "mS/cm", min: 30, max: 70 },
  PH: { unit: "", min: 6.5, max: 9.5 },
  KH: { unit: "°dKH", min: 2, max: 20 },
};

/** The elements without which a report is not a report: the six a full salt-water analysis carries (a smaller package may say fewer, `requiredTankElements`). */
export const ICP_REQUIRED_TANK_ELEMENTS = [
  "Na",
  "Mg",
  "Ca",
  "K",
  "Sr",
  "Cl",
] as const;
export const ICP_MIN_TANK_ROWS = 25;
