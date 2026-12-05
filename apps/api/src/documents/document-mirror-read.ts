import { prisma } from "@acropora/database";

import {
  checkDocumentMirror,
  MIRROR_OWNERS,
  mirrorIsClean,
  type MirrorOwner,
  type MirrorReport,
  type MirrorRow,
} from "./document-mirror-check.js";

/**
 * THE MIRROR CHECK'S READING, ONCE (task t-20261205-mirror-check-vegpont; acrobot 66472). The command (`document-mirror-check.cli.ts`) and the read only admin
 * endpoint (`document-mirror-check.controller.ts`) both call `readDocumentMirror`, so the two cannot answer differently. It only reads: three original tables,
 * the partner order's table, the shared store's links and the mirrored documents with no link. No write, no lock beyond what a plain SELECT takes.
 */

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

/** The report, or the reading's own failure (thrown): a failed reading is NOT "clean". */
export async function readDocumentMirror(): Promise<MirrorReport> {
  const [originals, mirrored, unlinked] = await Promise.all([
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
  return checkDocumentMirror(originals, mirrored, unlinked);
}

/** How many ids a summary carries as a sample: enough to find a fault, never a list of the store. */
export const MIRROR_SAMPLE_SIZE = 10;

export interface MirrorSummary {
  clean: boolean;
  counts: MirrorReport["counts"];
  /** an original row with no link: the copy or a trigger did not run for it */
  missing: { total: number; sample: { owner: MirrorOwner; id: string }[] };
  /** a link with no original row: a delete that did not reach the copy */
  orphan: { total: number; sample: { owner: MirrorOwner; id: string }[] };
  /** both exist, and a field disagrees: which fields, never their values */
  differing: {
    total: number;
    sample: { owner: MirrorOwner; id: string; fields: string[] }[];
  };
  /** a mirrored document with no link at all */
  unlinkedDocuments: { total: number; sample: string[] };
}

/**
 * THE REPORT AS AN ANSWER A PERSON CAN READ OVER HTTP: the same counts, the totals of every kind of difference, and at most `MIRROR_SAMPLE_SIZE` ids of each.
 * Ids and field NAMES only: no file name (free text, may hold a person's name), no hash, no size, no storage key.
 */
export function summariseDocumentMirror(
  report: MirrorReport,
  sampleSize: number = MIRROR_SAMPLE_SIZE,
): MirrorSummary {
  return {
    // the checker's own verdict, not a second copy of it: the command and the endpoint must call the same state clean
    clean: mirrorIsClean(report),
    counts: report.counts,
    missing: {
      total: report.missing.length,
      sample: report.missing.slice(0, sampleSize),
    },
    orphan: {
      total: report.orphan.length,
      sample: report.orphan.slice(0, sampleSize),
    },
    differing: {
      total: report.differing.length,
      sample: report.differing.slice(0, sampleSize),
    },
    unlinkedDocuments: {
      total: report.unlinkedDocuments.length,
      sample: report.unlinkedDocuments.slice(0, sampleSize),
    },
  };
}
