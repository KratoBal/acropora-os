import PDFDocument from "pdfkit";

/** One text at its place: the x as in the report, the y from the top of an A4 page. */
type Placed = [x: number, top: number, text: string];

/**
 * SYNTHETIC: a non-targeted screening page as Oceamo lays it out (card d9f9761f): the headings, a row whose number wraps and whose
 * category wraps inside a word, a name in three touching pieces, and the legend of the marks below. Every substance and number is
 * invented but the categories.
 */
export const SCREENING_PAGE: readonly Placed[] = [
  [55, 100, "Non-Targeted Screening"],
  [98, 124, "Substance"],
  [247, 124, "Structure"],
  [373, 124, "Messwert"],
  [478, 124, "Rating"],
  [57, 160, "Invented acid"],
  [348, 174, "518142.72"],
  [400, 174, "counts"],
  [453, 174, "Steroids/Vitamins"],
  [468, 186, "/Hormones"],
  [57, 220, "Invented amide"],
  [477, 221, "Natural"],
  [345, 233, "22449183."],
  [400, 234, "counts"],
  [453, 234, "Products/Medicin"],
  [386, 245, "0"],
  [487, 246, "es"],
  [57, 280, "Unsorted substance"],
  [400, 294, "counts"],
  [343, 299, "5995394.5"],
  [50, 400, "No action required"],
];

export async function screeningPdf(
  texts: readonly Placed[] = SCREENING_PAGE,
): Promise<Uint8Array> {
  const document = new PDFDocument({ size: "A4", margin: 20 });
  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve) =>
    document.on("end", () => resolve(Buffer.concat(chunks))),
  );
  document.fontSize(8);
  for (const [x, top, text] of texts)
    document.text(text, x, top, { lineBreak: false });
  document.end();
  return new Uint8Array(await done);
}
