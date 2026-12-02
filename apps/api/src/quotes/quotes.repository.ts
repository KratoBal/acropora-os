import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

import { customerSnapshot } from "./quote-publish.service.js";
import type {
  CreateQuoteInput,
  QuoteCloseReasonValue,
  QuoteStatusValue,
  UpdateQuoteInput,
} from "@acropora/types";

import { createdAtRange } from "./quote-created-range.js";
import {
  quoteListOrderBy,
  type QuoteSortDirection,
  type QuoteSortField,
} from "./quote-list-order.js";
import { expiredWhere } from "./quote-expiry.js";
import { nextQuoteNumber } from "./quote-number.js";
import type { TemplateBlock } from "./quote-editor-input.js";
/** Bounded list projection: newest version summary only; no child collections or JSON. */
export const QUOTE_LIST_SELECT = {
  id: true,
  quoteNumber: true,
  title: true,
  status: true,
  customerId: true,
  ownerUserId: true,
  createdAt: true,
  updatedAt: true,
  customer: { select: { displayName: true } },
  createdBy: { select: { displayName: true } },
  versions: {
    orderBy: { versionNumber: "desc" },
    take: 1,
    select: {
      id: true,
      versionNumber: true,
      status: true,
      validUntil: true,
      currency: true,
      priceDisplay: true,
      publishedAt: true,
    },
  },
} satisfies Prisma.QuoteSelect;
/** P8: the list's filters, all optional and combined. */
export interface QuoteListFilter {
  q?: string;
  status?: QuoteStatusValue;
  closeReason?: QuoteCloseReasonValue;
  expired?: boolean;
  /** The creation day (Budapest, `YYYY-MM-DD`), both ends included (`createdAtRange`). */
  createdFrom?: string;
  createdTo?: string;
  /** The column the list is sorted by and the direction (`quoteListOrderBy`); default: modified last first. */
  sort?: QuoteSortField;
  direction?: QuoteSortDirection;
}
export type QuoteListRow = Prisma.QuoteGetPayload<{
  select: typeof QUOTE_LIST_SELECT;
}>;
/** Only what names a linked variant on the internal detail (P1). */
const VARIANT_LABEL_SELECT = {
  sku: true,
  name: true,
  product: { select: { name: true } },
} satisfies Prisma.ProductVariantSelect;
/** The detail tree; the mapper decides per audience what leaves. */
/** P6: what the quote shows of the project started from it. */
export const HANDOFF_SUMMARY_SELECT = {
  executedAt: true,
  plan: true,
  executedBy: { select: { displayName: true } },
  project: { select: { id: true, projectNumber: true, name: true } },
} satisfies Prisma.QuoteProjectHandoffSelect;
export const QUOTE_DETAIL_INCLUDE = {
  versions: {
    orderBy: { versionNumber: "asc" },
    include: {
      blocks: {
        orderBy: { position: "asc" },
        include: {
          items: {
            orderBy: { position: "asc" },
            include: { variant: { select: VARIANT_LABEL_SELECT } },
          },
        },
      },
      bomItems: {
        orderBy: [{ quoteItemId: "asc" }, { position: "asc" }],
        include: { variant: { select: VARIANT_LABEL_SELECT } },
      },
      milestones: {
        orderBy: { position: "asc" },
        include: { proformaInvoice: { select: { id: true, status: true } } },
      },
    },
  },
  events: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { actor: { select: { displayName: true } } },
  },
  mailDeliveries: {
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      version: { select: { versionNumber: true } },
      initiatedBy: { select: { displayName: true } },
    },
  },
  acceptances: {
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: {
      version: { select: { versionNumber: true } },
      recordedBy: { select: { displayName: true } },
      revokedBy: { select: { displayName: true } },
    },
  },
  customer: { select: { displayName: true } },
  owner: { select: { displayName: true } },
  createdBy: { select: { displayName: true } },
  handoff: { select: HANDOFF_SUMMARY_SELECT },
} satisfies Prisma.QuoteInclude;
export type QuoteRow = Prisma.QuoteGetPayload<{
  include: typeof QUOTE_DETAIL_INCLUDE;
}>;
export class QuoteWriteConflict extends Error {}
@Injectable()
export class QuotesRepository {
  find(id: string) {
    return prisma.quote.findUnique({
      where: { id },
      include: QUOTE_DETAIL_INCLUDE,
    });
  }
  /**
   * A MÁSOLATOK FORRÁSA (Luca, 672b8462): a megadott ajánlatok közül azokéi, amelyek másolatként jöttek létre. A forrás SZÁMA a létrehozás
   * eseményének adatából jön (a másolás oda írja), tehát a forrás törlése után is megvan; az azonosító a szám alapján oldódik fel, és
   * `null`, ha a forrás már nincs.
   */
  async copySources(
    quoteIds: string[],
  ): Promise<Map<string, { quoteNumber: string; quoteId: string | null }>> {
    const result = new Map<
      string,
      { quoteNumber: string; quoteId: string | null }
    >();
    if (!quoteIds.length) return result;
    const events = await prisma.quoteEvent.findMany({
      where: { quoteId: { in: quoteIds }, kind: "CREATED" },
      select: { quoteId: true, payload: true },
    });
    const numbers = new Map<string, string>();
    for (const event of events) {
      const payload = event.payload as Record<string, unknown> | null;
      const number = payload?.copiedFromQuoteNumber;
      if (typeof number === "string" && number)
        numbers.set(event.quoteId, number);
    }
    if (!numbers.size) return result;
    const sources = await prisma.quote.findMany({
      where: { quoteNumber: { in: [...new Set(numbers.values())] } },
      select: { id: true, quoteNumber: true },
    });
    const idByNumber = new Map(sources.map((s) => [s.quoteNumber, s.id]));
    for (const [quoteId, quoteNumber] of numbers)
      result.set(quoteId, {
        quoteNumber,
        quoteId: idByNumber.get(quoteNumber) ?? null,
      });
    return result;
  }
  /**
   * A VISSZAVONT AJÁNLAT HELYETTESÍTŐI: az ajánlatok, amik a megadott verziók másolataként jöttek létre (`copyAsNew` a forrás verziót
   * `createdFromVersionId`-ben tárolja; egy ajánlaton belüli új verzió ugyanazt a mezőt használja, ezért a saját ajánlat kizárva),
   * a legújabb elöl.
   */
  replacementsOf(quoteId: string, versionIds: string[]) {
    if (!versionIds.length) return Promise.resolve([]);
    return prisma.quote.findMany({
      where: {
        id: { not: quoteId },
        versions: { some: { createdFromVersionId: { in: versionIds } } },
      },
      select: { id: true, quoteNumber: true, status: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
  }
  template(id: string) {
    return prisma.quoteTemplate.findUnique({ where: { id } });
  }
  /** The template picker (P1): active templates, no JSON bodies. */
  templates() {
    return prisma.quoteTemplate.findMany({
      where: { archivedAt: null },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        priceDisplay: true,
        defaultValidityDays: true,
      },
    });
  }
  /**
   * The offered (non-optional) net total per version, summed IN the database:
   * the list stays bounded (no item rows are loaded), and the sum is exact.
   */
  async netTotals(versionIds: string[]): Promise<Map<string, string>> {
    if (!versionIds.length) return new Map();
    const rows = await prisma.$queryRaw<
      Array<{ versionId: string; total: Prisma.Decimal | null }>
    >(
      Prisma.sql`SELECT "versionId", SUM("quantity" * "unitNetPrice") AS "total"
        FROM "QuoteItem"
        WHERE "versionId" IN (${Prisma.join(versionIds)}) AND NOT "isOptional"
        GROUP BY "versionId"`,
    );
    const totals = new Map(
      versionIds.map((id) => [id, new Prisma.Decimal(0).toFixed(4)]),
    );
    for (const r of rows)
      totals.set(
        r.versionId,
        new Prisma.Decimal(r.total ?? 0).toDecimalPlaces(4).toFixed(4),
      );
    return totals;
  }
  /**
   * The offered (non-optional) GROSS total per version, as the PDF counts it (`quoteTotals` in `pdf/quote-pdf-layout.ts`): each line's net times
   * (1 + its own VAT rate), the lines summed UNROUNDED, in the database. The caller rounds the sum once with `quoteMoneyFixed`, the PDF's own
   * rounding, so a mixed-VAT quote's list gross is the PDF's gross.
   */
  async grossTotals(versionIds: string[]): Promise<Map<string, string>> {
    if (!versionIds.length) return new Map();
    const rows = await prisma.$queryRaw<
      Array<{ versionId: string; total: Prisma.Decimal | null }>
    >(
      Prisma.sql`SELECT "versionId", SUM("quantity" * "unitNetPrice" * (1 + "vatRatePercent" / 100)) AS "total"
        FROM "QuoteItem"
        WHERE "versionId" IN (${Prisma.join(versionIds)}) AND NOT "isOptional"
        GROUP BY "versionId"`,
    );
    const totals = new Map(versionIds.map((id) => [id, "0"]));
    for (const r of rows)
      totals.set(r.versionId, new Prisma.Decimal(r.total ?? 0).toFixed());
    return totals;
  }
  async list(page: number, pageSize: number, filter: QuoteListFilter = {}) {
    const { q } = filter;
    const where: Prisma.QuoteWhereInput = {
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" } },
              { quoteNumber: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
      // P8: the lifecycle filters; the expiry has its own status condition,
      // so it goes under AND and the two narrow each other
      // Luca (acrobot 64908, 2026-12-02): a VISSZAVONT ajánlat alapból nem látszik a listán, csak a "Visszavonva" állapot-szűrővel. A
      // kiválasztott állapot (akár a visszavont) és a lemondás-ok szűrő (ami a visszavontakra is vonatkozik) viszont mindent mutat.
      ...(filter.status
        ? { status: filter.status }
        : filter.closeReason
          ? {}
          : { status: { not: "CANCELLED" as const } }),
      ...(filter.closeReason ? { closeReason: filter.closeReason } : {}),
      ...(filter.expired ? { AND: [expiredWhere()] } : {}),
      ...(createdAtRange(filter) ? { createdAt: createdAtRange(filter)! } : {}),
    };
    const [items, total] = await prisma.$transaction(
      [
        prisma.quote.findMany({
          where,
          select: QUOTE_LIST_SELECT,
          orderBy: quoteListOrderBy(filter),
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.quote.count({ where }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    // P8: which of this page is expired, computed, not stored
    const expired = new Set(
      items.length
        ? (
            await prisma.quote.findMany({
              where: { id: { in: items.map((i) => i.id) }, ...expiredWhere() },
              select: { id: true },
            })
          ).map((row) => row.id)
        : [],
    );
    return { items, total, expired };
  }
  /**
   * `template` (P1): the checked blocks and milestones of a `QuoteTemplate`,
   * copied into version 1; the version remembers the template.
   */
  async create(
    input: CreateQuoteInput,
    actorUserId: string,
    template?: {
      id: string;
      blocks: TemplateBlock[];
      milestones: Array<{ label: string; percent: Prisma.Decimal }>;
    },
  ) {
    return prisma.$transaction(async (tx) => {
      const quoteNumber = await nextQuoteNumber(tx);
      const row = await tx.quote.create({
        data: {
          quoteNumber,
          title: input.title,
          customerId: input.customerId,
          ownerUserId: input.ownerUserId,
          createdById: actorUserId,
          versions: {
            create: {
              versionNumber: 1,
              validUntil: new Date(`${input.validUntil}T00:00:00Z`),
              currency: input.currency ?? "HUF",
              priceDisplay: input.priceDisplay ?? "NET",
              ...(template
                ? {
                    templateId: template.id,
                    blocks: {
                      create: template.blocks.map((b, position) => ({
                        position,
                        ...b,
                      })),
                    },
                    milestones: {
                      create: template.milestones.map((m, position) => ({
                        position,
                        ...m,
                      })),
                    },
                  }
                : {}),
            },
          },
        },
        select: QUOTE_LIST_SELECT,
      });
      await tx.quoteEvent.create({
        data: {
          quoteId: row.id,
          versionId: row.versions[0]!.id,
          kind: "CREATED",
          actorUserId,
          payload: {
            quoteNumber,
            versionNumber: 1,
            ...(template ? { outcome: "FROM_TEMPLATE" } : {}),
          },
        },
      });
      await tx.auditLog.create({
        data: {
          action: "quote.created",
          entityType: "Quote",
          entityId: row.id,
          userId: actorUserId,
          metadata: { quoteNumber },
        },
      });
      return tx.quote.findUniqueOrThrow({
        where: { id: row.id },
        select: QUOTE_LIST_SELECT,
      });
    });
  }
  async update(id: string, input: UpdateQuoteInput, actorUserId: string) {
    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>(
        Prisma.sql`SELECT "status" FROM "Quote" WHERE "id"=${id} FOR UPDATE`,
      );
      if (!locked.length) return null;
      if (locked[0]!.status !== "DRAFT") throw new QuoteWriteConflict();
      // Heads are editable only before publication; customer-visible snapshots stay untouched.
      if (
        await tx.quoteVersion.count({
          where: { quoteId: id, status: { not: "DRAFT" } },
        })
      )
        throw new QuoteWriteConflict();
      const before =
        input.customerId !== undefined
          ? await tx.quote.findUniqueOrThrow({
              where: { id },
              select: { customerId: true },
            })
          : null;
      await tx.quote.update({ where: { id }, data: input });
      const changedPartner =
        before !== null && before.customerId !== (input.customerId ?? null);
      if (changedPartner)
        // A COPY CARRIES THE SOURCE'S PARTNER SNAPSHOT (`quote-lifecycle.service.ts`, "Másolat új ajánlatként"; Luca 2026-11-20: the
        // partner could not be changed on a copy). The version's snapshot is what the PDF prints, so a swap rebuilds it for the new
        // partner at once (publication rebuilds it again from the quote's partner); no draft version keeps the old partner's data.
        await tx.quoteVersion.updateMany({
          where: { quoteId: id, status: "DRAFT" },
          data: {
            customerSnapshot:
              (await customerSnapshot(tx, input.customerId ?? null)) ??
              Prisma.DbNull,
          },
        });
      await tx.auditLog.create({
        data: {
          action: "quote.header_updated",
          entityType: "Quote",
          entityId: id,
          userId: actorUserId,
          metadata: {
            fields: Object.keys(input),
            ...(changedPartner
              ? {
                  customerFrom: before!.customerId,
                  customerTo: input.customerId ?? null,
                }
              : {}),
          },
        },
      });
      return tx.quote.findUniqueOrThrow({
        where: { id },
        select: QUOTE_LIST_SELECT,
      });
    });
  }
}
