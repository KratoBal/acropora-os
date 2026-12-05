import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import {
  describeDocumentMirror,
  mirrorIsClean,
  type MirrorReport,
} from "./document-mirror-check.js";
import { readDocumentMirror } from "./document-mirror-read.js";

/**
 * THE MIRROR CHECK, AGAINST A DATABASE (task t-20261204-dokumodell-tar). The comparison is `checkDocumentMirror`; this command
 * reads the three original tables and the shared store, and prints the counts and every difference. It only reads.
 *
 * On the development tree:
 *
 *     pnpm --filter @acropora/api documents:mirror-check
 *
 * In the running API container (the production image carries no compiler, so the `pnpm` script cannot run there):
 *
 *     docker exec -u node <api-container> node dist/documents/document-mirror-check.cli.js
 *
 * EXIT CODES:
 *
 *     0  every original row has its copy and link, field for field, and nothing else is in the store
 *     1  a difference was found, and each one is listed
 *     2  the reading itself failed: we do NOT know whether there is a difference
 */

export type Sink = (text: string) => void;

const STDOUT: Sink = (text) => {
  process.stdout.write(text);
};

export async function main(
  _argv: readonly string[],
  out: Sink = STDOUT,
): Promise<number> {
  let report: MirrorReport;
  try {
    report = await readDocumentMirror();
  } catch (cause) {
    process.stderr.write(`a lekerdezes elhasalt: ${String(cause)}\n`);
    return 2;
  }

  out(`${describeDocumentMirror(report).join("\n")}\n`);
  if (mirrorIsClean(report)) {
    out("a tukor egyezik.\n");
    return 0;
  }
  out("a tukor ELTER (kilepesi kod 1). A lekerdezes hibajanal a kod 2.\n");
  return 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((cause) => {
      process.stderr.write(`${String(cause)}\n`);
      process.exitCode = 2;
    })
    .finally(() => {
      void prisma.$disconnect();
    });
}
