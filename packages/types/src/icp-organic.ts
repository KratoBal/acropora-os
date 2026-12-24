import type { IcpLabRating } from "./icp-reports.js";

/**
 * OCEAMO'S ORGANIC ANALYSIS (card d9f9761f): its targeted substance groups, as a closed list, in the report's order. A group the
 * list does not have stops the reading.
 */
export const ICP_ORGANIC_GROUPS = [
  "PESTICIDES",
  "HERBICIDES",
  "ANTIBIOTICS",
  "PHARMACEUTICALS",
  "MARINE_TOXINS",
  "BIOGENIC_AMINES",
  "VITAMINS",
  "AMINO_ACIDS",
  "PLASTICISERS",
  "ENVIRONMENTAL",
  "PRESERVATIVES",
  "PFAS",
  "OTHER",
] as const;
export type IcpOrganicGroup = (typeof ICP_ORGANIC_GROUPS)[number];

/** The two sorts of report: elements with limits, or organic substances. */
export type IcpReportKind = "INORGANIC" | "ORGANIC";

export const ICP_ORGANIC_GROUP_LABELS: Readonly<
  Record<IcpOrganicGroup, string>
> = {
  PESTICIDES: "Növényvédő szerek",
  HERBICIDES: "Gyomirtók és növényvédő szerek",
  ANTIBIOTICS: "Antibiotikumok",
  PHARMACEUTICALS: "Gyógyszermaradványok",
  MARINE_TOXINS: "Tengeri méreganyagok",
  BIOGENIC_AMINES: "Biogén aminok",
  VITAMINS: "Vitaminok",
  AMINO_ACIDS: "Aminosavak",
  PLASTICISERS: "Lágyítók és műanyag-adalékok",
  ENVIRONMENTAL: "Környezeti szennyezők",
  PRESERVATIVES: "Tartósítószerek",
  PFAS: "PFAS („örök vegyületek”)",
  OTHER: "Egyéb",
};

/**
 * HUNGARIAN NAMES ONLY WHERE THEY ARE SURE (card d9f9761f): the amino acids, the vitamins, the phthalates, and the two of the approved
 * plan's picture (betaine, coumarin). Every other substance keeps the laboratory's name. Keys are the laboratory's names in lower case.
 */
const ORGANIC_NAMES: Readonly<Record<string, string>> = {
  alanine: "alanin",
  arginine: "arginin",
  asparagine: "aszparagin",
  "aspartic acid": "aszparaginsav",
  "glutamic acid": "glutaminsav",
  glutamine: "glutamin",
  glycine: "glicin",
  histidine: "hisztidin",
  "leucine + isoleucine": "leucin + izoleucin",
  lysine: "lizin",
  methionine: "metionin",
  ornithine: "ornitin",
  phenylalanine: "fenilalanin",
  proline: "prolin",
  serine: "szerin",
  taurine: "taurin",
  threonine: "treonin",
  tryptophane: "triptofán",
  tyrosine: "tirozin",
  valine: "valin",
  "folic acid": "folsav",
  riboflavin: "riboflavin (B2)",
  cyancobalamine: "cianokobalamin (B12)",
  pyridoxine: "piridoxin (B6)",
  thiamine: "tiamin (B1)",
  nicotinamide: "nikotinamid",
  "pantothenic acid": "pantoténsav",
  nicotinicacid: "nikotinsav",
  bismethylphthalate: "dimetil-ftalát",
  diethylphthalate: "dietil-ftalát",
  butylphthalates: "butil-ftalátok",
  betaine: "betain",
  coumarin: "kumarin",
};

export const icpOrganicName = (name: string): string | null =>
  ORGANIC_NAMES[name.trim().toLowerCase()] ?? null;

/** The categories of the wider search, as Oceamo prints them; the reader puts a wrapped one together against these. */
export const ICP_SCREENING_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  "Steroids/Vitamins/Hormones": "Szteroidok, vitaminok, hormonok",
  "Endogenous Metabolites": "Élő szervezetben keletkező anyagok",
  "Natural Products/Medicines": "Természetes anyagok, gyógyszerek",
  "Excipients/Additives/Colorants": "Segédanyagok, adalékok, színezékek",
  "Therapeutics/Prescription Drugs": "Vényköteles gyógyszerek",
  "Pesticides/Herbicides": "Növényvédő és gyomirtó szerek",
  "Industrial Chemicals": "Ipari vegyszerek",
};

export interface IcpOrganicResultRow {
  groupCode: IcpOrganicGroup;
  /** the laboratory's own name of the substance */
  name: string;
  /** null = not detected: never a zero */
  value: number | null;
  notDetected: boolean;
  unit: string;
  ideal: number | null;
  /** the laboratory's ideal is "not detected" */
  idealNotDetected: boolean;
  labRating: IcpLabRating | null;
}

/** A SIGNAL STRENGTH of the wider search, not an amount: it has no unit and no limit, and is not comparable between substances. */
export interface IcpScreeningHitRow {
  name: string;
  category: string | null;
  signal: number;
}

/** Which way a value stands from the laboratory's ideal amount; null where there is no amount to compare with. */
export function icpOrganicDirection(
  row: Pick<IcpOrganicResultRow, "value" | "notDetected" | "ideal">,
): "UP" | "DOWN" | null {
  if (row.ideal === null) return null;
  if (row.notDetected) return row.ideal > 0 ? "DOWN" : null;
  if (row.value === null || row.value === row.ideal) return null;
  return row.value > row.ideal ? "UP" : "DOWN";
}

export interface IcpOrganicSections<Row> {
  /** what the laboratory marks as urgent */
  red: Row[];
  /** what the laboratory marks as something to do */
  yellow: Row[];
  /** found, although the laboratory's ideal is "not detected", and it does not flag it */
  unwanted: Row[];
  /** the other found values */
  found: Row[];
  /** not found and not flagged, by group in the report's order; `tested` counts every row of the group */
  absent: { groupCode: IcpOrganicGroup; rows: Row[]; tested: number }[];
}

/** EVERY ROW LANDS IN EXACTLY ONE SECTION: the laboratory's flag first, then whether it was found. */
export function icpOrganicSections<Row extends IcpOrganicResultRow>(
  rows: readonly Row[],
): IcpOrganicSections<Row> {
  const flagged = (r: Row) => r.labRating === "RED" || r.labRating === "YELLOW";
  const rest = rows.filter((r) => !flagged(r));
  const found = rest.filter((r) => !r.notDetected);
  return {
    red: rows.filter((r) => r.labRating === "RED"),
    yellow: rows.filter((r) => r.labRating === "YELLOW"),
    unwanted: found.filter((r) => r.idealNotDetected),
    found: found.filter((r) => !r.idealNotDetected),
    absent: ICP_ORGANIC_GROUPS.map((groupCode) => ({
      groupCode,
      rows: rest.filter((r) => r.groupCode === groupCode && r.notDetected),
      tested: rows.filter((r) => r.groupCode === groupCode).length,
    })).filter((group) => group.rows.length > 0),
  };
}
