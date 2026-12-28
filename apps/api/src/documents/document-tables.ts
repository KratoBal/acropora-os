import { prisma } from "@acropora/database";

import {
  DOCUMENT_OWNERS,
  type DocumentKey,
  type DocumentOwner,
} from "../service-assets/document-store/document-store.js";

/**
 * THE ONE LIST OF TABLES THAT HOLD DOCUMENT BYTES, DEFINED IN ONE PLACE.
 *
 * Two readers used to keep their own lists of the same tables: the quota sum
 * (`document-bytes-in-use.ts`, ten tables written out by hand) and the store
 * reconciliation (`store-reconciliation.cli.ts`, one query per owner). A table
 * added to one and forgotten in the other makes the two disagree about what the
 * volume holds, and nothing turns red: the quota under-reads, or the
 * reconciliation calls a live file an orphan.
 *
 * Both now read THIS list. A table is one entry, and the entry says three
 * things the readers need: where its bytes live (`placement`), how its rows map
 * to files on the volume (`rows`, volume tables only) and whether it counts
 * toward the quota (`quota`), with the reason when it does not. Nothing is
 * left out silently: a table that does not count is still named here.
 *
 * === THE THREE PLACEMENTS ===
 *
 * `volume`        the table has a storage key and its files can sit on the
 *                 document volume. One entry per `DOCUMENT_OWNERS` value: the
 *                 map below is a `Record<DocumentOwner, ...>`, so a new owner is
 *                 a COMPILE error until it has an entry here.
 * `inline`        the table has a `storageKey` column, but no writer fills it:
 *                 the bytes stand in the row (`content`). They count toward the
 *                 quota (the sum is `sizeBytes` over all rows) and the
 *                 reconciliation does not see them, because they have no owner
 *                 directory on the volume.
 * `database-only` the bytes live in the database and the table has no storage
 *                 key at all. They are not on the volume, so they are not in a
 *                 quota that is about the volume, and the reconciliation has
 *                 nothing to compare. Named here so that nobody has to wonder
 *                 whether they were forgotten.
 *
 * THE SHARED `Document` STORE IS A VOLUME TABLE WITH TWO KINDS OF ROW
 * (t-20261204-dokumodell-tar). Its MIRRORED rows copy rows of four tables
 * listed here (same id, size and storage key): their bytes are counted, and
 * their files reconciled, on the original row, so the entry leaves them out
 * (counting them too would take every file from the quota twice). Its OWN rows
 * (step 2) hold their bytes, under the `document` owner: those count.
 *
 * === WHAT THIS CHANGES AND WHAT IT DOES NOT ===
 *
 * The quota sum is the same ten tables as before, and the reconciliation reads
 * the same ten owners with the same queries. The billing tables (`Invoice`,
 * `ExternalBillingDocument`) are read exactly as before, and they still do NOT
 * count toward the quota: they carry no size column, so there is nothing to
 * sum (the same limit the `ProductImage` case already states). Counting them
 * would need a new column on the billing tables, which is a separate decision.
 */

/** The database client type, so that a test can hand in a stand-in. */
export type DocumentDb = typeof prisma;

/**
 * One file the database says should be on the volume. `sizeBytes` is `null`
 * when the table does not keep a size: `null` means "we do not know", and zero
 * would claim the file is empty.
 */
export interface RowWithSize {
  key: DocumentKey;
  sizeBytes: number | null;
}

/** Whether a table counts toward the quota, and if not, why not. */
export type DocumentQuota =
  | { counts: true; bytes: (db: DocumentDb) => Promise<number> }
  | { counts: false; reason: string };

interface DocumentTableBase {
  /** The Prisma model name, as it stands in `schema.prisma`. */
  table: string;
  /** One sentence: what the table holds. */
  holds: string;
  quota: DocumentQuota;
}

export interface VolumeTable extends DocumentTableBase {
  placement: "volume";
  owner: DocumentOwner;
  /**
   * The tables some of this table's rows copy, when it has such rows (only `Document`). Those rows are left out of `quota` and
   * `rows`; each table named here must be a counted entry of this list.
   */
  mirrors?: readonly string[];
  /** Every row that claims a file on the volume (the reconciliation's input). */
  rows: () => Promise<RowWithSize[]>;
}

export interface InlineTable extends DocumentTableBase {
  placement: "inline";
  quota: { counts: true; bytes: (db: DocumentDb) => Promise<number> };
}

export interface DatabaseOnlyTable extends DocumentTableBase {
  placement: "database-only";
  quota: { counts: false; reason: string };
}

export type DocumentTable = VolumeTable | InlineTable | DatabaseOnlyTable;

/** Sum of a `sizeBytes` aggregate, a missing sum counted as zero (an empty table). */
const sum = (result: { _sum: { sizeBytes: number | null } }): number =>
  result._sum.sizeBytes ?? 0;

const NO_SIZE_COLUMN =
  "the table has no size column, so there is nothing to sum; counting it needs a new column, a separate decision";

/**
 * THE VOLUME TABLES, ONE PER OWNER. The `Record` shape is the point: it is the
 * compile-time guard that a new `DOCUMENT_OWNERS` value cannot be added
 * without a line here.
 *
 * The row queries are the reconciliation's, moved unchanged from
 * `store-reconciliation.cli.ts`; the quota entries are the quota sum's, moved
 * unchanged from `document-bytes-in-use.ts`.
 */
export const VOLUME_TABLES: Record<DocumentOwner, VolumeTable> = {
  quote: {
    placement: "volume",
    owner: "quote",
    table: "QuoteVersion",
    holds: "the PDF of a quote version (pdfStorageKey)",
    quota: { counts: false, reason: NO_SIZE_COLUMN },
    rows: async () =>
      (
        await prisma.quoteVersion.findMany({
          where: { pdfStorageKey: { not: null } },
          select: { quoteId: true, pdfStorageKey: true },
        })
      ).map((v) => ({
        key: {
          owner: "quote" as const,
          ownerId: v.quoteId,
          documentId: v.pdfStorageKey!.split("/").pop() ?? v.pdfStorageKey!,
        },
        sizeBytes: null,
      })),
  },
  asset: {
    placement: "volume",
    owner: "asset",
    table: "AssetDocument",
    holds: "files attached to an asset",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(await db.assetDocument.aggregate({ _sum: { sizeBytes: true } })),
    },
    rows: async () =>
      (
        await prisma.assetDocument.findMany({
          where: { storageKey: { not: null } },
          select: { assetId: true, id: true, sizeBytes: true },
        })
      ).map((row) => ({
        key: {
          owner: "asset" as const,
          ownerId: row.assetId,
          documentId: row.id,
        },
        sizeBytes: row.sizeBytes,
      })),
  },
  worksheet: {
    placement: "volume",
    owner: "worksheet",
    table: "WorksheetDocument",
    holds: "photos, other files and the generated sheets of a worksheet",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.worksheetDocument.aggregate({ _sum: { sizeBytes: true } }),
        ),
    },
    rows: async () =>
      (
        await prisma.worksheetDocument.findMany({
          where: { storageKey: { not: null } },
          select: { worksheetId: true, id: true, sizeBytes: true },
        })
      ).map((row) => ({
        key: {
          owner: "worksheet" as const,
          ownerId: row.worksheetId,
          documentId: row.id,
        },
        sizeBytes: row.sizeBytes,
      })),
  },
  "service-job": {
    placement: "volume",
    owner: "service-job",
    table: "ServiceJobDocument",
    holds: "photos and files attached to a service ticket",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.serviceJobDocument.aggregate({ _sum: { sizeBytes: true } }),
        ),
    },
    rows: async () =>
      (
        await prisma.serviceJobDocument.findMany({
          where: { storageKey: { not: null } },
          select: { serviceJobId: true, id: true, sizeBytes: true },
        })
      ).map((row) => ({
        key: {
          owner: "service-job" as const,
          ownerId: row.serviceJobId,
          documentId: row.id,
        },
        sizeBytes: row.sizeBytes,
      })),
  },
  /**
   * The key is read back from the STORED `storageKey`, not recomputed from the
   * URL: the key comes from a hash of the URL, and if that computation ever
   * changed, every old file would look like an orphan.
   */
  product: {
    placement: "volume",
    owner: "product",
    table: "ProductImage",
    holds: "the stored copy of a product image",
    quota: { counts: false, reason: NO_SIZE_COLUMN },
    rows: async () =>
      (
        await prisma.productImage.findMany({
          where: { storageKey: { not: null } },
          select: { productId: true, storageKey: true },
        })
      ).map((row) => ({
        key: {
          owner: "product" as const,
          ownerId: row.productId,
          documentId: row.storageKey!.split("/").pop() ?? row.storageKey!,
        },
        sizeBytes: null,
      })),
  },
  /** The invoice preview PDF carries only `pdfStorageKey`, no size: the `product` pattern. */
  invoice: {
    placement: "volume",
    owner: "invoice",
    table: "Invoice",
    holds: "the invoice preview PDF (pdfStorageKey)",
    quota: { counts: false, reason: NO_SIZE_COLUMN },
    rows: async () =>
      (
        await prisma.invoice.findMany({
          where: { pdfStorageKey: { not: null } },
          select: { id: true, pdfStorageKey: true },
        })
      ).map((row) => ({
        key: {
          owner: "invoice" as const,
          ownerId: row.id,
          documentId: row.pdfStorageKey!.split("/").pop() ?? row.pdfStorageKey!,
        },
        sizeBytes: null,
      })),
  },
  /** The PDF of an outgoing invoice issued by an external source: the same pattern as `invoice`. */
  "external-invoice": {
    placement: "volume",
    owner: "external-invoice",
    table: "ExternalBillingDocument",
    holds:
      "the PDF of an outgoing invoice from an external source (pdfStorageKey)",
    quota: { counts: false, reason: NO_SIZE_COLUMN },
    rows: async () =>
      (
        await prisma.externalBillingDocument.findMany({
          where: { pdfStorageKey: { not: null } },
          select: { id: true, pdfStorageKey: true },
        })
      ).map((row) => ({
        key: {
          owner: "external-invoice" as const,
          ownerId: row.id,
          documentId: row.pdfStorageKey!.split("/").pop() ?? row.pdfStorageKey!,
        },
        sizeBytes: null,
      })),
  },
  /**
   * The chat attachment: the original with its size, and for an image the
   * thumbnail (`<id>-thumb`) without one, because the table keeps no size for it.
   */
  message: {
    placement: "volume",
    owner: "message",
    table: "MessageAttachment",
    holds: "an attachment of a chat message, and its thumbnail",
    // AN EXPIRED ROW HAS NO FILE (t-20261205-dokumodell-torlo, barracuda on #3225): the retention cleanup took the file and its
    // thumbnail and kept the row. It counts toward neither the quota nor the files the reconciliation expects, or the cleanup would
    // free nothing and every run would leave "missing" files behind for the reconciliation to report.
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.messageAttachment.aggregate({
            where: { expiredAt: null },
            _sum: { sizeBytes: true },
          }),
        ),
    },
    rows: async () =>
      (
        await prisma.messageAttachment.findMany({
          where: { expiredAt: null },
          select: {
            id: true,
            conversationId: true,
            sizeBytes: true,
            thumbnailKey: true,
          },
        })
      ).flatMap((row) => [
        {
          key: {
            owner: "message" as const,
            ownerId: row.conversationId,
            documentId: row.id,
          },
          sizeBytes: row.sizeBytes,
        },
        ...(row.thumbnailKey
          ? [
              {
                key: {
                  owner: "message" as const,
                  ownerId: row.conversationId,
                  documentId: `${row.id}-thumb`,
                },
                sizeBytes: null,
              },
            ]
          : []),
      ]),
  },
  mortality: {
    placement: "volume",
    owner: "mortality",
    table: "MortalityRecordDocument",
    holds: "the photos of a mortality record",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.mortalityRecordDocument.aggregate({
            _sum: { sizeBytes: true },
          }),
        ),
    },
    rows: async () =>
      (
        await prisma.mortalityRecordDocument.findMany({
          where: { storageKey: { not: null } },
          select: { mortalityRecordId: true, id: true, sizeBytes: true },
        })
      ).map((row) => ({
        key: {
          owner: "mortality" as const,
          ownerId: row.mortalityRecordId,
          documentId: row.id,
        },
        sizeBytes: row.sizeBytes,
      })),
  },
  "operations-log": {
    placement: "volume",
    owner: "operations-log",
    table: "OperationsLogEntryDocument",
    holds: "the images of the photo fields of an operations log entry",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.operationsLogEntryDocument.aggregate({
            _sum: { sizeBytes: true },
          }),
        ),
    },
    rows: async () =>
      (
        await prisma.operationsLogEntryDocument.findMany({
          where: { storageKey: { not: null } },
          select: { entryId: true, id: true, sizeBytes: true },
        })
      ).map((row) => ({
        key: {
          owner: "operations-log" as const,
          ownerId: row.entryId,
          documentId: row.id,
        },
        sizeBytes: row.sizeBytes,
      })),
  },
  "mpl-day-close": {
    placement: "volume",
    owner: "mpl-day-close",
    table: "MplDayCloseManifest",
    holds: "the handover list (PDF) of an MPL day close",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.mplDayCloseManifest.aggregate({
            _sum: { sizeBytes: true },
          }),
        ),
    },
    rows: async () =>
      (
        await prisma.mplDayCloseManifest.findMany({
          select: { dayCloseId: true, id: true, sizeBytes: true },
        })
      ).map((row) => ({
        key: {
          owner: "mpl-day-close" as const,
          ownerId: row.dayCloseId,
          documentId: row.id,
        },
        sizeBytes: row.sizeBytes,
      })),
  },
  document: {
    placement: "volume",
    owner: "document",
    table: "Document",
    holds:
      "the shared document store: its own documents (aquarium, partner, supplier) and the copies of four tables",
    mirrors: [
      "ServiceJobDocument",
      "WorksheetDocument",
      "AssetDocument",
      "PartnerOrderDocument",
    ],
    quota: {
      counts: true,
      // the own rows only: a mirrored row's bytes count on its original table
      bytes: async (db) =>
        sum(
          await db.document.aggregate({
            where: { mirrored: false },
            _sum: { sizeBytes: true },
          }),
        ),
    },
    rows: async () =>
      (
        await prisma.document.findMany({
          where: { mirrored: false, storageKey: { not: null } },
          select: { id: true, sizeBytes: true },
        })
      ).map((row) => ({
        key: {
          owner: "document" as const,
          ownerId: row.id,
          documentId: row.id,
        },
        sizeBytes: row.sizeBytes,
      })),
  },
};

/**
 * THE INLINE TABLES: a `storageKey` column exists, and no writer fills it.
 * Measured in the code on 2026-12-04 (the maintenance package states the same
 * for the order form and the certificate); NOT measured on any database row.
 * They have no owner on the volume, so the reconciliation does not see them. If
 * a writer ever starts to fill the key, the file lands on the volume with no
 * owner directory: that is the moment this entry has to become a volume table.
 */
const INLINE_TABLES: InlineTable[] = [
  {
    placement: "inline",
    table: "ContractDocument",
    holds: "a document attached to a contract",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(await db.contractDocument.aggregate({ _sum: { sizeBytes: true } })),
    },
  },
  {
    placement: "inline",
    table: "MaintenanceOrderDocument",
    holds:
      "the generated, signed or customer's own order form of a maintenance order",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.maintenanceOrderDocument.aggregate({
            _sum: { sizeBytes: true },
          }),
        ),
    },
  },
  {
    placement: "inline",
    table: "CompletionCertificateDocument",
    holds: "the generated or signed completion certificate",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.completionCertificateDocument.aggregate({
            _sum: { sizeBytes: true },
          }),
        ),
    },
  },
  {
    placement: "inline",
    table: "PartnerOrderDocument",
    holds:
      "a document of a partner order (inquiry, quote, signed forms, invoice)",
    quota: {
      counts: true,
      bytes: async (db) =>
        sum(
          await db.partnerOrderDocument.aggregate({
            _sum: { sizeBytes: true },
          }),
        ),
    },
  },
];

const NOT_ON_THE_VOLUME =
  "the bytes live in the database, not on the document volume, so they are not in a quota that is about the volume";

/**
 * THE DATABASE-ONLY TABLES, NAMED ON PURPOSE. A table with no storage key is
 * invisible to both readers by shape; without a line here it would be left out
 * in silence, which looks exactly like "forgotten". `schema.prisma` has no
 * `storageKey` on any of them, and the spec asserts that: the day one gets a
 * key, it must move to a volume or inline entry.
 */
const DATABASE_ONLY_TABLES: DatabaseOnlyTable[] = [
  {
    placement: "database-only",
    table: "IncomingSupplierDocument",
    holds: "the PDF of an incoming invoice or pro forma (`content`, required)",
    quota: { counts: false, reason: NOT_ON_THE_VOLUME },
  },
  {
    placement: "database-only",
    table: "ServiceDraftAttachment",
    holds:
      "an attachment of a service ticket draft from a mail (`content`, required)",
    quota: { counts: false, reason: NOT_ON_THE_VOLUME },
  },
  {
    placement: "database-only",
    table: "CashRegisterFile",
    holds:
      "the gzipped OPGN XML downloaded from the tax authority (`payloadGzip`)",
    quota: { counts: false, reason: NOT_ON_THE_VOLUME },
  },
];

/** Every table, once. The readers iterate this; nothing else lists tables. */
export const DOCUMENT_TABLES: readonly DocumentTable[] = [
  ...DOCUMENT_OWNERS.map((owner) => VOLUME_TABLES[owner]),
  ...INLINE_TABLES,
  ...DATABASE_ONLY_TABLES,
];
