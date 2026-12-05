import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import {
  checkDocumentMirror,
  describeDocumentMirror,
  MIRROR_OWNERS,
  mirrorIsClean,
  type MirrorOwner,
  type MirrorRow,
} from "./document-mirror-check.js";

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

async function fetchOriginals(): Promise<MirrorRow[]> {
  const common = {
    id: true,
    type: true,
    sizeBytes: true,
    sha256: true,
    storageKey: true,
  } as const;
  const [jobs, worksheets, assets, orders] = await Promise.all([
    prisma.serviceJobDocument.findMany({
      select: { ...common, serviceJobId: true },
    }),
    prisma.worksheetDocument.findMany({
      select: { ...common, worksheetId: true },
    }),
    prisma.assetDocument.findMany({ select: { ...common, assetId: true } }),
    // the partner order's documents keep no hash: the copy's is computed from the bytes, and this check does not read bytes
    prisma.partnerOrderDocument.findMany({
      select: {
        id: true,
        orderId: true,
        step: true,
        sizeBytes: true,
        storageKey: true,
      },
    }),
  ]);
  const row = (
    owner: MirrorOwner,
    ownerId: string,
    r: Omit<MirrorRow, "owner" | "ownerId">,
  ): MirrorRow => ({
    owner,
    id: r.id,
    ownerId,
    type: r.type,
    sizeBytes: r.sizeBytes,
    sha256: r.sha256,
    storageKey: r.storageKey,
  });
  return [
    ...jobs.map((r) => row("SERVICE_JOB", r.serviceJobId, r)),
    ...worksheets.map((r) => row("WORKSHEET", r.worksheetId, r)),
    ...assets.map((r) => row("ASSET", r.assetId, r)),
    ...orders.map((r) =>
      row("ORDER", r.orderId, { ...r, type: r.step, sha256: null }),
    ),
  ];
}

async function fetchMirrored(): Promise<MirrorRow[]> {
  const links = await prisma.documentLink.findMany({
    where: {
      ownerType: { in: [...MIRROR_OWNERS] },
      document: { mirrored: true },
    },
    select: {
      documentId: true,
      ownerType: true,
      ownerId: true,
      role: true,
      document: {
        select: { sizeBytes: true, sha256: true, storageKey: true },
      },
    },
  });
  return links.map((link) => ({
    // the query asked for the mirrored owner types only
    owner: link.ownerType as MirrorOwner,
    id: link.documentId,
    ownerId: link.ownerId,
    type: link.role,
    sizeBytes: link.document.sizeBytes,
    // not compared for ORDER (see fetchOriginals)
    sha256: link.ownerType === "ORDER" ? null : link.document.sha256,
    storageKey: link.document.storageKey,
  }));
}

export async function main(
  _argv: readonly string[],
  out: Sink = STDOUT,
): Promise<number> {
  let originals: MirrorRow[];
  let mirrored: MirrorRow[];
  let unlinked: string[];
  try {
    [originals, mirrored, unlinked] = await Promise.all([
      fetchOriginals(),
      fetchMirrored(),
      prisma.document
        // the store's OWN documents may stand without an owner (a last unlink keeps a document its class keeps): only a mirror
        // without its link is a fault
        .findMany({
          where: { mirrored: true, links: { none: {} } },
          select: { id: true },
        })
        .then((rows) => rows.map((r) => r.id)),
    ]);
  } catch (cause) {
    process.stderr.write(`a lekerdezes elhasalt: ${String(cause)}\n`);
    return 2;
  }

  const report = checkDocumentMirror(originals, mirrored, unlinked);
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
