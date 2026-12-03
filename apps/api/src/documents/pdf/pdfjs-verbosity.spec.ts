import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { PDFDocument } from "pdf-lib";

import { pdfTextLines } from "../../purchasing/supplier-invoice-import/pdf-text-lines.js";
import { readPdfTextLines } from "./pdf-text-readback.js";

/**
 * A PDF-OLVASÓ FIGYELMEZTETÉSEI NEM ÁRASZTJÁK EL A NAPLÓT (acrobot 63991). MI PIROSÍT: ha egy olvasó a pdf.js alapértelmezett (figyelmeztető) szintjén fut, és egy hibás PDF `Warning: ...` sort ír; ha egy
 * ÚJ `getDocument` hívás kimarad a csendes szintről (a forrás-bejárás minden hívást megnéz, így egy holnap írt olvasó is beleesik).
 */

/** Egy PDF, amelynek hivatkozás-tábla mutatóját elrontottuk: a pdf.js újraépíti, és közben `Warning: Indexing all PDF objects` sort ír. */
async function brokenXrefPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("proba 12345");
  const bytes = Buffer.from(await doc.save({ useObjectStreams: false }));
  return Buffer.from(
    bytes.toString("latin1").replace(/startxref\n\d+/, "startxref\n9999999"),
    "latin1",
  );
}

/** A kimenet, amit a hívás alatt a `console.warn` és a `console.log` kapott. */
async function captured(run: () => Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  const warn = console.warn;
  const log = console.log;
  console.warn = (...args: unknown[]) => void seen.push(args.join(" "));
  console.log = (...args: unknown[]) => void seen.push(args.join(" "));
  try {
    await run();
  } finally {
    console.warn = warn;
    console.log = log;
  }
  return seen;
}

describe("a pdf.js figyelmeztetései nem mennek a kimenetre", () => {
  it("a hibás hivatkozás-táblájú PDF olvasása nem ír Warning sort (szöveg-olvasó)", async () => {
    const bytes = await brokenXrefPdf();
    const seen = await captured(() => readPdfTextLines(bytes));
    assert.deepEqual(seen, []);
  });

  it("ugyanez a számla-importnál használt olvasónál, és a szöveg megvan", async () => {
    const bytes = await brokenXrefPdf();
    let lines: string[] = [];
    const seen = await captured(async () => {
      lines = await pdfTextLines(bytes);
    });
    assert.deepEqual(seen, []);
    assert.ok(lines.join(" ").includes("proba 12345"));
  });
});

/** Minden `getDocument(` hívás a forrásban, a teszt- és spec-fájlokon kívül. */
function productionCalls(dir: string, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      productionCalls(path, found);
      continue;
    }
    if (!/\.ts$/.test(name) || /\.(spec|test)\.ts$/.test(name)) continue;
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(/\bgetDocument\(/g)) {
      const body = source.slice(match.index, match.index + 600);
      found.push(`${path}\n${body}`);
    }
  }
  return found;
}

describe("minden getDocument hívás a csendes szintet kapja", () => {
  it("a forrásban nincs hívás, amelyik a verbosity beállítás nélkül maradt", () => {
    // a spec a lefordított mappából fut: a forrás az `apps/api/src` (a futás mappája), ahogy a többi forrás-bejáró spec is olvassa
    const root = join(process.cwd(), "src");
    const calls = productionCalls(root);
    assert.ok(calls.length >= 6, "a bejárás a hívásokat megtalálja");
    const missing = calls
      .filter((call) => !/verbosity\s*:|pdfDocumentParams\(/.test(call))
      .map((call) => call.split("\n")[0]);
    assert.deepEqual(missing, []);
  });
});
