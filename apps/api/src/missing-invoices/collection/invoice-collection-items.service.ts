import {
  INVOICE_COLLECTION_ITEM_SOURCES,
  INVOICE_COLLECTION_ITEM_VERDICTS,
  type InvoiceCollectionItemRow,
  type InvoiceCollectionItemSource,
  type InvoiceCollectionItemVerdict,
  type InvoiceCollectionItemsResponse,
  type InvoiceCollectionRunsResponse,
} from "@acropora/types";
import { BadRequestException, Injectable } from "@nestjs/common";

import {
  InvoiceCollectionItemsRepository,
  STORED_VERDICTS,
  type CollectionItemRow,
  type CollectionItemsCursor,
  type CollectionRunRecord,
} from "./invoice-collection-items.repository.js";

export const COLLECTION_ITEMS_DEFAULT_LIMIT = 200;
export const COLLECTION_ITEMS_MAX_LIMIT = 500;
export const COLLECTION_RUNS_DEFAULT_LIMIT = 10;
export const COLLECTION_RUNS_MAX_LIMIT = 50;

function oneOf<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  name: string,
): T | undefined {
  if (value === undefined || value === "") return undefined;
  if (!(allowed as readonly string[]).includes(value))
    throw new BadRequestException(
      `A(z) ${name} értéke nem ismert: ${value.slice(0, 40)}.`,
    );
  return value as T;
}

/** A page's cursor: `<createdAt ISO>_<id>`, the last row of the previous page (the list is newest first, ties by id). */
export function cursorOf(row: { createdAt: Date; id: string }): string {
  return `${row.createdAt.toISOString()}_${row.id}`;
}

export function parseCursor(
  value: string | undefined,
): CollectionItemsCursor | undefined {
  if (value === undefined || value === "") return undefined;
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)_([A-Za-z0-9-]{1,64})$/.exec(
      value,
    );
  const createdAt = match ? new Date(match[1]!) : null;
  if (!match || !createdAt || Number.isNaN(createdAt.getTime()))
    throw new BadRequestException(
      "A before értéke a nextBefore alakja legyen: <időpont>_<azonosító>.",
    );
  return { createdAt, id: match[2]! };
}

/** The search: 2 to 64 characters after trimming (a file name part or an invoice number). */
export function parseSearch(value: string | undefined): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (text.length < 2 || text.length > 64)
    throw new BadRequestException("A keresés 2 és 64 karakter közötti legyen.");
  return text;
}

export function parseLimit(value: string | undefined): number {
  if (value === undefined || value === "")
    return COLLECTION_ITEMS_DEFAULT_LIMIT;
  const parsed = Number(value);
  if (
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > COLLECTION_ITEMS_MAX_LIMIT
  )
    throw new BadRequestException(
      `A limit 1 és ${COLLECTION_ITEMS_MAX_LIMIT} közötti egész szám.`,
    );
  return parsed;
}

/** A tárolt fájlok ítéletei: ezek dokumentumként úgyis ott vannak a rendszerben. */

/**
 * A balazs@ postafiók (Balázs saját levelezése) NEM tárolt fájljairól a
 * fájlnév és a levélazonosító nem megy ki (barracuda #1827): a `finance.view`
 * jog nem Balázs magánlevelezésének a jele, és egy nem számla melléklet neve
 * (szerződés, ajánlat, emlékeztető) magánügyre is utalhat. Az ítélet, a forrás
 * és az idő kimegy, a darabszámok is. Az info@ és a Drive sorai teljesek. Egy
 * ismeretlen ítélet a visszatartott oldalon áll: a hiba iránya a titkosság.
 */
function withheld(row: CollectionItemRow): boolean {
  return row.source === "BALAZS_MAIL" && !STORED_VERDICTS.has(row.verdict);
}

function toRow(row: CollectionItemRow): InvoiceCollectionItemRow {
  const hide = withheld(row);
  return {
    id: row.id,
    source: row.source as InvoiceCollectionItemSource,
    externalId: hide ? null : row.externalId,
    fileName: hide ? null : row.fileName,
    verdict: row.verdict as InvoiceCollectionItemVerdict,
    documentId: row.documentId,
    // az ok nem tartalom: a balazs@ visszatartott soránál is kimegy (a fájlnév és az azonosító nem)
    reason: row.reason as InvoiceCollectionItemRow["reason"],
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * A GYŰJTŐ ÍTÉLETEI OLVASHATÓAN (acrobot 35522): Balázs maga lássa, mi lett egy
 * levél PDF-jéből, a `fleet_ro` jog nélkül. A szűrő az ítélet és a forrás; a
 * darabszámok a forrásra szólnak, az ítélet-szűrőtől függetlenül, hogy a
 * kapcsolók mutassák, mi van a többiben.
 */
@Injectable()
export class InvoiceCollectionItemsService {
  constructor(private readonly repository: InvoiceCollectionItemsRepository) {}

  async list(query: {
    verdict?: string;
    source?: string;
    limit?: string;
    before?: string;
    q?: string;
  }): Promise<InvoiceCollectionItemsResponse> {
    const verdict = oneOf(
      query.verdict,
      INVOICE_COLLECTION_ITEM_VERDICTS,
      "ítélet",
    );
    const source = oneOf(
      query.source,
      INVOICE_COLLECTION_ITEM_SOURCES,
      "forrás",
    );
    const limit = parseLimit(query.limit);
    const before = parseCursor(query.before);
    const text = parseSearch(query.q);
    const q = text
      ? { text, documentIds: await this.repository.numberDocumentIds(text) }
      : undefined;
    // eggyel többet kérünk: ebből látszik, hogy a lista csonka
    const [rows, counts] = await Promise.all([
      this.repository.list(
        { verdict, source, ...(before ? { before } : {}), ...(q ? { q } : {}) },
        limit + 1,
      ),
      this.repository.counts(source),
    ]);
    const byVerdict = Object.fromEntries(
      INVOICE_COLLECTION_ITEM_VERDICTS.map((name) => [name, 0]),
    ) as Record<InvoiceCollectionItemVerdict, number>;
    for (const entry of counts)
      if (
        (INVOICE_COLLECTION_ITEM_VERDICTS as readonly string[]).includes(
          entry.verdict,
        )
      )
        byVerdict[entry.verdict as InvoiceCollectionItemVerdict] = entry.count;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(toRow),
      counts: byVerdict,
      limit,
      truncated: rows.length > limit,
      // where the next page starts: `before=<this>`; null on the last page
      nextBefore: rows.length > limit && last ? cursorOf(last) : null,
    };
  }

  /**
   * A LEGUTÓBBI FUTÁSOK (acrobot 49579): lefutott-e a szabály-verzió miatti újraolvasás, és mit hozott. A sikeres
   * futás nem ír naplósort, és a futás-tábla a `fleet_ro`-nak nem olvasható, ezért ez az egyetlen olvasható nyoma.
   */
  async runs(limit?: string): Promise<InvoiceCollectionRunsResponse> {
    const take = parseRunsLimit(limit);
    const rows = await this.repository.runs(take);
    return { items: rows.map(toRunRow), limit: take };
  }
}

export function parseRunsLimit(value: string | undefined): number {
  if (value === undefined || value === "") return COLLECTION_RUNS_DEFAULT_LIMIT;
  const parsed = Number(value);
  if (
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > COLLECTION_RUNS_MAX_LIMIT
  )
    throw new BadRequestException(
      `A limit 1 és ${COLLECTION_RUNS_MAX_LIMIT} közötti egész szám.`,
    );
  return parsed;
}

function toRunRow(row: CollectionRunRecord) {
  return {
    id: row.id,
    status: row.status,
    trigger: row.trigger,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    rulesVersion: row.rulesVersion,
    errorCode: row.errorCode,
    counts: {
      filesSeen: row.filesSeen,
      storedCount: row.storedCount,
      notInvoiceCount: row.notInvoiceCount,
      unmatchedCount: row.unmatchedCount,
      ownInvoiceCount: row.ownInvoiceCount,
      suggestedCount: row.suggestedCount,
      duplicateCount: row.duplicateCount,
      failedCount: row.failedCount,
    },
  };
}
