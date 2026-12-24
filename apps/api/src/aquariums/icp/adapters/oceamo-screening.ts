import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { PDFJS_VERBOSITY_ERRORS_ONLY } from "../../../documents/pdf/pdfjs-verbosity.js";
import {
  IcpReadError,
  type IcpParsedScreeningHit,
} from "../icp-lab-adapter.js";

/**
 * OCEAMO'S NON-TARGETED SCREENING (card d9f9761f): the substances found by a wider search, each with a SIGNAL STRENGTH in "counts".
 * A signal is not an amount: it has no limit, no verdict and no unit of its own.
 *
 * The table cannot be read from text lines (measured on one sample): a row is some 30 points tall, its number wraps ("22449183." and
 * "0" below it), its category wraps inside a word ("Products/Medicin" + "es"), and the structure is a drawing. So it is read by the
 * place of each text: the name starts a row, what stands under the "Messwert" heading is its signal, what stands under "Rating" its
 * category, until the legend of the marks. STRICT: anything else there stops the reading.
 */

export interface DrawnText {
  page: number;
  x: number;
  y: number;
  width: number;
  text: string;
}

/** The laboratory's categories: a wrapped one is put together against this list; another one is kept as its lines say. */
const CATEGORIES = [
  "Steroids/Vitamins/Hormones",
  "Endogenous Metabolites",
  "Natural Products/Medicines",
  "Excipients/Additives/Colorants",
  "Therapeutics/Prescription Drugs",
  "Pesticides/Herbicides",
  "Industrial Chemicals",
];

/** Below this height is the page's footer. */
const FOOTER_Y = 60;
const SAME_LINE = 2;

/** The lines of the pages from top to bottom, each from left to right. */
function linesOf(items: readonly DrawnText[]): DrawnText[][] {
  const lines: DrawnText[][] = [];
  const sorted = [...items].sort((a, b) => a.page - b.page || b.y - a.y);
  for (const item of sorted) {
    const line = lines.at(-1);
    if (line && line[0]!.page === item.page && line[0]!.y - item.y <= SAME_LINE)
      line.push(item);
    else lines.push([item]);
  }
  for (const line of lines) line.sort((a, b) => a.x - b.x);
  return lines;
}

/** Touching pieces are one word: "D" "-" "Pantothenic acid" is "D-Pantothenic acid". */
const joined = (pieces: readonly DrawnText[]) =>
  pieces.reduce(
    (text, piece, i) =>
      i === 0
        ? piece.text
        : text +
          (piece.x - (pieces[i - 1]!.x + pieces[i - 1]!.width) < 1.5
            ? ""
            : " ") +
          piece.text,
    "",
  );

function categoryOf(parts: readonly string[]): string | null {
  if (!parts.length) return null;
  const squeezed = parts.join("").replace(/\s/g, "");
  return (
    CATEGORIES.find((c) => c.replace(/\s/g, "") === squeezed) ?? parts.join(" ")
  );
}

export function parseScreening(
  items: readonly DrawnText[],
): IcpParsedScreeningHit[] {
  const lines = linesOf(items.filter((i) => i.y > FOOTER_Y));
  const start = lines.findIndex((l) =>
    l.some((i) => i.text === "Non-Targeted Screening"),
  );
  if (start < 0) throw new IcpReadError("AMBIGUOUS_ROWS", "no screening");
  const head = lines.findIndex(
    (l, i) => i > start && l.some((t) => t.text === "Messwert"),
  );
  const column = (text: string) => lines[head]?.find((i) => i.text === text)?.x;
  const [name, structure, value, rating] = [
    "Substance",
    "Structure",
    "Messwert",
    "Rating",
  ].map(column);
  if (
    name === undefined ||
    structure === undefined ||
    value === undefined ||
    rating === undefined
  )
    throw new IcpReadError("AMBIGUOUS_ROWS", "screening columns");
  // a column's texts are centred under its heading: they may start somewhat left of it
  const nameEnd = structure - 40;
  const valueStart = value - 40;
  const categoryStart = rating - 35;

  interface Entry {
    name: string;
    value: string[];
    category: string[];
  }
  const entries: Entry[] = [];
  let ended = false;
  for (const line of lines.slice(head + 1)) {
    if (line.some((i) => i.text === "No action required")) {
      ended = true;
      break;
    }
    const named = line.filter((i) => i.x < nameEnd);
    if (named.length)
      entries.push({ name: joined(named), value: [], category: [] });
    for (const item of line.filter((i) => i.x >= nameEnd)) {
      const entry = entries.at(-1);
      if (!entry || item.x < valueStart)
        throw new IcpReadError("AMBIGUOUS_ROWS", item.text);
      (item.x < categoryStart ? entry.value : entry.category).push(item.text);
    }
  }
  if (!ended || !entries.length)
    throw new IcpReadError("AMBIGUOUS_ROWS", "screening end");

  const seen = new Set<string>();
  return entries.map((entry) => {
    const signal = entry.value.filter((v) => v !== "counts").join("");
    if (
      entry.value.filter((v) => v === "counts").length !== 1 ||
      !/^\d+(\.\d+)?$/.test(signal)
    )
      throw new IcpReadError("NUMBER_FORMAT", entry.name);
    if (seen.has(entry.name))
      throw new IcpReadError("AMBIGUOUS_ROWS", entry.name);
    seen.add(entry.name);
    return { name: entry.name, category: categoryOf(entry.category), signal };
  });
}

export async function readOceamoScreening(
  bytes: Uint8Array,
): Promise<IcpParsedScreeningHit[]> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    useSystemFonts: true,
    verbosity: PDFJS_VERBOSITY_ERRORS_ONLY,
  });
  try {
    const document = await task.promise;
    const items: DrawnText[] = [];
    for (let page = 1; page <= document.numPages; page += 1) {
      const content = await (await document.getPage(page)).getTextContent();
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        items.push({
          page,
          x: item.transform[4] as number,
          y: item.transform[5] as number,
          width: item.width,
          text: item.str.trim(),
        });
      }
    }
    return parseScreening(items);
  } finally {
    await task.destroy();
  }
}
