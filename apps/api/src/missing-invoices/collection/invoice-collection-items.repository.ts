import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

export interface CollectionItemRow {
  id: string;
  source: string;
  externalId: string;
  fileName: string;
  verdict: string;
  documentId: string | null;
  reason: string | null;
  createdAt: Date;
}

/**
 * The verdicts of a STORED file: the only balazs@ rows whose file name and message id go out (`withheld` in the service). Here, so the
 * search below and the service read the same rule.
 */
export const STORED_VERDICTS: ReadonlySet<string> = new Set([
  "STORED",
  "SUGGESTED",
]);

/** Where a page goes on from (task os-begyujtes-sorok-lapozas): the last row of the previous page, by the list's own order. */
export interface CollectionItemsCursor {
  createdAt: Date;
  id: string;
}

export interface CollectionRunRecord {
  id: string;
  status: string;
  trigger: string;
  startedAt: Date;
  completedAt: Date | null;
  rulesVersion: string | null;
  errorCode: string | null;
  filesSeen: number;
  storedCount: number;
  notInvoiceCount: number;
  unmatchedCount: number;
  ownInvoiceCount: number;
  suggestedCount: number;
  duplicateCount: number;
  failedCount: number;
}

/**
 * A GYŰJTŐ ÍTÉLET-SORAINAK OLVASÁSA (acrobot 35522, J55388). Csak olvas, és a
 * fájl tartalmát soha: az `InvoiceCollectionItem` sora a forrás, a fájlnév, az
 * ítélet és a tárolt dokumentum azonosítója.
 */
@Injectable()
export class InvoiceCollectionItemsRepository {
  private readonly database = prisma;

  list(
    filter: {
      verdict?: string;
      source?: string;
      /** the rows after this one in the list's order (newest first): the next page */
      before?: CollectionItemsCursor;
      /** a search: the file name (any case), or the stored documents with this invoice number (`numberDocumentIds`) */
      q?: { text: string; documentIds: readonly string[] };
    },
    take: number,
  ): Promise<CollectionItemRow[]> {
    const and: object[] = [];
    if (filter.before)
      and.push({
        OR: [
          { createdAt: { lt: filter.before.createdAt } },
          { createdAt: filter.before.createdAt, id: { lt: filter.before.id } },
        ],
      });
    if (filter.q)
      and.push(
        // a withheld balazs@ row (not stored) is never searched: a hit on its hidden file name would tell what the name is
        {
          OR: [
            { source: { not: "BALAZS_MAIL" } },
            { verdict: { in: [...STORED_VERDICTS] } },
          ],
        },
        {
          OR: [
            { fileName: { contains: filter.q.text, mode: "insensitive" } },
            ...(filter.q.documentIds.length
              ? [{ documentId: { in: [...filter.q.documentIds] } }]
              : []),
          ],
        },
      );
    return this.database.invoiceCollectionItem.findMany({
      where: {
        ...(filter.verdict ? { verdict: filter.verdict } : {}),
        ...(filter.source ? { source: filter.source } : {}),
        ...(and.length ? { AND: and } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        source: true,
        externalId: true,
        fileName: true,
        verdict: true,
        documentId: true,
        reason: true,
        createdAt: true,
      },
    });
  }

  /** A legutóbbi futások, a legújabb elöl. */
  /**
   * The stored documents whose read invoice number holds the text (the same two readings as `sameNumberDocuments` in
   * invoice-collection.repository.ts): the collection rows that point to them are a search hit by number. At most 200.
   */
  async numberDocumentIds(text: string): Promise<string[]> {
    const rows = await this.database.incomingSupplierDocument.findMany({
      where: {
        OR: [
          { importResult: { path: ["invoiceNumber"], string_contains: text } },
          { textReading: { path: ["invoiceNumber"], string_contains: text } },
        ],
      },
      select: { id: true },
      take: 200,
    });
    return rows.map((row) => row.id);
  }

  runs(take: number): Promise<CollectionRunRecord[]> {
    return this.database.invoiceCollectionRun.findMany({
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        status: true,
        trigger: true,
        startedAt: true,
        completedAt: true,
        rulesVersion: true,
        errorCode: true,
        filesSeen: true,
        storedCount: true,
        notInvoiceCount: true,
        unmatchedCount: true,
        ownInvoiceCount: true,
        suggestedCount: true,
        duplicateCount: true,
        failedCount: true,
      },
    });
  }

  /** Ítéletenként a darabszám, a megadott forrásra (a verdikt-szűrő nélkül). */
  async counts(
    source?: string,
  ): Promise<Array<{ verdict: string; count: number }>> {
    const groups = await this.database.invoiceCollectionItem.groupBy({
      by: ["verdict"],
      where: source ? { source } : {},
      _count: { _all: true },
    });
    return groups.map((group) => ({
      verdict: group.verdict,
      count: group._count._all,
    }));
  }
}
