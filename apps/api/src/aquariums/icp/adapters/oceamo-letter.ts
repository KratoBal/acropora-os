import { maskLetter } from "../lab-letter-mask.js";

/**
 * THE LABORATORY'S LETTER at the end of Oceamo's organic report (card d9f9761f), read from the text lines (one column; measured on
 * one sample). It begins after the greeting and ends before the closing formula: neither the customer's salutation nor the writer's
 * signature is kept, and the names of the report's head are masked.
 *
 * FAIL CLOSED: without a recognised greeting, closing AND "Customer:" field there is no letter, so nothing of it can reach a model.
 * A missing letter does not fail the reading of the report: the PDF is kept with the document.
 */
const AFTER = /^(Untargeted Analysis|Non-Targeted Screening)$/i;
const GREETING = /^(Dear|Hi|Hello|Hallo)\b([^|]{0,60}?)\s*[,!:]?$/;
const CLOSING =
  /^((Best|Kind|Warm)(est)? (regards|wishes)|Regards|Sincerely|Cheers|Best)\s*[,.!]?$/i;
const PAGE = /^(Advanced Reef Chemistry\b.*|===.*===)$/i;
const BULLET = /^[•▪]\s*(\|\s*)?/;
const HEADING_MAX = 45;
/** A sentence ending on a line this much short of the widest one ends its paragraph too (ragged-right text). */
const SHORT_LINE = 0.8;

/** The value standing after a label cell of the report's head, up to the next label. */
function headField(lines: readonly string[], label: RegExp): string | null {
  for (const line of lines) {
    const cells = line.split("|").map((c) => c.trim());
    const at = cells.findIndex((c) => label.test(c));
    if (at < 0) continue;
    const value: string[] = [];
    for (const cell of cells.slice(at + 1)) {
      if (cell.endsWith(":")) break;
      value.push(cell);
    }
    return value.join(" ").trim() || null;
  }
  return null;
}

/** The wrapped lines of the page put together: a heading, a bullet and an ended paragraph stand on their own. */
function paragraphs(lines: readonly string[]): string {
  const blocks: string[] = [];
  let open = false;
  const width = Math.max(...lines.map((l) => l.length));
  const ends = (line: string) =>
    /[.!?]$/.test(line) && line.length < width * SHORT_LINE;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (BULLET.test(line)) {
      blocks.push(`• ${line.replace(BULLET, "")}`);
      open = !ends(line);
      continue;
    }
    const previous = blocks.at(-1);
    const heading =
      line.length <= HEADING_MAX &&
      /^\p{Lu}/u.test(line) &&
      !/[.,:;!?]$/.test(line) &&
      (previous === undefined || /[.!?:]$/.test(previous)) &&
      /^\p{Lu}/u.test(lines[i + 1] ?? "");
    if (heading) {
      blocks.push(line);
      open = false;
    } else {
      if (open) blocks[blocks.length - 1] = `${previous} ${line}`;
      else blocks.push(line);
      open = !ends(line);
    }
  }
  return blocks.join("\n");
}

export function readOceamoLetter(lines: readonly string[]): string | null {
  const trimmed = lines.map((l) => l.trim()).filter((l) => l !== "");
  const customer = headField(trimmed, /^Customer:$/i);
  if (!customer) return null;
  const after = trimmed.findIndex((l) => AFTER.test(l));
  if (after < 0) return null;
  const rest = trimmed.slice(after + 1);
  const start = rest.findIndex((l) => GREETING.test(l));
  if (start < 0) return null;
  const end = rest.findIndex((l, i) => i > start && CLOSING.test(l));
  if (end < 0) return null;
  const body = rest
    .slice(start + 1, end)
    .filter((l) => !PAGE.test(l))
    .map((l) => (BULLET.test(l) ? l : l.replace(/\s*\|\s*/g, " ")));
  if (!body.length) return null;
  const greeted = GREETING.exec(rest[start]!)![2]!.trim();
  return maskLetter(paragraphs(body).replace(/\s*\|\s*/g, " "), {
    // "Dear Mr. Smith": the title is not a name
    people: [customer, greeted.replace(/^(Mr|Mrs|Ms|Dr|Herr|Frau)\.?\s+/i, "")],
    places: [headField(trimmed, /^Tank:$/i)],
  });
}
