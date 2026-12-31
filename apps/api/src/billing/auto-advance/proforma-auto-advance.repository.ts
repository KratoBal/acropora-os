import { Injectable } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import type { AuthenticatedUser, UserRole } from "@acropora/types";

import { foreignFeedInvoicesOf } from "../../orders/webshop-orders/webshop-foreign-feed-invoices.js";
import {
  AUTO_ADVANCE_ACTOR_ID,
  type AutoAdvanceCandidate,
} from "./proforma-auto-advance.rules.js";

/** A pásztázó ennyi napnál régebben kiállított díjbekérőt nem néz (a fizetés ablakát a szabály méri, ez csak a lekérdezés kerete). */
const PROFORMA_AGE_DAYS = 180;

/**
 * A KIFIZETETT DÍJBEKÉRŐ AUTOMATIKUS ELŐLEGSZÁMLÁJÁNAK ADATAI (kártya ac1ac9b8). A jelöltek: saját, kiállított díjbekérő, vevővel és
 * számmal, NEM webshop rendelésé (annak saját lánca van: átutalás-nyugta, megerősítő ablak), amelynek még nincs előlegszámlája (egy
 * ember által nyitott vázlat sem: azon a kezelő dolgozik) és automatikus próbálkozása sem.
 */
@Injectable()
export class ProformaAutoAdvanceRepository extends Repository {
  constructor() {
    super(prisma);
  }

  async candidates(
    now: Date,
    proformaId?: string,
  ): Promise<AutoAdvanceCandidate[]> {
    const since = new Date(now.getTime() - PROFORMA_AGE_DAYS * 86_400_000);
    const proformas = await this.database.invoice.findMany({
      where: {
        ...(proformaId ? { id: proformaId } : {}),
        direction: "OUTBOUND",
        source: "SZAMLAZZ",
        documentType: "PROFORMA",
        status: "ISSUED",
        customerId: { not: null },
        invoiceNumber: { not: null },
        createdAt: { gte: since },
        OR: [{ sourceType: null }, { sourceType: { not: "WEBSHOP_ORDER" } }],
        autoAdvance: null,
        invoicesFromProforma: { none: { documentType: "ADVANCE_INVOICE" } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        invoiceNumber: true,
        currency: true,
        grossAmount: true,
      },
    });
    const numbers = proformas.map((row) => row.invoiceNumber!);
    const feedRows = numbers.length
      ? await this.database.externalBillingDocument.findMany({
          where: { source: "SZAMLAZZ", documentNumber: { in: numbers } },
          // the latest version of each number first
          orderBy: { feedReceivedAt: "desc" },
          select: {
            documentNumber: true,
            paymentsKnown: true,
            paidAmount: true,
            grossAmount: true,
            currency: true,
            cancelled: true,
            lastPaymentDate: true,
          },
        })
      : [];
    const feedOf = new Map<string, (typeof feedRows)[number]>();
    for (const row of feedRows)
      if (!feedOf.has(row.documentNumber)) feedOf.set(row.documentNumber, row);
    return proformas.map((row) => {
      const feed = feedOf.get(row.invoiceNumber!);
      return {
        proformaId: row.id,
        invoiceNumber: row.invoiceNumber!,
        currency: row.currency,
        grossAmount: (row.grossAmount ?? new Prisma.Decimal(0)).toFixed(2),
        feed: feed
          ? {
              // null: not yet projected with its payments; false: the outgoing projection had no `kifizetesek` element, which
              // the mark store reads as known and unpaid (outgoing-payment-marks, `paymentsKnown !== null`)
              paymentsKnown: feed.paymentsKnown !== null,
              paidAmount: feed.paidAmount.toFixed(2),
              grossAmount: feed.grossAmount.toFixed(2),
              currency: feed.currency,
              cancelled: feed.cancelled,
              lastPaymentDate:
                feed.lastPaymentDate?.toISOString().slice(0, 10) ?? null,
            }
          : null,
      };
    });
  }

  /** Az Autokassza-ellenőrzés: a Számlázz.hu-ban erre a díjbekérőre álló, NEM az OS által kiállított számlák. */
  async foreignInvoices(proformaId: string): Promise<string[]> {
    const proforma = await this.database.invoice.findUnique({
      where: { id: proformaId },
      select: { invoiceNumber: true, reference: true, createdAt: true },
    });
    if (!proforma?.invoiceNumber) return [];
    return foreignFeedInvoicesOf(this.database, null, {
      number: proforma.invoiceNumber,
      reference: proforma.reference,
      issuedOn: proforma.createdAt,
    });
  }

  /** A próbálkozás foglalása a kiállítás ELŐTT: `false`, ha már van sora (egy másik futás vagy egy korábbi próbálkozás). */
  async claim(proformaId: string, paidOn: string): Promise<boolean> {
    try {
      await this.database.proformaAutoAdvance.create({
        data: {
          proformaId,
          state: "CLAIMED",
          paidOn: new Date(`${paidOn}T00:00:00Z`),
        },
      });
      return true;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        return false;
      throw error;
    }
  }

  async finish(
    proformaId: string,
    outcome: {
      state: "ISSUED" | "FAILED";
      advanceId: string | null;
      error: string | null;
    },
  ): Promise<void> {
    await this.database.proformaAutoAdvance.update({
      where: { proformaId },
      data: outcome,
    });
  }

  /** Az előleg vázlatának teljesítése és határideje a fizetés napja (a webshop előlegének szabálya); csak vázlaton. */
  async setDraftDays(advanceId: string, day: string): Promise<void> {
    const date = new Date(`${day}T00:00:00.000Z`);
    await this.database.invoice.updateMany({
      where: { id: advanceId, status: "DRAFT" },
      data: { fulfillmentDate: date, dueDate: date },
    });
  }

  /** Az automatikus számlázás szereplője; `null`, ha a seed sora hiányzik vagy ki van kapcsolva. */
  async actor(): Promise<AuthenticatedUser | null> {
    const user = await this.database.user.findUnique({
      where: { id: AUTO_ADVANCE_ACTOR_ID },
      select: {
        id: true,
        email: true,
        displayName: true,
        role: true,
        isActive: true,
      },
    });
    if (!user?.isActive) return null;
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role as UserRole,
      customerId: null,
      supplierId: null,
    };
  }
}
