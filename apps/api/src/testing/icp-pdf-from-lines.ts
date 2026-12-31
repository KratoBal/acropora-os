import PDFDocument from "pdfkit";

import {
  PDF_REGULAR_FONT,
  registerNotoSans,
} from "../documents/pdf/branded-document.js";

/**
 * A REAL PDF (with a text layer) MADE FROM FIXTURE LINES, for the specs that go through `pdfTextLines` (task os-icp-faunamarin). Each
 * line of the fixture is a table row whose cells are separated by " | ": here every cell is a separate text item at its own
 * horizontal place on the row's own line, which is exactly what `pdfTextLines` turns back into "a | b | c". SYNTHETIC content only.
 */
export async function icpPdfFromLines(
  lines: readonly string[],
  options: { rowsPerPage?: number } = {},
): Promise<Buffer> {
  const rowsPerPage = options.rowsPerPage ?? 45;
  const document = new PDFDocument({ size: "A4", margin: 30 });
  registerNotoSans(document);
  document.font(PDF_REGULAR_FONT).fontSize(7);
  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve) =>
    document.on("end", () => resolve(Buffer.concat(chunks))),
  );
  lines.forEach((line, index) => {
    if (index > 0 && index % rowsPerPage === 0) document.addPage();
    const y = 30 + (index % rowsPerPage) * 16;
    line.split(" | ").forEach((cell, column) => {
      document.text(cell, 30 + column * 66, y, { lineBreak: false });
    });
  });
  document.end();
  return done;
}
