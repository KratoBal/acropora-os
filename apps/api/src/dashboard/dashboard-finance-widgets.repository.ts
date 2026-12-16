import { Injectable } from "@nestjs/common";
import { Repository, prisma } from "@acropora/database";
import type {
  DashboardIncomingInvoicesWidgetData,
  DashboardSettlementsWidgetData,
} from "@acropora/types";

import {
  buyerTaxCheckWhere,
  type BuyerTaxCheckRow,
} from "../billing/buyer-tax-check.js";
import { budapestDayKey } from "./budapest-day.js";
import {
  OVERDUE_COUNTED_KIND_CODES,
  type OverdueInvoiceRow,
} from "./overdue-invoices.js";

/**
 * THE FINANCE AND PURCHASING WIDGETS' READS. Counts and narrow selects; the
 * billing and missing-invoice modules are only read here, never changed.
 */
@Injectable()
export class DashboardFinanceWidgetsRepository extends Repository {
  constructor() {
    super(prisma);
  }

  /** The issued invoices of `[from, to)` for the tax-number check (`buyer-tax-check.ts`). */
  issuedForBuyerTaxCheck(from: Date, to: Date): Promise<BuyerTaxCheckRow[]> {
    return this.database.invoice.findMany({
      where: buyerTaxCheckWhere(from, to),
      select: {
        invoiceNumber: true,
        issueDate: true,
        partnerName: true,
        partnerTaxNumber: true,
        buyerSnapshot: true,
        customer: { select: { type: true, partner: { select: { id: true } } } },
      },
    });
  }

  /**
   * The outgoing invoices that MAY be due within the week, narrowed in SQL
   * only by what is certain: not cancelled, a counted kind, a due day not
   * after the window, and not fully paid by recorded payments. Everything
   * else (card / cash at ordering, UNKNOWN, PARTIAL) is decided by
   * `externalPaymentFields` in `summarizeOverdueInvoices`.
   */
  async overdueInvoiceRows(
    now: Date,
    windowDays: number,
  ): Promise<OverdueInvoiceRow[]> {
    const [y, m, d] = budapestDayKey(now).split("-").map(Number) as [
      number,
      number,
      number,
    ];
    const lastDay = new Date(Date.UTC(y, m - 1, d + windowDays));
    const rows = await this.database.externalBillingDocument.findMany({
      where: {
        cancelled: false,
        kindCode: { in: [...OVERDUE_COUNTED_KIND_CODES] },
        dueDate: { not: null, lte: lastDay },
        NOT: {
          paymentsKnown: true,
          paidAmount: {
            gte: this.database.externalBillingDocument.fields.grossAmount,
          },
        },
      },
      select: {
        kindCode: true,
        // a díjbekérő száma: az élő OS-előleggel bíró díjbekérő kimarad (lent)
        documentNumber: true,
        dueDate: true,
        grossAmount: true,
        paidAmount: true,
        lastPaymentDate: true,
        paymentsKnown: true,
        paymentMethod: true,
        paymentMethodUnified: true,
        currency: true,
        cancelled: true,
      },
    });
    /*
      A DÍJBEKÉRŐ ÉS AZ ELŐLEGE NEM KÉTSZER (Balázs, 2026-12-16 16:05 UTC: „csak az ne legyen, hogy kétszer kifizetettnek vesszük”;
      acrobot 75379): a nyitott díjbekérő (D) a #1379 döntése szerint lejárhat, de ha az OS-ben már ÉLŐ előleg áll belőle (kiállítva
      vagy kiállítás alatt, sztornó nélkül, mint az L6-nál), a követelést az előleg viseli, és a díjbekérő kimarad. A kérdés csak a
      jelöltek díjbekérő-számaira megy (barracuda, #3557: nem a valaha előleget kapott összes díjbekérőre, ami évek alatt ezres lista).
    */
    const proformaNumbers = rows.flatMap((row) =>
      row.kindCode === "D" ? [row.documentNumber] : [],
    );
    if (proformaNumbers.length === 0) return rows;
    const settled = new Set(
      (
        await this.database.invoice.findMany({
          where: {
            documentType: "PROFORMA",
            invoiceNumber: { in: proformaNumbers },
            invoicesFromProforma: {
              some: {
                documentType: "ADVANCE_INVOICE",
                status: { in: ["ISSUING", "ISSUED"] },
                correctionInvoices: {
                  none: { documentType: "STORNO", status: "ISSUED" },
                },
              },
            },
          },
          select: { invoiceNumber: true },
        })
      ).flatMap((row) => (row.invoiceNumber ? [row.invoiceNumber] : [])),
    );
    return rows.filter(
      (row) => !(row.kindCode === "D" && settled.has(row.documentNumber)),
    );
  }

  /** Bejövő számlák: the same filters the expected-arrivals list uses. */
  async incomingInvoices(): Promise<DashboardIncomingInvoicesWidgetData> {
    const [navToBook, navErrors, mailboxFailed, lateCorrections] =
      await Promise.all([
        this.database.navIncomingInvoice.count({
          where: {
            status: { in: ["NEW", "DATA_FETCHED"] },
            purchaseInvoiceId: null,
            invoiceOperation: "CREATE",
          },
        }),
        this.database.navIncomingInvoice.count({ where: { status: "ERROR" } }),
        this.database.incomingSupplierDocument.count({
          where: { status: "FAILED" },
        }),
        this.database.incomingSupplierDocument.count({
          where: { status: "LATE_CORRECTION" },
        }),
      ]);
    return { navToBook, navErrors, mailboxFailed, lateCorrections };
  }

  /** Elszámolások: review and error counts, and the last sync run of each source. */
  async settlements(): Promise<DashboardSettlementsWidgetData> {
    const [
      foxpostReview,
      foxpostErrors,
      glsReview,
      simplePayReview,
      foxpostRun,
      glsRun,
      simplePayRun,
    ] = await Promise.all([
      this.database.foxpostSettlement.count({
        where: { status: "NEEDS_REVIEW" },
      }),
      this.database.foxpostSettlement.count({ where: { status: "ERROR" } }),
      this.database.glsCodReport.count({ where: { status: "NEEDS_REVIEW" } }),
      this.database.simplePayReport.count({
        where: { status: "NEEDS_REVIEW" },
      }),
      this.database.foxpostSyncRun.findFirst({
        orderBy: { startedAt: "desc" },
        select: { status: true, startedAt: true },
      }),
      this.database.glsSyncRun.findFirst({
        orderBy: { startedAt: "desc" },
        select: { status: true, startedAt: true },
      }),
      this.database.simplePaySyncRun.findFirst({
        orderBy: { startedAt: "desc" },
        select: { status: true, startedAt: true },
      }),
    ]);
    const run = (row: { status: string; startedAt: Date } | null) =>
      row
        ? { status: row.status, startedAt: row.startedAt.toISOString() }
        : null;
    return {
      sources: [
        {
          source: "FOXPOST",
          needsReview: foxpostReview,
          errors: foxpostErrors,
          lastRun: run(foxpostRun),
        },
        {
          source: "GLS",
          needsReview: glsReview,
          errors: 0,
          lastRun: run(glsRun),
        },
        {
          source: "SIMPLEPAY",
          needsReview: simplePayReview,
          errors: 0,
          lastRun: run(simplePayRun),
        },
      ],
    };
  }
}
