import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";

import type {
  BuyerSnapshot,
  SentLineAmounts,
} from "./billing-document-issue.js";
import { OWN_ROWS } from "./billing-own-rows.js";

/**
 * A KIÁLLÍTÁS ÁLLAPOTÁTMENETEI (#1267 állapotgépe), a karbantartási számla
 * mintájára (maintenance-invoice.repository.ts):
 *
 *   DRAFT -> ISSUING           feltételes: két kattintásból egy hívás lesz
 *   ISSUING -> ISSUED          szám, dátum, vevő-snapshot, a KIKÜLDÖTT összegek
 *   ISSUING -> ISSUE_FAILED    a Számlázz.hu hibakóddal elutasította
 *   ISSUING marad              ismeretlen kimenet: kézi ellenőrzés, nincs újrapróbálás
 */
@Injectable()
export class BillingDocumentIssueRepository {
  private readonly database = prisma;

  /**
   * Csak a legutóbb betöltött vázlatot foglalja: ha azóta mentették, nem (`"stale"`).
   *
   * AZ AJÁNLATHOZ KÖTÖTT SZÁMLA ÉS AZ AJÁNLAT MÓDOSÍTÁSA (barracuda, #3511; 2026-12-15): egy ajánlat a számla kiállításáig módosítható, és a
   * módosítás publikálása az ajánlat sorát zárja. A díjbekérő-láncán álló számla (a díjbekérőből készült INVOICE, vagy egy előlegéből
   * készült FINAL_INVOICE) foglalása UGYANAZT a sort zárja, és csak utána ír: a kettő közül mindig az egyik látja a másikat. Ha a módosítás
   * jutott előbb, és a végszámla tételei egy régebbi verzióból valók (`linesFromQuoteVersionId`), a foglalás nem indul (`quoteAmended`).
   * A foglalás továbbra is önálló, azonnal lezárt írás (a végszámla és az előleg-sztornó őre, #1674, erre épít).
   */
  async claim(input: {
    id: string;
    expectedUpdatedAt: Date;
    actorUserId: string;
  }): Promise<
    | "ok"
    | "stale"
    | { quoteAmended: { quoteNumber: string; versionNumber: number } }
  > {
    return this.database.$transaction(async (tx) => {
      const quoteId = await quoteOfInvoice(tx, input.id);
      if (quoteId) {
        await tx.$queryRaw(
          Prisma.sql`SELECT 1 FROM "Quote" WHERE "id" = ${quoteId} FOR UPDATE`,
        );
        const [invoice, quote] = await Promise.all([
          tx.invoice.findUnique({
            where: { id: input.id },
            select: {
              documentType: true,
              linesFromQuoteVersionId: true,
              createdAt: true,
            },
          }),
          tx.quote.findUnique({
            where: { id: quoteId },
            select: {
              quoteNumber: true,
              acceptedVersionId: true,
              acceptedVersion: { select: { versionNumber: true } },
            },
          }),
        ]);
        // a draft from before the version column: stale when the quote was amended after it was made (barracuda, #3514)
        const amendedSince =
          invoice?.documentType === "FINAL_INVOICE" &&
          !invoice.linesFromQuoteVersionId &&
          (await tx.quoteAcceptance.count({
            where: {
              quoteId,
              source: "AMENDMENT",
              createdAt: { gt: invoice.createdAt },
            },
          })) > 0;
        if (
          amendedSince ||
          (invoice?.documentType === "FINAL_INVOICE" &&
            invoice.linesFromQuoteVersionId &&
            quote?.acceptedVersionId &&
            quote.acceptedVersionId !== invoice.linesFromQuoteVersionId)
        )
          return {
            quoteAmended: {
              quoteNumber: quote?.quoteNumber ?? "",
              versionNumber: quote?.acceptedVersion?.versionNumber ?? 0,
            },
          };
      }
      const claimed = await tx.invoice.updateMany({
        where: {
          id: input.id,
          ...OWN_ROWS,
          status: "DRAFT",
          updatedAt: input.expectedUpdatedAt,
        },
        data: {
          status: "ISSUING",
          issueAttemptCount: { increment: 1 },
          issuedByUserId: input.actorUserId,
          syncStatus: "PENDING",
          syncError: null,
        },
      });
      return claimed.count === 1 ? "ok" : "stale";
    });
  }

  /**
   * A kiállított bizonylat: a szám, a vevő-snapshot, és a sorokon PONTOSAN azok
   * az összegek, amik a Számlázz.hu-ra mentek (a vázlat 4 tizedese helyett).
   * Egy tranzakcióban, hogy a fejléc és a sorok ne válhassanak el.
   */
  async markIssued(input: {
    id: string;
    invoiceNumber: string;
    issueDate: Date;
    /** The confirmed dates (card 7ba97e0d): absent when nothing was confirmed, and the draft's stay. */
    fulfillmentDate?: Date;
    dueDate?: Date | null;
    buyer: BuyerSnapshot;
    lines: readonly SentLineAmounts[];
    totals: { netAmount: string; vatAmount: string; grossAmount: string };
    emailStatus: "PENDING" | "NOT_REQUIRED";
    /** A Számlázz.hu `vevoifiokurl`-je: a bizonylat online, a vevő fiókjában. */
    externalUrl: string | null;
  }): Promise<void> {
    await this.database.$transaction(async (transaction) => {
      await transaction.invoice.update({
        where: { id: input.id },
        data: {
          status: "ISSUED",
          invoiceNumber: input.invoiceNumber,
          issueDate: input.issueDate,
          ...(input.fulfillmentDate === undefined
            ? {}
            : { fulfillmentDate: input.fulfillmentDate }),
          ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
          partnerName: input.buyer.name,
          partnerTaxNumber: input.buyer.taxNumber,
          buyerSnapshot: input.buyer as unknown as Prisma.InputJsonValue,
          netAmount: input.totals.netAmount,
          vatAmount: input.totals.vatAmount,
          grossAmount: input.totals.grossAmount,
          emailStatus: input.emailStatus,
          externalUrl: input.externalUrl,
          syncStatus: "RECEIVED",
          syncError: null,
        },
      });
      for (const line of input.lines)
        await transaction.invoiceLine.update({
          where: { id: line.lineId },
          data: {
            netAmount: line.netAmount,
            vatAmount: line.vatAmount,
            grossAmount: line.grossAmount,
          },
        });
    });
  }

  setPdf(id: string, pdfStorageKey: string) {
    return this.database.invoice.update({
      where: { id },
      data: { pdfStorageKey },
    });
  }

  /** Hibakóddal elutasítva: a bizonylat nem jött létre, mentés után újra kiállítható. */
  markFailed(id: string, reason: string) {
    return this.database.invoice.updateMany({
      where: { id, status: "ISSUING" },
      data: {
        status: "ISSUE_FAILED",
        syncStatus: "ERROR",
        syncError: reason.slice(0, 500),
      },
    });
  }

  /**
   * A KIÁLLÍTÁS, AMIT NEM KÉRTÜNK: egy ELŐNÉZET-kérés mégis számot hozott, tehát
   * a Számlázz.hu valódi bizonylatot állított ki. A vázlat ISSUING-ba lép,
   * hibajelzéssel és a számmal, hogy a kiállítás gombja ne állítson ki másodikat,
   * és a szám ne vesszen el (a részletek "ellenőrzésre vár" állapota).
   */
  markStrayIssue(id: string, note: string) {
    return this.database.invoice.updateMany({
      where: { id, status: "DRAFT" },
      data: {
        status: "ISSUING",
        syncStatus: "ERROR",
        syncError: note.slice(0, 500),
      },
    });
  }

  /** Ismeretlen kimenet: a sor ISSUING-ben marad, az ok a syncError-ban. */
  markOutcomeUnknown(id: string, note: string) {
    return this.database.invoice.updateMany({
      where: { id, status: "ISSUING" },
      data: { syncStatus: "ERROR", syncError: note.slice(0, 500) },
    });
  }
}

/**
 * Az ajánlat, amelynek a díjbekérő-láncán ez a bizonylat áll: a díjbekérőből készült számla a saját díjbekérőjén át, a végszámla az
 * előlegének díjbekérőjén át, és a díjbekérő egy mérföldkő díjbekérője. `null`: nem ajánlathoz kötött (kézi díjbekérő, előleg, más).
 */
async function quoteOfInvoice(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<string | null> {
  const row = await tx.invoice.findUnique({
    where: { id },
    select: {
      documentType: true,
      proformaInvoiceId: true,
      referencedInvoice: {
        select: { documentType: true, proformaInvoiceId: true },
      },
    },
  });
  const proformaId =
    row?.documentType === "INVOICE"
      ? row.proformaInvoiceId
      : row?.documentType === "FINAL_INVOICE" &&
          row.referencedInvoice?.documentType === "ADVANCE_INVOICE"
        ? row.referencedInvoice.proformaInvoiceId
        : null;
  if (!proformaId) return null;
  const milestone = await tx.quotePaymentMilestone.findUnique({
    where: { proformaInvoiceId: proformaId },
    select: { version: { select: { quoteId: true } } },
  });
  return milestone?.version.quoteId ?? null;
}
