import "reflect-metadata";

import { pathToFileURL } from "node:url";

import { Prisma, prisma } from "@acropora/database";

import { ATTACH_PREFIX } from "../../billing/incoming-pdf-attach.js";
import { startOfBudapestDay } from "../../dashboard/budapest-day.js";
import { pdfTextLines } from "../../purchasing/supplier-invoice-import/pdf-text-lines.js";
import { InvoiceCollectionRepository } from "./invoice-collection.repository.js";
import { PENDING_STATES } from "./invoice-collection-suggestions.repository.js";
import {
  rereadReport,
  rereadStoredText,
  type StoredTextSelector,
} from "./stored-text-reread.js";

/**
 * TÁROLT DOKUMENTUMOK SZÖVEG-OLVASATA ÚJRA (`stored-text-reread.ts`).
 *
 *   pnpm --filter @acropora/api invoice-text:reread -- --number HU00008659
 *   pnpm --filter @acropora/api invoice-text:reread -- --ids id1,id2
 *   pnpm --filter @acropora/api invoice-text:reread -- --unread-uploads
 *   pnpm --filter @acropora/api invoice-text:reread -- --failed-uploads --since 2026-10-01
 *   pnpm --filter @acropora/api invoice-text:reread -- --pending-without-amount
 *   pnpm --filter @acropora/api invoice-text:reread -- --pending   (a Javasolt számlák lista minden sora)
 *     (a Javasolt számlák lista bruttó nélküli sorai; élesen: node dist/missing-invoices/collection/stored-text-reread.cli.js ...)
 *   ... ugyanez `--apply`-jal: csak ekkor ír
 *   ... és `--allow-clear`-rel: csak ekkor írhat meglévő számot üresre
 *
 * ALAPBÓL SZÁRAZ: kiírja, melyik dokumentum olvasata mi lenne, és nem ír. Az
 * `--apply` CSAK a megváltozott `textReading` mezőt írja. Kiválasztás nélkül
 * nem fut: egy teljes újraolvasás nem ennek a parancsnak a dolga.
 */
export function parseSelector(
  argv: readonly string[],
): StoredTextSelector | null {
  const value = (flag: string) => {
    const at = argv.indexOf(flag);
    return at >= 0 ? (argv[at + 1] ?? null) : null;
  };
  const ids = (value("--ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const number = value("--number")?.trim() || null;
  const unreadUploads = argv.includes("--unread-uploads");
  const pendingWithoutAmount = argv.includes("--pending-without-amount");
  const pending = argv.includes("--pending");
  const failedUploads = argv.includes("--failed-uploads");
  const sinceText = value("--since");
  // a --since csak napot fogad, és csak a --failed-uploads mellett: egy elírt
  // dátum nem futhat csendben az összes feltöltésre
  if (
    argv.includes("--since") &&
    (!failedUploads || sinceText === null || !isDay(sinceText))
  )
    return null;
  // a nap budapesti éjfele: a 10-01-i feltöltés 00:30-kor is a 10-01-é
  const since =
    sinceText === null
      ? null
      : startOfBudapestDay(new Date(`${sinceText}T12:00:00Z`));
  return ids.length > 0 ||
    number ||
    unreadUploads ||
    failedUploads ||
    pendingWithoutAmount ||
    pending
    ? {
        ids,
        number,
        ...(unreadUploads ? { unreadUploads: true as const } : {}),
        ...(failedUploads ? { failedUploads: { since } } : {}),
        ...(pendingWithoutAmount
          ? { pendingWithoutAmount: true as const }
          : {}),
        ...(pending ? { pending: true as const } : {}),
      }
    : null;
}

const isDay = (text: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(text) &&
  !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) &&
  new Date(`${text}T00:00:00Z`).toISOString().startsWith(text);

/**
 * A KIVÁLASZTÁS LEKÉRDEZÉSE (kiemelve, hogy a valódi adatbázison mérhető legyen:
 * a csatolt PDF a `--failed-uploads` alól kimarad, barracuda #1792).
 */
export function storedTextWhere(
  s: StoredTextSelector,
): Prisma.IncomingSupplierDocumentWhereInput {
  return {
    OR: [
      ...(s.ids.length ? [{ id: { in: [...s.ids] } }] : []),
      ...(s.unreadUploads
        ? [
            {
              origin: "UPLOAD",
              importResult: { equals: Prisma.AnyNull },
              textReading: { equals: Prisma.AnyNull },
            },
          ]
        : []),
      ...(s.failedUploads
        ? [
            {
              origin: "UPLOAD",
              status: "FAILED" as const,
              importResult: { equals: Prisma.AnyNull },
              // a PDF attached to an incoming invoice row carries that row's reading by design
              // (incoming-pdf-attach.ts); a reread from its text would overwrite it (barracuda #1792)
              NOT: { gmailMessageId: { startsWith: ATTACH_PREFIX } },
              ...(s.failedUploads.since
                ? { createdAt: { gte: s.failedUploads.since } }
                : {}),
            },
          ]
        : []),
      // the suggestions list's rows without a gross; the path filter matches a missing key, a null gross and a document
      // with no reading at all alike (measured on Postgres, stored-text-reread.integration.spec.ts)
      ...(s.pending ? [{ reviewState: { in: [...PENDING_STATES] } }] : []),
      ...(s.pendingWithoutAmount
        ? [
            {
              reviewState: { in: [...PENDING_STATES] },
              textReading: { path: ["gross"], equals: Prisma.AnyNull },
            },
          ]
        : []),
      ...(s.number
        ? [
            {
              textReading: {
                path: ["invoiceNumber"],
                equals: s.number,
              },
            },
          ]
        : []),
    ],
  };
}

async function main(argv: readonly string[]): Promise<number> {
  const apply = argv.includes("--apply");
  const allowClear = argv.includes("--allow-clear");
  const selector = parseSelector(argv);
  if (!selector) {
    process.stderr.write(
      "Adj meg kiválasztást: --ids id1,id2, --number <tárolt számlaszám>, --unread-uploads, --failed-uploads [--since ÉÉÉÉ-HH-NN] --pending-without-amount vagy --pending.\n",
    );
    return 2;
  }
  const repository = new InvoiceCollectionRepository();
  const rows = await rereadStoredText(
    {
      documents: (s) =>
        prisma.incomingSupplierDocument.findMany({
          where: storedTextWhere(s),
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            fileName: true,
            subject: true,
            content: true,
            textReading: true,
            importResult: true,
            kind: true,
            origin: true,
          },
        }),
      lines: (content) => pdfTextLines(content),
      navNumbers: (base) => repository.navNumbers(base),
      knownNumbers: () => repository.knownNumbers(),
      // a kézi feltöltés párosított terhelése (feltöltés vagy díjértesítő)
      narratives: async (documentId) =>
        (
          await prisma.bankTransactionMatch.findMany({
            where: {
              documentId,
              documentSource: { in: ["UPLOAD", "PREMIUM_NOTICE"] },
            },
            select: { bankTransaction: { select: { narrative: true } } },
          })
        ).map((match) => match.bankTransaction.narrative),
      save: async (id, reading, kind) => {
        await prisma.incomingSupplierDocument.update({
          where: { id },
          data: {
            textReading: reading as unknown as Prisma.InputJsonValue,
            ...(kind === "INVOICE" || kind === "PROFORMA" ? { kind } : {}),
          },
        });
      },
    },
    selector,
    apply,
    allowClear,
  );
  process.stdout.write(
    `${apply ? "ÉLES" : "SZÁRAZ"} szöveg-újraolvasás\n${rereadReport(rows, apply)}`,
  );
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
    .catch((error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
