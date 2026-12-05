import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import {
  describeRetention,
  retentionDryRun,
  type RetentionRow,
} from "./document-retention.js";

/**
 * THE RETENTION DRY RUN, AGAINST A DATABASE (task t-20261204-dokumodell-leltar, plan step 3). It lists what a cleanup WOULD remove,
 * and why. It only reads: there is no removal in this command, and none in the code it calls.
 *
 * On the development tree:
 *
 *     pnpm --filter @acropora/api documents:retention-dry-run
 *
 * In the running API container (the production image carries no compiler, so the `pnpm` script cannot run there):
 *
 *     docker exec -u node <api-container> node dist/documents/document-retention-dry-run.cli.js
 *
 * EXIT CODES:
 *
 *     0  nothing would be removed
 *     1  at least one document would be removed (each is listed; nothing was removed)
 *     2  the reading itself failed: we do NOT know what would be removed
 */

export type Sink = (text: string) => void;

const STDOUT: Sink = (text) => {
  process.stdout.write(text);
};

const PAGE = 1000;

/** The documents, a page at a time by id, so the run does not hold the whole table at once. */
export async function fetchRetentionRows(): Promise<RetentionRow[]> {
  const rows: RetentionRow[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.document.findMany({
      take: PAGE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      orderBy: { id: "asc" },
      select: {
        id: true,
        kind: true,
        sizeBytes: true,
        retentionClass: true,
        retentionUntil: true,
        retentionHoldAt: true,
        retentionHoldReason: true,
        links: { select: { ownerType: true, ownerId: true, role: true } },
      },
    });
    rows.push(...page);
    if (page.length < PAGE) return rows;
    cursor = page[page.length - 1]!.id;
  }
}

export async function main(
  _argv: readonly string[],
  out: Sink = STDOUT,
  deps: {
    fetchRows?: () => Promise<RetentionRow[]>;
    now?: () => Date;
  } = {},
): Promise<number> {
  let rows: RetentionRow[];
  try {
    rows = await (deps.fetchRows ?? fetchRetentionRows)();
  } catch (cause) {
    process.stderr.write(`a lekerdezes elhasalt: ${String(cause)}\n`);
    return 2;
  }
  const report = retentionDryRun(rows, (deps.now ?? (() => new Date()))());
  out(`${describeRetention(report).join("\n")}\n`);
  if (report.wouldRemove.length === 0) {
    out("semmit nem vinne el. (Szaraz futas: ez a parancs nem torol.)\n");
    return 0;
  }
  out(
    "van, amit elvinne (kilepesi kod 1). Szaraz futas: semmi nem torlodott. A lekerdezes hibajanal a kod 2.\n",
  );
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
