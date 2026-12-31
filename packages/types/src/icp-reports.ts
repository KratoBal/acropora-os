import type {
  IcpLetterView,
  IcpOrganicResultRow,
  IcpReportKind,
  IcpScreeningHitRow,
} from "./icp-organic.js";
import type { IcpReadFailure, IcpReadStatus } from "./icp-read.js";

/**
 * THE ICP MENU'S LIST AND ONE REPORT (task os-icp-faunamarin, card 8c0f2138). The list is made of the READING RECORDS, not only of the
 * reports: a document that could not be read is a row too, with its reason, so the failure shows where the staff looks and not only on
 * the aquarium's own page.
 */
export interface IcpReportListItem {
  /** the document the row is about; the key of the row */
  documentId: string;
  documentName: string;
  /** ISO moment of the upload */
  uploadedAt: string;
  aquariumId: string;
  aquariumName: string;
  customerName: string | null;
  /** a shared ReefClub aquarium: readable, and every read of it is logged for the colleague */
  reefClubShared: boolean;
  status: IcpReadStatus;
  /** the failure code of an UNREADABLE row, otherwise null */
  reasonCode: IcpReadFailure | null;
  /** the report the values went into; null unless READ */
  reportId: string | null;
  laboratoryCode: string | null;
  reportNumber: string | null;
  sampleNumber: string | null;
  /** `YYYY-MM-DD` */
  sampledAt: string | null;
  /** null where nothing was read out of the document */
  kind: IcpReportKind | null;
}

export interface IcpReportListResponse {
  items: IcpReportListItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

/** Where a value stands against the laboratory's own limits; null where no verdict is given (see `icpRangePosition`). */
export type IcpRangePosition = "BELOW" | "WITHIN" | "ABOVE" | "DETECTED";

export interface IcpReportResultRow {
  sampleKind: "TANK" | "RO_WATER";
  elementCode: string;
  /** null = the laboratory found none ("n.d."): never a zero */
  value: number | null;
  notDetected: boolean;
  unit: string;
  minimum: number | null;
  target: number | null;
  maximum: number | null;
  position: IcpRangePosition | null;
  /** the laboratory's own colour mark beside the row; null where the report has none or it cannot be tied to the row */
  labRating: IcpLabRating | null;
}

export interface IcpReportDetail {
  id: string;
  aquariumId: string;
  aquariumName: string;
  customerName: string | null;
  reefClubShared: boolean;
  laboratoryCode: string;
  reportNumber: string;
  sampleNumber: string | null;
  /** `YYYY-MM-DD` */
  sampledAt: string | null;
  documentId: string | null;
  documentName: string | null;
  kind: IcpReportKind;
  /** empty on an organic report */
  results: IcpReportResultRow[];
  /** empty on an inorganic one, as `screeningHits` */
  organicResults: IcpOrganicResultRow[];
  screeningHits: IcpScreeningHitRow[];
  /** the other sort of report of the same aquarium and sampling day, where there is one */
  companionReportId: string | null;
  /** rows of an organic report the laboratory did not measure; null where it was not counted */
  unmeasuredRows: number | null;
  /** the laboratory's letter of an organic report; null where none was read */
  letter: IcpLetterView | null;
}

/** The pollutants, as a closed list: the Fauna Marin sheet's group, and the bismuth and uranium Oceamo adds to it. */
const ICP_POLLUTANTS: ReadonlySet<string> = new Set(
  "Al Sb As Be Pb Cd La Hg Ag Ti W Sn Zr Bi U Tl".split(" "),
);

/**
 * THE MARK AGAINST THE LABORATORY'S LIMITS: below the lower limit, within, above the upper one. A value is judged only where there is
 * a limit to judge against (the reverse-osmosis rows carry none). The target is information, not a limit. A NOT DETECTED value
 * (`value: null`) is BELOW where the laboratory asks for a lower limit above zero: less than the laboratory can see is less than it
 * asks for. Without such a limit it gets no mark, and a POLLUTANT never does, whatever lower number the laboratory prints beside it:
 * not detected is good news there, and "low" would suggest dosing it (lanthanum is a phosphate binder).
 *
 * A POLLUTANT WHOSE TARGET IS ZERO, with no limit, that was found (above zero) is DETECTED: a neutral mark. It is not a deviation
 * ("high" would raise an alarm on every trace), but it must not look like nothing either. THE ONE RULE for the screen and the PDF.
 *
 * THE LABORATORY'S OWN MARK IS NEVER CONTRADICTED (card d9f9761f, 2026-12-24). Where the laboratory marks the row GREEN, nothing
 * is called low or high, not even a not detected copper or iron with a lower limit: the row reads as within. Where it marks YELLOW
 * or RED, a value inside the limits is not called fine (no mark of ours; the laboratory's stands beside it). Without a mark, as on
 * a report that prints none, only the limits decide.
 */
export function icpRangePosition(row: {
  elementCode: string;
  value: number | null;
  minimum: number | null;
  maximum: number | null;
  target: number | null;
  labRating?: IcpLabRating | null;
}): IcpRangePosition | null {
  const own = positionAgainstLimits(row);
  if (row.labRating === "GREEN")
    return own === "BELOW" || own === "ABOVE" ? "WITHIN" : own;
  return row.labRating && own === "WITHIN" ? null : own;
}

function positionAgainstLimits(row: {
  elementCode: string;
  value: number | null;
  minimum: number | null;
  maximum: number | null;
  target: number | null;
}): IcpRangePosition | null {
  if (row.value === null)
    return row.minimum !== null &&
      row.minimum > 0 &&
      !ICP_POLLUTANTS.has(row.elementCode)
      ? "BELOW"
      : null;
  if (row.minimum === null && row.maximum === null)
    return row.target === 0 &&
      row.value > 0 &&
      ICP_POLLUTANTS.has(row.elementCode)
      ? "DETECTED"
      : null;
  if (row.minimum !== null && row.value < row.minimum) return "BELOW";
  if (row.maximum !== null && row.value > row.maximum) return "ABOVE";
  return "WITHIN";
}

/**
 * The order of the rows: what is outside the limits, then what the laboratory flags (yellow or red: a red row without a limit must not
 * sink to the bottom), then the detected pollutants, then the rest.
 */
export function icpRowRank(row: {
  position: IcpRangePosition | null;
  labRating?: IcpLabRating | null;
}): number {
  if (row.position === "BELOW" || row.position === "ABOVE") return 0;
  if (row.labRating === "YELLOW" || row.labRating === "RED") return 1;
  return row.position === "DETECTED" ? 2 : 3;
}

/** What a report of this laboratory leaves out, said on every surface that lists its rows; null where nothing is left out. */
export function icpReportNote(laboratoryCode: string): string | null {
  return laboratoryCode === "MODERNREEF"
    ? "A jelentés „u.” jelű sorai nincsenek átvéve: a Modern Reef nem írja le, hogy ez nem mért vagy nem kimutatható értéket jelent."
    : null;
}

/**
 * THE LABORATORY'S OWN COLOUR MARK (card d9f9761f), a closed list, stored and shown as printed. `position` comes from the limits
 * but never contradicts it (`icpRangePosition`): Oceamo marks some values outside its own range as fine.
 */
export const ICP_LAB_RATINGS = ["GREEN", "YELLOW", "RED"] as const;
export type IcpLabRating = (typeof ICP_LAB_RATINGS)[number];

/** The laboratories by their code in the database (`IcpReport.laboratoryCode`); an unknown code is shown as it is. */
export const ICP_LABORATORY_NAMES: Readonly<Record<string, string>> = {
  FAUNAMARIN: "Fauna Marin",
  OCEAMO: "Oceamo",
  MODERNREEF: "Modern Reef",
};
export const icpLaboratoryName = (code: string): string =>
  ICP_LABORATORY_NAMES[code] ?? code;

/** The Hungarian names of the elements a report may carry, by symbol (or by the code of a row that is no element). */
const ELEMENT_NAMES: Readonly<Record<string, string>> = {
  Ag: "ezüst",
  Al: "alumínium",
  As: "arzén",
  Au: "arany",
  B: "bór",
  Ba: "bárium",
  Be: "berillium",
  Bi: "bizmut",
  Br: "bróm",
  Ca: "kalcium",
  Cd: "kadmium",
  Ce: "cérium",
  Cl: "klór",
  Co: "kobalt",
  Cr: "króm",
  Cs: "cézium",
  Cu: "réz",
  Dy: "diszprózium",
  Er: "erbium",
  Eu: "európium",
  F: "fluor",
  Fe: "vas",
  Ga: "gallium",
  Gd: "gadolínium",
  Ge: "germánium",
  Hf: "hafnium",
  Hg: "higany",
  Ho: "holmium",
  I: "jód",
  In: "indium",
  K: "kálium",
  La: "lantán",
  Li: "lítium",
  Lu: "lutécium",
  Mg: "magnézium",
  Mn: "mangán",
  Mo: "molibdén",
  Na: "nátrium",
  Nb: "nióbium",
  Nd: "neodímium",
  Ni: "nikkel",
  P: "foszfor",
  Pb: "ólom",
  Pr: "prazeodímium",
  Pt: "platina",
  Rb: "rubídium",
  Re: "rénium",
  Rh: "ródium",
  Ru: "ruténium",
  S: "kén",
  Sb: "antimon",
  Sc: "szkandium",
  Se: "szelén",
  Si: "szilícium",
  Sm: "szamárium",
  Sn: "ón",
  Sr: "stroncium",
  Ta: "tantál",
  Tb: "terbium",
  Te: "tellúr",
  Th: "tórium",
  Ti: "titán",
  Tl: "tallium",
  Tm: "túlium",
  U: "urán",
  V: "vanádium",
  W: "volfrám",
  Y: "ittrium",
  Yb: "itterbium",
  Zn: "cink",
  Zr: "cirkónium",
  CO2: "szén-dioxid",
  KH: "karbonátkeménység",
  NO2: "nitrit",
  NO3: "nitrát",
  PO4_ORTHO: "ortofoszfát",
  PO4_TOTAL: "összes foszfát",
  SAC254: "fényelnyelés 254 nm-en",
  SIO2: "szilikát",
  SO4: "szulfát",
};

/** Rows that are not an element or a compound: the name stands alone. */
const NAMED_ROWS: Readonly<Record<string, string>> = {
  CONDUCTIVITY: "Vezetőképesség",
  PAR_LOSS: "PAR-veszteség",
  PH: "pH",
  SALINITY: "Sótartalom",
  SG: "Fajsúly",
  TURBIDITY: "Zavarosság",
};

/** "Al, alumínium"; a row that is no element by its name alone; an unknown code as it is. */
export function icpElementLabel(code: string): string {
  const named = NAMED_ROWS[code];
  if (named) return named;
  const name = ELEMENT_NAMES[code];
  const symbol = code.replace(/_(ORTHO|TOTAL)$/, "");
  return name ? `${symbol === "SIO2" ? "SiO2" : symbol}, ${name}` : code;
}
