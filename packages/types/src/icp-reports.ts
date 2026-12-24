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
export type IcpRangePosition = "BELOW" | "WITHIN" | "ABOVE";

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
  results: IcpReportResultRow[];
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
 * not detected is good news there, and "low" would suggest dosing it (lanthanum is a phosphate binder). THE ONE RULE for the screen
 * and the PDF.
 */
export function icpRangePosition(row: {
  elementCode: string;
  value: number | null;
  minimum: number | null;
  maximum: number | null;
}): IcpRangePosition | null {
  if (row.value === null)
    return row.minimum !== null &&
      row.minimum > 0 &&
      !ICP_POLLUTANTS.has(row.elementCode)
      ? "BELOW"
      : null;
  if (row.minimum === null && row.maximum === null) return null;
  if (row.minimum !== null && row.value < row.minimum) return "BELOW";
  if (row.maximum !== null && row.value > row.maximum) return "ABOVE";
  return "WITHIN";
}
