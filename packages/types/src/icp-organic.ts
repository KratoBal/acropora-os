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

/**
 * THE LABORATORY'S LETTER (card d9f9761f, third part). `original` is the English letter without its salutation and signature, with
 * the known names masked; the Hungarian summary is an AI draft until a person approves it.
 */
export interface IcpLetterView {
  original: string;
  /** what a person approved; the only Hungarian text anyone outside staff receives */
  approvedText: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  /** null for anyone outside staff */
  staff: IcpLetterStaffView | null;
}

export interface IcpLetterStaffView {
  /** the text the summary stands as: the AI's draft, then what a colleague made of it */
  draftText: string | null;
  /** exactly what the model was given */
  aiInput: string | null;
  updatedAt: string;
  /** false without the right to manage aquariums, and on a ReefClub aquarium */
  canEdit: boolean;
}

/** The titles the summary is written under, in the order the page shows them. */
export const ICP_LETTER_TITLES = {
  summary: "Összegzés",
  advice: "A labor javaslata",
  targeted: "Célzott vizsgálat",
  screening: "Szélesebb szűrés",
  biological: "Biológiai jelzők",
} as const;
export type IcpLetterSectionKey = keyof typeof ICP_LETTER_TITLES;

export interface IcpLetterSection {
  /** null = text under no known title: shown, never dropped */
  key: IcpLetterSectionKey | null;
  text: string;
}

const folded = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\*\*|^\s*#+/g, "")
    .trim()
    .replace(/\s*:$/, "");

const LETTER_KEYS = new Map(
  Object.entries(ICP_LETTER_TITLES).map(([key, title]) => [
    folded(title),
    key as IcpLetterSectionKey,
  ]),
);

/** The summary cut at its titles, each alone on its line (markdown marks, a colon, case and accents are forgiven). */
export function icpLetterSections(text: string): IcpLetterSection[] {
  const sections: { key: IcpLetterSectionKey | null; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    const key = LETTER_KEYS.get(folded(line));
    if (key) sections.push({ key, lines: [] });
    else if (sections.length) sections.at(-1)!.lines.push(line);
    else if (line.trim()) sections.push({ key: null, lines: [line] });
  }
  return sections
    .map((s) => ({ key: s.key, text: s.lines.join("\n").trim() }))
    .filter((s) => s.text !== "");
}

/** Whether the letter names this substance of the wider search (as a whole word, in any case). */
export function icpLetterMentions(letter: string, substance: string): boolean {
  const name = substance.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}-])${name}(?![\\p{L}\\p{N}])`, "iu").test(
    letter,
  );
}
