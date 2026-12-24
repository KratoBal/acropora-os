import { getDocument, OPS, Util } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { IcpLabRating } from "@acropora/types";

import { PDFJS_VERBOSITY_ERRORS_ONLY } from "../../../documents/pdf/pdfjs-verbosity.js";

/**
 * OCEAMO'S COLOUR MARKS (card d9f9761f). A row's mark is a small picture in the "Rating" column (measured on one sample: 10 by 10
 * points, three pictures, green, yellow and red, the same three as in the legend). It is tied to its row by height alone, so it is
 * tied only when exactly one mark stands at exactly one row's height; its colour must be one of the three, else it is left out.
 */

/** The three colours as measured in the sample's pictures. */
const COLOURS: readonly [IcpLabRating, number, number, number][] = [
  ["GREEN", 102, 169, 70],
  ["YELLOW", 238, 203, 51],
  ["RED", 238, 72, 51],
];
const COLOUR_TOLERANCE = 40;
/** A mark is a 40 by 40 picture: a page's larger pictures are not even decoded. */
const MAX_IMAGE_PIXELS = 250_000;
/** A mark is at most this many points wide; its centre stands at most this far from its row's baseline. */
const MARK_MAX_WIDTH = 20;
const ROW_TOLERANCE = 6;
/** A wrapped name's second line ("(DMSP)") stands at most this far below the first, where the row and its mark are. */
const WRAP_GAP = 16;
/** How far left of the "Rating" heading and right of it a mark may stand. */
const COLUMN_BEFORE = 20;
const COLUMN_AFTER = 40;

interface Row {
  key: string;
  y: number;
}
interface Mark {
  x: number;
  y: number;
  rating: IcpLabRating | null;
}

/** The dominant colour of a picture's coloured, opaque pixels, as one of the three, or null. */
export function ratingOfPixels(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): IcpLabRating | null {
  const bytes = data.length / (width * height);
  if (bytes !== 3 && bytes !== 4) return null;
  let [r, g, b, n] = [0, 0, 0, 0];
  for (let at = 0; at < data.length; at += bytes) {
    const [R, G, B] = [data[at]!, data[at + 1]!, data[at + 2]!];
    if (bytes === 4 && data[at + 3]! < 128) continue;
    // white, grey and black say nothing about the mark
    if (Math.max(R, G, B) - Math.min(R, G, B) < 40) continue;
    r += R;
    g += G;
    b += B;
    n += 1;
  }
  if (!n) return null;
  const hit = COLOURS.find(
    ([, R, G, B]) =>
      Math.abs(r / n - R) <= COLOUR_TOLERANCE &&
      Math.abs(g / n - G) <= COLOUR_TOLERANCE &&
      Math.abs(b / n - B) <= COLOUR_TOLERANCE,
  );
  return hit ? hit[0] : null;
}

/** Each row's mark: only where one mark is at its height and that mark is at no other row's. */
export function matchMarks(
  rows: readonly Row[],
  marks: readonly Mark[],
): Map<string, IcpLabRating> {
  const near = (row: Row, mark: Mark) =>
    Math.abs(row.y - mark.y) <= ROW_TOLERANCE;
  const found = new Map<string, IcpLabRating>();
  for (const row of rows) {
    const mine = marks.filter((mark) => near(row, mark));
    if (mine.length !== 1) continue;
    const [mark] = mine as [Mark];
    if (rows.filter((other) => near(other, mark)).length !== 1) continue;
    if (mark.rating) found.set(row.key, mark.rating);
  }
  return found;
}

type Matrix = number[];

export async function readOceamoMarks(
  bytes: Uint8Array,
  /** the key of the row a line names, or null; the line's texts from left to right: the adapter's own reading of them */
  rowKey: (texts: readonly string[], wrapped?: string) => string | null,
): Promise<ReadonlyMap<string, IcpLabRating>> {
  const task = getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    useSystemFonts: true,
    maxImageSize: MAX_IMAGE_PIXELS,
    verbosity: PDFJS_VERBOSITY_ERRORS_ONLY,
  });
  const found = new Map<string, IcpLabRating>();
  try {
    const document = await task.promise;
    // the column's place is the same on every page; a page that goes on without a header uses the earlier one
    let column: number | null = null;
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();
      const texts = items.flatMap((item) =>
        "str" in item && item.str.trim()
          ? [
              {
                text: item.str.trim(),
                x: item.transform[4] as number,
                y: item.transform[5] as number,
              },
            ]
          : [],
      );
      const heading = texts.find((t) => t.text === "Rating");
      if (heading) column = heading.x;
      if (column === null) continue;

      const lines: { y: number; texts: { x: number; text: string }[] }[] = [];
      for (const t of texts) {
        const line = lines.find((l) => Math.abs(l.y - t.y) <= 2);
        if (line) line.texts.push(t);
        else lines.push({ y: t.y, texts: [t] });
      }
      lines.sort((a, b) => b.y - a.y);
      const rows = lines.flatMap((line, i) => {
        const next = lines[i + 1];
        const wrapped =
          next &&
          next.texts.length === 1 &&
          /^\(.*\)$/.test(next.texts[0]!.text) &&
          line.y - next.y <= WRAP_GAP
            ? next.texts[0]!.text
            : undefined;
        const key = rowKey(
          line.texts.sort((a, b) => a.x - b.x).map((t) => t.text),
          wrapped,
        );
        return key ? [{ key, y: line.y }] : [];
      });
      if (!rows.length) continue;

      const operators = await page.getOperatorList();
      let matrix: Matrix = [1, 0, 0, 1, 0, 0];
      const stack: Matrix[] = [];
      const marks: Mark[] = [];
      for (let i = 0; i < operators.fnArray.length; i += 1) {
        const operator = operators.fnArray[i];
        const args = operators.argsArray[i];
        if (operator === OPS.save) stack.push(matrix);
        else if (operator === OPS.restore) matrix = stack.pop() ?? matrix;
        else if (operator === OPS.transform)
          matrix = Util.transform(matrix, args) as Matrix;
        else if (operator === OPS.paintFormXObjectBegin) {
          stack.push(matrix);
          if (args[0]) matrix = Util.transform(matrix, args[0]) as Matrix;
        } else if (operator === OPS.paintFormXObjectEnd)
          matrix = stack.pop() ?? matrix;
        else if (operator === OPS.paintImageXObject) {
          const [width, height] = [Math.abs(matrix[0]!), matrix[3]!];
          const x = matrix[4]!;
          if (
            width > MARK_MAX_WIDTH ||
            x < column - COLUMN_BEFORE ||
            x > column + COLUMN_AFTER
          )
            continue;
          const name = args[0] as string;
          const store = name.startsWith("g_") ? page.commonObjs : page.objs;
          const image = await new Promise<{
            data?: Uint8Array;
            width: number;
            height: number;
          }>((resolve) => store.get(name, resolve));
          marks.push({
            x,
            y: matrix[5]! + height / 2,
            rating: image?.data
              ? ratingOfPixels(image.data, image.width, image.height)
              : null,
          });
        }
      }
      for (const [key, rating] of matchMarks(rows, marks))
        found.set(key, rating);
    }
  } finally {
    await task.destroy();
  }
  return found;
}
