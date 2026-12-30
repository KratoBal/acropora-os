import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  Prisma,
  prisma,
  Repository,
  type SyncRunTrigger,
} from "@acropora/database";
import type {
  FoxpostMonthlyReportSummary,
  FoxpostSettlementDetail,
  FoxpostSettlementListResponse,
  FoxpostSettlementSummary,
  FoxpostSyncRunSummary,
  FoxpostSyncSummary,
} from "@acropora/types";

import { listOrderBy } from "../../common/list-sort.js";
import { cancelledOutside } from "../../billing/cancelled-outside.js";
import { invoiceNumberKey } from "../../billing/external-billing-one-row.js";
import { isLiveInvoice, STANDING_STORNO } from "../../billing/live-invoice.js";
import type { FoxpostSettlementListQueryDto } from "./dto/foxpost-settlement-list-query.dto.js";
import { SETTLEMENT_SORT } from "./foxpost-settlement-sort.js";
import type { BuiltFoxpostMonthlyReport } from "./foxpost-monthly-report.xlsx.js";
import type {
  ParsedFoxpostInvoicePdf,
  ParsedFoxpostSettlementXlsx,
} from "./foxpost-settlement.parser.js";

const ACTIVE_SYNC_KEY = "FOXPOST_GMAIL_SETTLEMENTS";
const STALE_RUN_AFTER_MS = 20 * 60_000;

/**
 * AMI EGY ELSZAMOLAS OSSZEFOGLALOJAHOZ KELL, ES AMI NEM.
 *
 * AZ `xlsxContent` ES A `pdfContent` SZANDEKOSAN HIANYZIK, es ezert kell
 * nevesitett lista `include` helyett: az `include` MINDEN skalar mezot
 * visszaad, tehat a forrasfajlok bajtjait is. A lista alapertelmezett
 * lapmerete 25 (`foxpost-settlement-list-query.dto.ts`), vagyis egy lapozas
 * OTVEN bajt-tombot olvasott be az adatbazisbol, amibol az osszefoglalo
 * egyet sem hasznal.
 *
 * A KET LETOLTESI UT ERINTETLEN: a `storedSource` es a `downloadReport`
 * kifejezett `select`-tel keri a bajtokat, mert OTT kellenek. A hiba csak
 * ott volt, ahol nem.
 *
 * A TELJESSEGET A FORDITO ORZI, nem egy kulon teszt: a sor tipusa ebbol a
 * listabol szarmazik (`GetPayload`), tehat egy kimaradt mezo nem futasidoben
 * derul ki, hanem a `toSummary` nem fordul le.
 */
const settlementSummarySelect = {
  id: true,
  settlementCode: true,
  partnerCode: true,
  status: true,
  errorCode: true,
  invoiceNumber: true,
  invoiceIssueDate: true,
  periodStart: true,
  periodEnd: true,
  currency: true,
  collectedAmount: true,
  invoiceGrossAmount: true,
  transferredAmount: true,
  gmailSubject: true,
  gmailInternalDate: true,
  processedAt: true,
  createdAt: true,
  lines: { select: { status: true } },
} as const;

/**
 * Az adatlap ugyanezt kivanja, plusz a forras AZONOSITOIT es a FAJLNEVEKET
 * (nem a tartalmat), es a sorokat teljes alakban.
 */
const settlementDetailSelect = {
  ...settlementSummarySelect,
  gmailMessageId: true,
  gmailFrom: true,
  xlsxFileName: true,
  pdfFileName: true,
  lines: {
    orderBy: { sourceRowNumber: "asc" },
    include: {
      manualApprovedBy: { select: { id: true, displayName: true } },
    },
  },
} as const;

type SettlementSummaryRow = Prisma.FoxpostSettlementGetPayload<{
  select: typeof settlementSummarySelect;
}>;
type SettlementDetailRow = Prisma.FoxpostSettlementGetPayload<{
  select: typeof settlementDetailSelect;
}>;

function toSummary(row: SettlementSummaryRow): FoxpostSettlementSummary {
  const matchedLineCount = row.lines.filter(
    (line) => line.status === "MATCHED",
  ).length;
  return {
    id: row.id,
    gmailInternalDate: row.gmailInternalDate?.toISOString(),
    gmailSubject: row.gmailSubject ?? undefined,
    partnerCode: row.partnerCode ?? undefined,
    settlementCode: row.settlementCode ?? undefined,
    periodStart: row.periodStart?.toISOString(),
    periodEnd: row.periodEnd?.toISOString(),
    invoiceNumber: row.invoiceNumber ?? undefined,
    invoiceIssueDate: row.invoiceIssueDate?.toISOString(),
    currency: row.currency,
    collectedAmount: row.collectedAmount?.toString(),
    invoiceGrossAmount: row.invoiceGrossAmount?.toString(),
    transferredAmount: row.transferredAmount?.toString(),
    status: row.status,
    matchedLineCount,
    unresolvedLineCount: row.lines.length - matchedLineCount,
    errorCode: row.errorCode ?? undefined,
    processedAt: row.processedAt?.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

function toDetail(row: SettlementDetailRow): FoxpostSettlementDetail {
  const matchedLineCount = row.lines.filter(
    (line) => line.status === "MATCHED",
  ).length;
  return {
    id: row.id,
    gmailMessageId: row.gmailMessageId,
    gmailInternalDate: row.gmailInternalDate?.toISOString(),
    gmailSubject: row.gmailSubject ?? undefined,
    gmailFrom: row.gmailFrom ?? undefined,
    partnerCode: row.partnerCode ?? undefined,
    settlementCode: row.settlementCode ?? undefined,
    periodStart: row.periodStart?.toISOString(),
    periodEnd: row.periodEnd?.toISOString(),
    invoiceNumber: row.invoiceNumber ?? undefined,
    invoiceIssueDate: row.invoiceIssueDate?.toISOString(),
    currency: row.currency,
    collectedAmount: row.collectedAmount?.toString(),
    invoiceGrossAmount: row.invoiceGrossAmount?.toString(),
    transferredAmount: row.transferredAmount?.toString(),
    status: row.status,
    matchedLineCount,
    unresolvedLineCount: row.lines.length - matchedLineCount,
    errorCode: row.errorCode ?? undefined,
    processedAt: row.processedAt?.toISOString(),
    createdAt: row.createdAt.toISOString(),
    xlsxFileName: row.xlsxFileName,
    pdfFileName: row.pdfFileName,
    lines: row.lines.map((line) => ({
      id: line.id,
      sourceRowNumber: line.sourceRowNumber,
      referenceCode: line.referenceCode,
      transactionDate: line.transactionDate.toISOString(),
      recipientName: line.recipientName ?? undefined,
      parcelBarcode: line.parcelBarcode ?? undefined,
      collectedAmount: line.collectedAmount.toString(),
      salesOrderId: line.salesOrderId ?? undefined,
      webshopOrderId: line.webshopOrderId ?? undefined,
      invoiceId: line.invoiceId ?? undefined,
      invoiceNumber: line.invoiceNumber ?? undefined,
      resolutionSource: line.resolutionSource ?? undefined,
      status: line.status,
      errorCode: line.errorCode ?? undefined,
      manualApprovedAt: line.manualApprovedAt?.toISOString(),
      manualApprovedByUserId: line.manualApprovedByUserId ?? undefined,
      manualApprovedByDisplayName:
        line.manualApprovedBy?.displayName ?? undefined,
      updatedAt: line.updatedAt.toISOString(),
    })),
  };
}

export interface FoxpostPendingMessageInput {
  gmailMessageId: string;
  gmailThreadId: string | null;
  gmailInternalDate: Date | null;
  gmailSubject: string | null;
  gmailFrom: string | null;
  xlsxAttachmentId: string;
  xlsxFileName: string;
  xlsxContent: Buffer;
  xlsxSha256: string;
  pdfAttachmentId: string;
  pdfFileName: string;
  pdfContent: Buffer;
  pdfSha256: string;
}

export interface FoxpostResolvedLineInput {
  sourceRowNumber: number;
  referenceCode: string;
  transactionDate: Date;
  recipientName: string | null;
  parcelBarcode: string | null;
  collectedAmount: number;
  salesOrderId: string | null;
  webshopOrderId?: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  resolutionSource: "LOCAL" | "UNAS" | "MANUAL" | "WEBSHOP" | null;
  status: "MATCHED" | "ORDER_NOT_FOUND" | "INVOICE_NOT_FOUND";
  errorCode: string | null;
  manualApprovedByUserId?: string | null;
  manualApprovedAt?: Date | null;
}

export interface FoxpostManualLineResolution {
  sourceRowNumber: number;
  referenceCode: string;
  invoiceNumber: string;
  manualApprovedByUserId: string | null;
  manualApprovedAt: Date;
}

/**
 * What a reference that is a webshop order number points to. `webshopOrderIds`
 * has every distinct order the Foxpost parcels with that reference belong to
 * (one in practice: the reference is the order's display id); `invoices` are
 * the LIVE outgoing invoices of those orders.
 */
export interface WebshopOrderResolution {
  referenceCode: string;
  webshopOrderIds: string[];
  invoices: Array<{ id: string; invoiceNumber: string }>;
  /** The order had an invoice that was left out because it cannot be marked as paid. */
  unpayable?: boolean;
}

export interface LocalOrderResolution {
  referenceCode: string;
  salesOrderId: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  /** The order has an invoice, but none that can be marked as paid. */
  unpayable?: boolean;
}

@Injectable()
export class FoxpostSettlementRepository extends Repository {
  constructor() {
    super(prisma);
  }

  async createRun(trigger: SyncRunTrigger): Promise<string> {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.foxpostSyncRun.updateMany({
          where: {
            activeKey: ACTIVE_SYNC_KEY,
            status: "RUNNING",
            updatedAt: { lt: new Date(Date.now() - STALE_RUN_AFTER_MS) },
          },
          data: {
            activeKey: null,
            status: "FAILED",
            completedAt: new Date(),
            errorCode: "FOXPOST_GMAIL_SYNC_STALE",
          },
        });
        const run = await tx.foxpostSyncRun.create({
          data: { activeKey: ACTIVE_SYNC_KEY, status: "RUNNING", trigger },
        });
        return run.id;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException("FOXPOST_GMAIL_SYNC_ALREADY_RUNNING");
      throw error;
    }
  }

  async completeRun(
    runId: string,
    counts: Omit<FoxpostSyncSummary, "runId" | "status">,
  ): Promise<FoxpostSyncSummary> {
    await prisma.foxpostSyncRun.update({
      where: { id: runId },
      data: {
        activeKey: null,
        status: "APPLIED",
        completedAt: new Date(),
        ...counts,
      },
    });
    return { runId, status: "APPLIED", ...counts };
  }

  async failRun(runId: string, errorCode: string): Promise<void> {
    await prisma.foxpostSyncRun.updateMany({
      where: { id: runId, status: "RUNNING" },
      data: {
        activeKey: null,
        status: "FAILED",
        completedAt: new Date(),
        errorCode: errorCode.slice(0, 200),
      },
    });
  }

  /** The newest run, or the newest the given trigger started. */
  async lastRun(
    trigger?: SyncRunTrigger,
  ): Promise<FoxpostSyncRunSummary | undefined> {
    const run = await prisma.foxpostSyncRun.findFirst({
      where: trigger ? { trigger } : undefined,
      orderBy: { startedAt: "desc" },
    });
    if (!run) return undefined;
    return {
      status: run.status,
      trigger: run.trigger ?? undefined,
      startedAt: run.startedAt.toISOString(),
      completedAt: run.completedAt?.toISOString(),
      messagesSeen: run.messagesSeen,
      createdCount: run.createdCount,
      skippedCount: run.skippedCount,
      needsReviewCount: run.needsReviewCount,
      failedCount: run.failedCount,
      errorCode: run.errorCode ?? undefined,
    };
  }

  async hasMessage(gmailMessageId: string): Promise<boolean> {
    return Boolean(
      await prisma.foxpostSettlement.findUnique({
        where: { gmailMessageId },
        select: { id: true },
      }),
    );
  }

  async createPending(
    input: FoxpostPendingMessageInput,
  ): Promise<string | null> {
    try {
      const row = await prisma.foxpostSettlement.create({
        data: {
          ...input,
          xlsxContent: new Uint8Array(input.xlsxContent),
          pdfContent: new Uint8Array(input.pdfContent),
          status: "PROCESSING",
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        return null;
      throw error;
    }
  }

  async storedSource(id: string): Promise<{
    xlsx: Buffer;
    pdf: Buffer;
  }> {
    const row = await prisma.foxpostSettlement.findUnique({
      where: { id },
      select: { xlsxContent: true, pdfContent: true },
    });
    if (!row) throw new NotFoundException("FOXPOST_SETTLEMENT_NOT_FOUND");
    return {
      xlsx: Buffer.from(row.xlsxContent),
      pdf: Buffer.from(row.pdfContent),
    };
  }

  async manualLineResolutions(
    settlementId: string,
  ): Promise<FoxpostManualLineResolution[]> {
    const rows = await prisma.foxpostSettlementLine.findMany({
      where: {
        settlementId,
        resolutionSource: "MANUAL",
        invoiceNumber: { not: null },
        manualApprovedAt: { not: null },
      },
      select: {
        sourceRowNumber: true,
        referenceCode: true,
        invoiceNumber: true,
        manualApprovedByUserId: true,
        manualApprovedAt: true,
      },
    });
    return rows.flatMap((row) =>
      row.invoiceNumber && row.manualApprovedAt
        ? [
            {
              sourceRowNumber: row.sourceRowNumber,
              referenceCode: row.referenceCode,
              invoiceNumber: row.invoiceNumber,
              manualApprovedByUserId: row.manualApprovedByUserId,
              manualApprovedAt: row.manualApprovedAt,
            },
          ]
        : [],
    );
  }

  async saveProcessingResult(
    id: string,
    xlsx: ParsedFoxpostSettlementXlsx,
    pdf: ParsedFoxpostInvoicePdf,
    lines: readonly FoxpostResolvedLineInput[],
  ): Promise<void> {
    const completed = lines.every((line) => line.status === "MATCHED");
    await prisma.$transaction(async (tx) => {
      await tx.foxpostSettlementLine.deleteMany({
        where: { settlementId: id },
      });
      await tx.foxpostSettlement.update({
        where: { id },
        data: {
          partnerCode: xlsx.partnerCode,
          settlementCode: xlsx.settlementCode,
          periodStart: xlsx.periodStart,
          periodEnd: xlsx.periodEnd,
          invoiceNumber: pdf.invoiceNumber,
          invoiceIssueDate: pdf.invoiceIssueDate,
          currency: pdf.currency,
          collectedAmount: new Prisma.Decimal(xlsx.collectedAmount),
          invoiceGrossAmount: new Prisma.Decimal(pdf.invoiceGrossAmount),
          transferredAmount: new Prisma.Decimal(xlsx.transferredAmount),
          status: completed ? "COMPLETED" : "NEEDS_REVIEW",
          errorCode: completed ? null : "FOXPOST_ORDER_INVOICE_REVIEW_REQUIRED",
          processedAt: new Date(),
          lines: {
            create: lines.map((line) => ({
              ...line,
              collectedAmount: new Prisma.Decimal(line.collectedAmount),
            })),
          },
        },
      });
    });
  }

  async markError(id: string, errorCode: string): Promise<void> {
    await prisma.foxpostSettlement.updateMany({
      where: { id },
      data: {
        status: "ERROR",
        errorCode: errorCode.slice(0, 200),
        processedAt: new Date(),
      },
    });
  }

  /**
   * Outgoing invoices by their number, from the local mirror. A Foxpost
   * reference is sometimes the invoice number itself (measured on production
   * 2026-09-29: 2 of the 4 unresolved lines). One that cannot be marked as paid is not found here (b1f3377f, 24163916).
   */
  async outboundInvoicesByNumber(
    numbers: readonly string[],
  ): Promise<
    Array<{ id: string; invoiceNumber: string; salesOrderId: string | null }>
  > {
    if (!numbers.length) return [];
    const invoices = await prisma.invoice.findMany({
      where: {
        direction: "OUTBOUND",
        invoiceNumber: { in: [...new Set(numbers)] },
      },
      select: { id: true, invoiceNumber: true, salesOrderId: true },
    });
    const unpayable = await this.unpayableInvoiceNumbers(
      invoices.map((invoice) => invoice.invoiceNumber!),
    );
    return invoices
      .filter((invoice) => !unpayable.has(invoice.invoiceNumber!))
      .map((invoice) => ({
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber!,
        salesOrderId: invoice.salesOrderId,
      }));
  }

  /** The numbers among these that Számlázz.hu has as cancelled: UNAS itself keeps giving them as billed. */
  cancelledInvoiceNumbers(numbers: readonly string[]): Promise<Set<string>> {
    return cancelledOutside(numbers);
  }

  /**
   * The numbers among these that the OS knows as an outgoing document which cannot be marked as paid (`live-invoice.ts`: stornoed
   * by us, a storno or proforma, not issued). A number the OS does not know at all is not in the answer: it may be typed by hand.
   */
  async deadOutboundInvoiceNumbers(
    numbers: readonly string[],
  ): Promise<Set<string>> {
    if (!numbers.length) return new Set();
    const rows = await prisma.invoice.findMany({
      where: {
        direction: "OUTBOUND",
        // however it was typed: a lower-case or spaced number is still that invoice
        invoiceNumber: {
          in: [...new Set(numbers.flatMap((n) => [n, invoiceNumberKey(n)]))],
          mode: "insensitive",
        },
      },
      select: {
        invoiceNumber: true,
        documentType: true,
        status: true,
        correctionInvoices: {
          where: STANDING_STORNO,
          select: { id: true },
          take: 1,
        },
      },
    });
    const dead = new Set(
      rows
        .filter((row) => !isLiveInvoice(row))
        .map((row) => invoiceNumberKey(row.invoiceNumber!)),
    );
    return new Set(numbers.filter((n) => dead.has(invoiceNumberKey(n))));
  }

  /** The numbers that may not settle a line by any automatic way: cancelled at Számlázz.hu, or dead by the OS's own rows. */
  async unpayableInvoiceNumbers(
    numbers: readonly string[],
  ): Promise<Set<string>> {
    const [cancelled, dead] = await Promise.all([
      cancelledOutside(numbers),
      this.deadOutboundInvoiceNumbers(numbers),
    ]);
    return new Set([...cancelled, ...dead]);
  }

  /** The order's latest invoice that can be marked as paid (b1f3377f, 24163916); an order without one has nulls. */
  async resolveLocal(
    referenceCodes: readonly string[],
  ): Promise<LocalOrderResolution[]> {
    if (!referenceCodes.length) return [];
    const references = await prisma.externalReference.findMany({
      where: {
        system: "UNAS",
        entityType: "SalesOrder",
        externalKey: { in: [...new Set(referenceCodes)] },
      },
      select: { entityId: true, externalKey: true },
    });
    const orders = await prisma.salesOrder.findMany({
      where: { id: { in: references.map((reference) => reference.entityId) } },
      select: {
        id: true,
        invoices: {
          where: { source: "UNAS" },
          select: { id: true, invoiceNumber: true },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    const unpayable = await this.unpayableInvoiceNumbers(
      orders.flatMap((order) =>
        order.invoices.flatMap((invoice) => invoice.invoiceNumber ?? []),
      ),
    );
    const orderById = new Map(orders.map((order) => [order.id, order]));
    return references.flatMap((reference) => {
      if (!reference.externalKey) return [];
      const order = orderById.get(reference.entityId);
      if (!order) return [];
      const live = order.invoices.find(
        (invoice) => !unpayable.has(invoice.invoiceNumber ?? ""),
      );
      const refused =
        !live?.invoiceNumber &&
        order.invoices.some((invoice) =>
          unpayable.has(invoice.invoiceNumber ?? ""),
        );
      return [
        {
          referenceCode: reference.externalKey,
          salesOrderId: order.id,
          invoiceId: live?.id ?? null,
          invoiceNumber: live?.invoiceNumber ?? null,
          ...(refused ? { unpayable: true } : {}),
        },
      ];
    });
  }

  /**
   * A Foxpost reference that is a webshop order number. The parcel we create
   * for a webshop order carries the order's display id as its reference
   * (`shipmentReference`), so the settlement row finds the order through
   * `WebshopParcel` (any status: a cancelled and re-created parcel keeps the
   * reference), and the order's invoice through the billing source link.
   *
   * LIVE invoice: an issued, outgoing `INVOICE` of the order that can be marked
   * as paid (no issued or in-flight storno of ours, not cancelled at
   * Számlázz.hu). More than one is returned as is, never picked from here.
   */
  async resolveWebshop(
    referenceCodes: readonly string[],
  ): Promise<WebshopOrderResolution[]> {
    if (!referenceCodes.length) return [];
    const parcels = await prisma.webshopParcel.findMany({
      where: {
        carrier: "foxpost",
        reference: { in: [...new Set(referenceCodes)] },
      },
      select: { reference: true, commerceOrderId: true },
    });
    if (!parcels.length) return [];
    const orderIds = [...new Set(parcels.map((p) => p.commerceOrderId))];
    const invoices = await prisma.invoice.findMany({
      where: {
        sourceType: "WEBSHOP_ORDER",
        sourceId: { in: orderIds },
        direction: "OUTBOUND",
        documentType: "INVOICE",
        status: "ISSUED",
        invoiceNumber: { not: null },
      },
      select: { id: true, sourceId: true, invoiceNumber: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    // a storno that is issued, or still being issued (outcome unknown), takes the
    // invoice out: the line goes to the manual approval with the reason, not to a guess
    const unpayable = await this.unpayableInvoiceNumbers(
      invoices.map((invoice) => invoice.invoiceNumber!),
    );
    const ordersByReference = new Map<string, Set<string>>();
    for (const parcel of parcels) {
      const orders = ordersByReference.get(parcel.reference) ?? new Set();
      orders.add(parcel.commerceOrderId);
      ordersByReference.set(parcel.reference, orders);
    }
    return [...ordersByReference].map(([referenceCode, orders]) => ({
      referenceCode,
      webshopOrderIds: [...orders],
      invoices: invoices.flatMap((invoice) =>
        invoice.sourceId &&
        orders.has(invoice.sourceId) &&
        !unpayable.has(invoice.invoiceNumber!)
          ? [{ id: invoice.id, invoiceNumber: invoice.invoiceNumber! }]
          : [],
      ),
      ...(invoices.some(
        (invoice) =>
          invoice.sourceId &&
          orders.has(invoice.sourceId) &&
          unpayable.has(invoice.invoiceNumber!),
      )
        ? { unpayable: true }
        : {}),
    }));
  }

  async list(
    query: FoxpostSettlementListQueryDto,
  ): Promise<FoxpostSettlementListResponse> {
    const where: Prisma.FoxpostSettlementWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.year && query.month
        ? {
            invoiceIssueDate: {
              gte: new Date(Date.UTC(query.year, query.month - 1, 1)),
              lt: new Date(Date.UTC(query.year, query.month, 1)),
            },
          }
        : {}),
    };
    const [rows, totalItems] = await Promise.all([
      prisma.foxpostSettlement.findMany({
        where,
        select: settlementSummarySelect,
        orderBy: listOrderBy(SETTLEMENT_SORT, query.sort, query.direction),
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      prisma.foxpostSettlement.count({ where }),
    ]);
    return {
      items: rows.map(toSummary),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  async detail(id: string): Promise<FoxpostSettlementDetail> {
    const row = await prisma.foxpostSettlement.findUnique({
      where: { id },
      select: settlementDetailSelect,
    });
    if (!row) throw new NotFoundException("FOXPOST_SETTLEMENT_NOT_FOUND");
    return toDetail(row);
  }

  async approveLine(input: {
    settlementId: string;
    lineId: string;
    invoiceNumber: string;
    expectedUpdatedAt: Date;
    actorUserId: string;
  }): Promise<{ year: number; month: number }> {
    return prisma.$transaction(async (tx) => {
      const line = await tx.foxpostSettlementLine.findFirst({
        where: { id: input.lineId, settlementId: input.settlementId },
        select: {
          id: true,
          sourceRowNumber: true,
          referenceCode: true,
          invoiceNumber: true,
          status: true,
          updatedAt: true,
          settlement: {
            select: {
              gmailMessageId: true,
              invoiceIssueDate: true,
            },
          },
        },
      });
      if (!line)
        throw new NotFoundException("FOXPOST_SETTLEMENT_LINE_NOT_FOUND");
      if (line.updatedAt.getTime() !== input.expectedUpdatedAt.getTime())
        throw new ConflictException("FOXPOST_SETTLEMENT_LINE_CHANGED");
      if (!line.settlement.invoiceIssueDate)
        throw new ConflictException("FOXPOST_SETTLEMENT_NOT_PROCESSED");

      const updated = await tx.foxpostSettlementLine.updateMany({
        where: {
          id: input.lineId,
          settlementId: input.settlementId,
          updatedAt: input.expectedUpdatedAt,
        },
        data: {
          salesOrderId: null,
          webshopOrderId: null,
          invoiceId: null,
          invoiceNumber: input.invoiceNumber,
          resolutionSource: "MANUAL",
          status: "MATCHED",
          errorCode: null,
          manualApprovedByUserId: input.actorUserId,
          manualApprovedAt: new Date(),
        },
      });
      if (updated.count !== 1)
        throw new ConflictException("FOXPOST_SETTLEMENT_LINE_CHANGED");

      const unresolvedLineCount = await tx.foxpostSettlementLine.count({
        where: {
          settlementId: input.settlementId,
          status: { not: "MATCHED" },
        },
      });
      await tx.foxpostSettlement.update({
        where: { id: input.settlementId },
        data: {
          status: unresolvedLineCount ? "NEEDS_REVIEW" : "COMPLETED",
          errorCode: unresolvedLineCount
            ? "FOXPOST_ORDER_INVOICE_REVIEW_REQUIRED"
            : null,
          processedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: input.actorUserId,
          action: "FOXPOST_SETTLEMENT_LINE_MANUALLY_APPROVED",
          entityType: "FoxpostSettlement",
          entityId: input.settlementId,
          metadata: {
            settlementId: input.settlementId,
            settlementLineId: input.lineId,
            gmailMessageId: line.settlement.gmailMessageId,
            sourceRowNumber: line.sourceRowNumber,
            referenceCode: line.referenceCode,
            previousInvoiceNumber: line.invoiceNumber,
            previousStatus: line.status,
            approvedInvoiceNumber: input.invoiceNumber,
          },
        },
      });
      return {
        year: line.settlement.invoiceIssueDate.getUTCFullYear(),
        month: line.settlement.invoiceIssueDate.getUTCMonth() + 1,
      };
    });
  }

  async reportSource(year: number, month: number) {
    const rows = await prisma.foxpostSettlement.findMany({
      where: {
        status: { in: ["COMPLETED", "NEEDS_REVIEW"] },
        invoiceIssueDate: {
          gte: new Date(Date.UTC(year, month - 1, 1)),
          lt: new Date(Date.UTC(year, month, 1)),
        },
      },
      select: {
        invoiceIssueDate: true,
        settlementCode: true,
        invoiceNumber: true,
        collectedAmount: true,
        invoiceGrossAmount: true,
        transferredAmount: true,
        gmailMessageId: true,
        gmailSubject: true,
        lines: {
          select: {
            sourceRowNumber: true,
            referenceCode: true,
            transactionDate: true,
            recipientName: true,
            parcelBarcode: true,
            collectedAmount: true,
            invoiceNumber: true,
            status: true,
            errorCode: true,
          },
          orderBy: { sourceRowNumber: "asc" },
        },
      },
      orderBy: [{ invoiceIssueDate: "asc" }, { settlementCode: "asc" }],
    });
    return rows.map((row) => ({
      invoiceIssueDate: row.invoiceIssueDate!,
      settlementCode: row.settlementCode!,
      foxpostInvoiceNumber: row.invoiceNumber!,
      collectedAmount: row.collectedAmount!.toNumber(),
      invoiceGrossAmount: row.invoiceGrossAmount!.toNumber(),
      transferredAmount: row.transferredAmount!.toNumber(),
      invoiceNumbers: row.lines.flatMap((line) =>
        line.status === "MATCHED" && line.invoiceNumber
          ? [line.invoiceNumber]
          : [],
      ),
      unresolvedLines: row.lines.flatMap((line) =>
        line.status !== "MATCHED"
          ? [
              {
                gmailMessageId: row.gmailMessageId,
                gmailSubject: row.gmailSubject,
                sourceRowNumber: line.sourceRowNumber,
                referenceCode: line.referenceCode,
                transactionDate: line.transactionDate,
                recipientName: line.recipientName,
                parcelBarcode: line.parcelBarcode,
                collectedAmount: line.collectedAmount.toNumber(),
                status: line.status,
                errorCode: line.errorCode,
              },
            ]
          : [],
      ),
    }));
  }

  async saveReport(
    year: number,
    month: number,
    report: BuiltFoxpostMonthlyReport,
  ): Promise<void> {
    const data = {
      filename: report.filename,
      content: new Uint8Array(report.buffer),
      settlementCount: report.settlementCount,
      invoiceCount: report.invoiceCount,
      collectedAmount: new Prisma.Decimal(report.collectedAmount),
      invoiceGrossAmount: new Prisma.Decimal(report.invoiceGrossAmount),
      transferredAmount: new Prisma.Decimal(report.transferredAmount),
      generatedAt: new Date(),
    };
    await prisma.foxpostMonthlyReport.upsert({
      where: { year_month: { year, month } },
      create: { year, month, ...data },
      update: data,
    });
  }

  async listReports(): Promise<FoxpostMonthlyReportSummary[]> {
    /**
     * A `content` SZANDEKOSAN HIANYZIK: az osszefoglalo nem hasznalja, a tabla
     * viszont HAVONTA no, tehat a lista terhelese magatol nagyobb lenne minden
     * honappal. A letoltes (`downloadReport`) kifejezetten keri a bajtokat.
     */
    const reports = await prisma.foxpostMonthlyReport.findMany({
      select: {
        id: true,
        year: true,
        month: true,
        filename: true,
        settlementCount: true,
        invoiceCount: true,
        collectedAmount: true,
        invoiceGrossAmount: true,
        transferredAmount: true,
        generatedAt: true,
      },
      orderBy: [{ year: "desc" }, { month: "desc" }],
    });
    return Promise.all(
      reports.map(async (report) => ({
        id: report.id,
        year: report.year,
        month: report.month,
        filename: report.filename,
        settlementCount: report.settlementCount,
        invoiceCount: report.invoiceCount,
        collectedAmount: report.collectedAmount.toString(),
        invoiceGrossAmount: report.invoiceGrossAmount.toString(),
        transferredAmount: report.transferredAmount.toString(),
        generatedAt: report.generatedAt.toISOString(),
        blockedByUnresolvedSettlements: await this.unresolvedForMonth(
          report.year,
          report.month,
        ),
        unresolvedLineCount: await this.unresolvedLinesForMonth(
          report.year,
          report.month,
        ),
      })),
    );
  }

  async downloadReport(
    year: number,
    month: number,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const report = await prisma.foxpostMonthlyReport.findUnique({
      where: { year_month: { year, month } },
      select: { filename: true, content: true },
    });
    if (!report)
      throw new NotFoundException("FOXPOST_MONTHLY_REPORT_NOT_FOUND");
    return { filename: report.filename, buffer: Buffer.from(report.content) };
  }

  private unresolvedForMonth(year: number, month: number): Promise<number> {
    return prisma.foxpostSettlement.count({
      where: {
        status: { in: ["PROCESSING", "NEEDS_REVIEW", "ERROR"] },
        invoiceIssueDate: {
          gte: new Date(Date.UTC(year, month - 1, 1)),
          lt: new Date(Date.UTC(year, month, 1)),
        },
      },
    });
  }

  private unresolvedLinesForMonth(
    year: number,
    month: number,
  ): Promise<number> {
    return prisma.foxpostSettlementLine.count({
      where: {
        status: { not: "MATCHED" },
        settlement: {
          invoiceIssueDate: {
            gte: new Date(Date.UTC(year, month - 1, 1)),
            lt: new Date(Date.UTC(year, month, 1)),
          },
        },
      },
    });
  }
}
