import "reflect-metadata";

import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import {
  sortReport,
  sortSuggestions,
  type SortRow,
} from "./suggestion-sort.js";

/**
 * A DÖNTÉSRE VÁRÓ LISTA EGYSZERI ÁTSOROLÁSA (`suggestion-sort.ts`).
 *
 *   pnpm --filter @acropora/api invoice-collection:sort-suggestions            (száraz)
 *   pnpm --filter @acropora/api invoice-collection:sort-suggestions -- --apply
 *   pnpm --filter @acropora/api invoice-collection:sort-suggestions -- --undo --ids a,b
 *   pnpm --filter @acropora/api invoice-collection:sort-suggestions -- --undo --all
 *
 * ALAPBÓL SZÁRAZ. Az `--apply` a kupacba küldendő dokumentumokra `reviewState = NOT_INVOICE` + `reviewReason`-t ír, a nyugtákra `RECEIPT` + `mainDocumentId`-t; törlés nincs. Az `--undo` a
 * megnevezett (`--ids`) vagy az összes (`--all`) NOT_INVOICE / RECEIPT / COPY dokumentumot visszaállítja `UNASSIGNED`-re; egyik sem nélkül nem fut.
 */
const select = {
  id: true,
  fileName: true,
  subject: true,
  sender: true,
  sha256: true,
  kind: true,
  receivedAt: true,
  textReading: true,
} as const;

const asRow = (row: {
  id: string;
  fileName: string;
  subject: string | null;
  sender: string | null;
  sha256: string;
  kind: string | null;
  receivedAt: Date | null;
  textReading: unknown;
}): SortRow => row;

async function main(argv: readonly string[]): Promise<number> {
  const apply = argv.includes("--apply");
  const out = (text: string) => process.stdout.write(text);

  if (argv.includes("--undo")) {
    const at = argv.indexOf("--ids");
    const ids = (at >= 0 ? (argv[at + 1] ?? "") : "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    if (ids.length === 0 && !argv.includes("--all")) {
      process.stderr.write("Az --undo-hoz add meg: --ids id1,id2 vagy --all\n");
      return 2;
    }
    const { count } = await prisma.incomingSupplierDocument.updateMany({
      where: {
        reviewState: { in: ["NOT_INVOICE", "RECEIPT", "COPY"] },
        ...(ids.length > 0 ? { id: { in: ids } } : {}),
      },
      data: {
        reviewState: "UNASSIGNED",
        reviewReason: null,
        mainDocumentId: null,
      },
    });
    out(`visszaállítva: ${count} dokumentum\n`);
    return 0;
  }

  const report = await sortSuggestions(
    {
      pending: async () =>
        (
          await prisma.incomingSupplierDocument.findMany({
            where: { reviewState: "UNASSIGNED" },
            orderBy: { createdAt: "asc" },
            select,
          })
        ).map(asRow),
      stored: async () =>
        (
          await prisma.incomingSupplierDocument.findMany({
            where: { reviewState: null },
            select,
          })
        ).map(asRow),
      pile: async (ids, reason) =>
        (
          await prisma.incomingSupplierDocument.updateMany({
            // a feltétel a frissítésben is áll: egy közben eldöntött sor nem íródik át
            where: { id: { in: [...ids] }, reviewState: "UNASSIGNED" },
            data: { reviewState: "NOT_INVOICE", reviewReason: reason },
          })
        ).count,
      attach: async (receiptId, mainId) =>
        (
          await prisma.incomingSupplierDocument.updateMany({
            where: { id: receiptId, reviewState: "UNASSIGNED" },
            data: { reviewState: "RECEIPT", mainDocumentId: mainId },
          })
        ).count,
    },
    apply,
  );
  out(`${apply ? "ÉLES" : "SZÁRAZ"} javasolt-számlák átsorolás\n`);
  out(sortReport(report, apply));
  return 0;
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
