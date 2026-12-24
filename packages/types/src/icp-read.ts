/**
 * WHAT BECAME OF AN ICP_RESULT DOCUMENT WHEN IT WAS READ (task os-icp-faunamarin). The reader (`apps/api/src/aquariums/icp`) and the
 * surface share this vocabulary: a failure is one code of a CLOSED list, never free text, and the surface says it in Hungarian from
 * the code. The kept document is the point of it: a failed reading never loses the file, and never shows as an empty box.
 */
export const ICP_READ_FAILURES = [
  "NO_TEXT_LAYER",
  "UNKNOWN_LAB",
  "NO_SAMPLE_NUMBER",
  "NO_REPORT_NUMBER",
  "DATE_UNREADABLE",
  "SAMPLING_DATE_NEEDED",
  "TOO_FEW_ROWS",
  "NUMBER_FORMAT",
  "UNKNOWN_UNIT",
  "PLAUSIBILITY",
  "AMBIGUOUS_ROWS",
  "PDF_INVALID",
  "STORE_UNAVAILABLE",
  "TIMEOUT",
  "TOO_LARGE",
] as const;
export type IcpReadFailure = (typeof ICP_READ_FAILURES)[number];

export const ICP_READ_STATUSES = [
  "READ",
  "UNREADABLE",
  "CONFLICT",
  "SUPERSEDED",
] as const;
export type IcpReadStatus = (typeof ICP_READ_STATUSES)[number];

/** The sentence the surface shows next to a document whose values could not be read. */
export const ICP_READ_FAILURE_MESSAGES: Readonly<
  Record<IcpReadFailure, string>
> = {
  NO_TEXT_LAYER:
    "A PDF-nek nincs szövegrétege (szkennelt kép), ezért nem olvasható ki.",
  UNKNOWN_LAB: "Ismeretlen labor: ezt a jelentést ma nem tudjuk kiolvasni.",
  NO_SAMPLE_NUMBER: "A mintaszám nem található a jelentésben.",
  NO_REPORT_NUMBER: "Az elemzésszám nem található a jelentésben.",
  DATE_UNREADABLE:
    "A mintavétel vagy a beérkezés napja nem olvasható, vagy nem egyezik a sorrenddel.",
  SAMPLING_DATE_NEEDED:
    "A jelentés nem írja ki a mintavétel napját: add meg (az eredmény dátumánál nem későbbi és legfeljebb egy évvel korábbi napot), és olvasd be újra.",
  TOO_FEW_ROWS:
    "A jelentésben kevesebb sor vagy hiányzó fő elem van a vártnál.",
  NUMBER_FORMAT: "Egy szám formátuma kétértelmű (ezres elválasztó?).",
  UNKNOWN_UNIT: "Egy táblázat mértékegysége nem ismert vagy kétértelmű.",
  PLAUSIBILITY:
    "Egy fő elem értéke a lehetségesen kívül esik (tizedesjel vagy egység csúszása?).",
  AMBIGUOUS_ROWS:
    "Egy sor nem értelmezhető egyértelműen (ismeretlen sor, vagy más számok, mint amennyit a táblázat enged).",
  PDF_INVALID: "A PDF-et nem lehetett megnyitni.",
  STORE_UNAVAILABLE: "A kiolvasott értékek mentése nem sikerült, próbáld újra.",
  TIMEOUT: "A kiolvasás túllépte az időkorlátot.",
  TOO_LARGE: "A PDF túl sok oldalas a kiolvasáshoz.",
};

/** What the aquarium's document list says about an ICP_RESULT document (null: never read). */
export interface IcpDocumentReadSummary {
  status: IcpReadStatus;
  /** The failure code of an UNREADABLE document, otherwise null. */
  reasonCode: IcpReadFailure | null;
  /** The report the values went into; null unless READ. */
  report: {
    laboratoryCode: string;
    reportNumber: string;
    sampleNumber: string | null;
    /** `YYYY-MM-DD` */
    sampledAt: string | null;
  } | null;
}
