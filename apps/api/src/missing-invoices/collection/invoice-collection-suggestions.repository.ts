import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { SupplierInvoiceImportResult } from "@acropora/types";

import { postedPurchaseForArrival } from "../../billing/purchase-incoming.js";
import { UNASSIGNED } from "./invoice-collection.repository.js";

/** A javasolt dokumentum állapota (`IncomingSupplierDocument.reviewState`). */
export const SUGGESTED = "SUGGESTED";

/**
 * A DÖNTÉSRE VÁRÓ DOKUMENTUM KÉT ÁLLAPOTA: a Jev javaslata (`SUGGESTED`, van
 * bizonyossága), és a számlának ítélt, de semmihez nem kötött fájl
 * (`UNASSIGNED`, acrobot 35522/35529: a PDF a könyvelői csomagba kell). Mindkettő
 * tárolt, nem jelölt, és ugyanazt a két döntést kapja: elfogad, elvet.
 */
export const PENDING_STATES = [SUGGESTED, UNASSIGNED];

/**
 * A SZÁMLÁK LISTÁJÁN KÍVÜLI ÁLLAPOTOK (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures): `NOT_INVOICE` a "Nem számla" kupac (oka a `reviewReason`),
 * `RECEIPT` a számlájához kötött nyugta, `COPY` az elfogadott számla ugyanazon számlaszámú másolata (a `mainDocumentId` a számla). Egyik sem jelölt, egyik sem
 * lista-sor, a tartalmuk megmarad. Csak a kupac állítható vissza (`restore`).
 */
export const NOT_INVOICE = "NOT_INVOICE";
export const RECEIPT = "RECEIPT";
export const COPY = "COPY";

/** A begyűjtés sora a döntésre váró dokumentumnál: a Jev-javaslaté SUGGESTED, a nem párosodotté UNMATCHED. */
const PENDING_VERDICTS = [SUGGESTED, "UNMATCHED"];

/** Egy nyugta vagy másolat a főlapjához kötve (a lap "nyugtával" és "N másolat" jelzéséhez). */
export interface AttachedRow {
  id: string;
  mainDocumentId: string;
  reviewState: string;
  fileName: string;
  subject: string | null;
  receivedAt: Date | null;
}

/** Egy elem a "Nem számla" kupacban. */
export interface NotInvoiceRow {
  id: string;
  fileName: string;
  sender: string | null;
  subject: string | null;
  receivedAt: Date | null;
  reviewReason: string | null;
  textReading: Prisma.JsonValue;
}

export interface SuggestionRow {
  id: string;
  /** A tartalom lenyomata: az azonos bájtú fájl biztosan másolat (`groupCopies`). */
  sha256: string;
  reviewState: string | null;
  fileName: string;
  sender: string | null;
  subject: string | null;
  receivedAt: Date | null;
  suggestionConfidence: Prisma.Decimal | null;
  suggestionDecisionRunId: string | null;
  textReading: Prisma.JsonValue;
  createdAt: Date;
  /** a szállítói szabály oka, ha egy illeszkedett és emberre hagyta (`SupplierRuleRefusalCode`), és a szabály neve */
  ruleRefusal: string | null;
  ruleRefusalLabel: string | null;
  /** `NOT_VERIFIED`: a levél feladóját semmi nem igazolja */
  senderCheck?: string | null;
}

/**
 * What the list shows of an adapter's reading. A file the adapter read, held back for its sender, has no reading of the text, and its row
 * would stand without a number.
 */
function adapterReading(importResult: Prisma.JsonValue): Prisma.JsonValue {
  const result = importResult as unknown as SupplierInvoiceImportResult | null;
  return result
    ? {
        invoiceNumber: result.invoiceNumber,
        supplierName: result.supplier.name,
        supplierTaxNumber: result.supplier.vatId,
        currency: result.currency,
      }
    : null;
}

/**
 * A PERSON TOOK IT, THOUGH NOTHING VOUCHES FOR ITS SENDER: it counts as any other file from here, and it goes to the purchase it belongs to,
 * which the collector left to this decision.
 */
async function acceptSender(
  transaction: Prisma.TransactionClient,
  id: string,
): Promise<void> {
  const { count } = await transaction.incomingSupplierDocument.updateMany({
    where: { id, senderCheck: "NOT_VERIFIED" },
    data: { senderCheck: "ACCEPTED" },
  });
  if (count === 0) return;
  const document = await transaction.incomingSupplierDocument.findUniqueOrThrow(
    {
      where: { id },
      select: {
        importResult: true,
        textReading: true,
        kind: true,
        purchaseInvoiceId: true,
      },
    },
  );
  if (document.purchaseInvoiceId) return;
  const purchaseInvoiceId = await postedPurchaseForArrival(
    transaction,
    document,
  );
  if (purchaseInvoiceId)
    await transaction.incomingSupplierDocument.update({
      where: { id },
      data: { purchaseInvoiceId },
    });
}

/** Egy döntés eredménye: `false`, ha a javaslat már nem vár döntésre. */
export type SuggestionDecided = boolean;

/**
 * A JEV JAVASLATAINAK ADATBÁZIS-OLDALA (levél-válogatás terv, 4. szelet;
 * acrobot 25803). Egy javaslat egy `reviewState = SUGGESTED` dokumentum, és a
 * begyűjtés `SUGGESTED` ítéletű sora mutat rá. Ugyanígy dönt az `UNASSIGNED`
 * dokumentumról (számlának ítélt, semmihez nem kötött fájl; a sora UNMATCHED).
 *
 * MINDKÉT DÖNTÉS FELTÉTELES ÍRÁS: csak döntésre váró állapotú dokumentumon hat, tehát
 * egy közben meghozott másik döntést nem ír felül, és kétszer sem fut le.
 */
@Injectable()
export class InvoiceCollectionSuggestionsRepository {
  private readonly database = prisma;

  async list(): Promise<SuggestionRow[]> {
    const rows = await this.database.incomingSupplierDocument.findMany({
      where: { reviewState: { in: PENDING_STATES } },
      orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        sha256: true,
        reviewState: true,
        fileName: true,
        sender: true,
        subject: true,
        receivedAt: true,
        suggestionConfidence: true,
        suggestionDecisionRunId: true,
        textReading: true,
        createdAt: true,
        ruleRefusal: true,
        ruleRefusalRuleId: true,
        senderCheck: true,
        importResult: true,
      },
    });
    const ruleIds = [
      ...new Set(rows.flatMap((row) => row.ruleRefusalRuleId ?? [])),
    ];
    // a szabály neve a lapnak: a kikapcsolt szabályé is (az ok a begyűjtéskor állt), egy törölt szabálynál null
    const labels = new Map(
      ruleIds.length === 0
        ? []
        : (
            await this.database.incomingSupplierRule.findMany({
              where: { id: { in: ruleIds } },
              select: { id: true, label: true },
            })
          ).map((rule) => [rule.id, rule.label]),
    );
    return rows.map(({ ruleRefusalRuleId, importResult, ...row }) => ({
      ...row,
      textReading: row.textReading ?? adapterReading(importResult),
      ruleRefusalLabel: ruleRefusalRuleId
        ? (labels.get(ruleRefusalRuleId) ?? null)
        : null,
    }));
  }

  /** A főlapokhoz kötött nyugták (`RECEIPT`): a lap sorának "nyugtával" jelzése. */
  async receiptsOf(mainIds: readonly string[]): Promise<AttachedRow[]> {
    if (mainIds.length === 0) return [];
    const rows = await this.database.incomingSupplierDocument.findMany({
      where: { reviewState: RECEIPT, mainDocumentId: { in: [...mainIds] } },
      orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        mainDocumentId: true,
        reviewState: true,
        fileName: true,
        subject: true,
        receivedAt: true,
      },
    });
    return rows.flatMap((row) =>
      row.mainDocumentId && row.reviewState
        ? [
            {
              ...row,
              mainDocumentId: row.mainDocumentId,
              reviewState: row.reviewState,
            },
          ]
        : [],
    );
  }

  /** A "Nem számla" kupac, a legutóbb érkezett elöl. */
  notInvoiceList(): Promise<NotInvoiceRow[]> {
    return this.database.incomingSupplierDocument.findMany({
      where: { reviewState: NOT_INVOICE },
      orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        fileName: true,
        sender: true,
        subject: true,
        receivedAt: true,
        reviewReason: true,
        textReading: true,
      },
    });
  }

  notInvoiceCount(): Promise<number> {
    return this.database.incomingSupplierDocument.count({
      where: { reviewState: NOT_INVOICE },
    });
  }

  /**
   * VISSZAÁLLÍTÁS A KUPACBÓL: a dokumentum újra döntésre váró (`UNASSIGNED`) lista-sor. FELTÉTELES ÍRÁS, mint a többi döntés: csak a kupacban álló dokumentumon hat.
   * Az újraolvasás ettől újra elérheti (`refreshUnassignedReading`), a következő besorolás (a CLI, vagy az új dokumentumnál a begyűjtés) viszont a kézzel visszaállítottat
   * nem küldi vissza: ezt a `reviewedAt` jelzi.
   */
  restore(id: string, userId: string): Promise<SuggestionDecided> {
    return this.database.$transaction(async (transaction) => {
      const before = await transaction.incomingSupplierDocument.findFirst({
        where: { id, reviewState: NOT_INVOICE },
        select: { fileName: true, reviewReason: true },
      });
      if (!before) return false;
      const { count } = await transaction.incomingSupplierDocument.updateMany({
        where: { id, reviewState: NOT_INVOICE },
        data: {
          reviewState: UNASSIGNED,
          reviewReason: null,
          reviewedAt: new Date(),
          reviewedByUserId: userId,
        },
      });
      if (count === 0) return false;
      await transaction.auditLog.create({
        data: {
          userId,
          action: "invoice-collection.not-invoice-restored",
          entityType: "IncomingSupplierDocument",
          entityId: id,
          metadata: { fileName: before.fileName, reason: before.reviewReason },
        },
      });
      return true;
    });
  }

  /** A javasolt PDF, hogy a döntő lássa; döntésre váró dokumentumé, vagy a "Nem számla" kupacé (ott is látni kell, mi az). */
  file(id: string): Promise<{ fileName: string; content: Uint8Array } | null> {
    return this.database.incomingSupplierDocument.findFirst({
      where: { id, reviewState: { in: [...PENDING_STATES, NOT_INVOICE] } },
      select: { fileName: true, content: true },
    });
  }

  /**
   * ELFOGADÁS: a dokumentum rendes begyűjtött dokumentum lesz (a jelöltek közé
   * kerül), a begyűjtés sora STORED. Ki és mikor: a dokumentumon és az
   * auditnaplóban.
   */
  accept(
    id: string,
    userId: string,
    copyIds: readonly string[] = [],
  ): Promise<SuggestionDecided> {
    return this.database.$transaction(async (transaction) => {
      const before = await transaction.incomingSupplierDocument.findFirst({
        where: { id, reviewState: { in: PENDING_STATES } },
        select: {
          fileName: true,
          reviewState: true,
          suggestionConfidence: true,
          suggestionDecisionRunId: true,
        },
      });
      if (!before) return false;
      const { count } = await transaction.incomingSupplierDocument.updateMany({
        where: { id, reviewState: { in: PENDING_STATES } },
        data: {
          reviewState: null,
          reviewedAt: new Date(),
          reviewedByUserId: userId,
        },
      });
      if (count === 0) return false;
      await transaction.invoiceCollectionItem.updateMany({
        where: { documentId: id, verdict: { in: PENDING_VERDICTS } },
        data: { verdict: "STORED" },
      });
      await acceptSender(transaction, id);
      // az ugyanazon számlaszámú másolatok a számla mellékletei lesznek (nem maradnak külön döntésre váró sorok): feltételes, csak a még váró másolaton
      if (copyIds.length > 0)
        await transaction.incomingSupplierDocument.updateMany({
          where: {
            id: { in: [...copyIds] },
            reviewState: { in: PENDING_STATES },
          },
          data: { reviewState: COPY, mainDocumentId: id },
        });
      await resolveRun(transaction, before.suggestionDecisionRunId, "ACCEPTED");
      await transaction.auditLog.create({
        data: {
          userId,
          action: "invoice-collection.suggestion-accepted",
          entityType: "IncomingSupplierDocument",
          entityId: id,
          metadata: {
            fileName: before.fileName,
            state: before.reviewState,
            confidence: before.suggestionConfidence?.toString() ?? null,
            decisionRunId: before.suggestionDecisionRunId,
            copyIds: [...copyIds],
          },
        },
      });
      return true;
    });
  }

  /** Az első banki terhelés napja (a duplikátumnak jelölt sor nem számít, mint a Hiányzó számláknál), vagy `null`, ha nincs. */
  async firstDebitDate(): Promise<Date | null> {
    const first = await this.database.bankTransaction.findFirst({
      where: { direction: "DEBIT", duplicateMarkedAt: null },
      orderBy: [{ bookingDate: "asc" }],
      select: { bookingDate: true },
    });
    return first?.bookingDate ?? null;
  }

  /** A banki adat előtti javaslatok együttes elvetésének naplósora (a soronkénti elvetés a saját naplósorát írja). */
  async recordRejectedBefore(
    userId: string,
    before: string,
    documentIds: readonly string[],
  ): Promise<void> {
    await this.database.auditLog.create({
      data: {
        userId,
        action: "invoice-collection.suggestions-rejected-before",
        entityType: "IncomingSupplierDocument",
        // many documents: their ids are in the metadata, each has its own row from the reject
        entityId: null,
        metadata: {
          before,
          count: documentIds.length,
          documentIds: [...documentIds],
        },
      },
    });
  }

  /**
   * ELVETÉS: a dokumentum NEM TÖRLŐDIK, hanem a „Nem számla” kupacba kerül (`NOT_INVOICE`, oka `REJECTED`), a PDF-jével együtt, és onnan
   * visszaállítható (`restore`) döntésre váró javaslattá (Balázs döntése 2026-12-05 08:47:57 UTC, Eldöntendő szál, msg 1578694409007010005;
   * task t-20261205-nem-szamla-kupac). Eddig törlődött: egy tévesen elvetett számla PDF-je nem maradt meg (a leltár, #3209). A nyugtái és
   * másolatai ugyanúgy a kupacba mennek, mint eddig; a begyűjtés sora NOT_INVOICE, és a következő futás sem olvassa újra (az ítélet végleges),
   * de a dokumentumára mutat, mert a dokumentum megvan. Ki és mikor: a `reviewedAt` és a `reviewedByUserId`, és az auditnapló.
   */
  reject(
    id: string,
    userId: string,
    copyIds: readonly string[] = [],
  ): Promise<SuggestionDecided> {
    return this.database
      .$transaction(async (transaction) => {
        const before = await transaction.incomingSupplierDocument.findFirst({
          where: { id, reviewState: { in: PENDING_STATES } },
          select: {
            fileName: true,
            reviewState: true,
            sha256: true,
            suggestionConfidence: true,
            suggestionDecisionRunId: true,
          },
        });
        if (!before) return false;
        await transaction.invoiceCollectionItem.updateMany({
          where: { documentId: id, verdict: { in: PENDING_VERDICTS } },
          data: { verdict: "NOT_INVOICE" },
        });
        const { count } = await transaction.incomingSupplierDocument.updateMany(
          {
            where: { id, reviewState: { in: PENDING_STATES } },
            data: {
              reviewState: NOT_INVOICE,
              reviewReason: "REJECTED",
              reviewedAt: new Date(),
              reviewedByUserId: userId,
            },
          },
        );
        // közben egy elfogadás megelőzte: a sor-módosítás se maradjon meg
        if (count === 0) throw new SuggestionAlreadyDecided();
        /*
          A SZÁMLA NYUGTÁI ÉS (a lista szerinti) MÁSOLATAI NEM TÖRLŐDNEK (barracuda, #3133): a nyugta csak a számlaszám alapján, a másolat a szigorú kulcs alapján
          kötődött a számlához, és egy tévesen kötött mellék egy másik, valódi számla lehet. A „Nem számla” kupacba kerülnek, okkal (`REJECTED_WITH_MAIN`),
          a főlaphoz való kötés megszűnik (a főlap maga is a kupacba megy, külön visszaállítható), és a kupacból visszaállíthatók. Csak a még kötött, vagy a még váró sorokon hat.
        */
        await transaction.incomingSupplierDocument.updateMany({
          where: {
            OR: [
              { reviewState: RECEIPT, mainDocumentId: id },
              {
                id: { in: [...copyIds] },
                reviewState: { in: PENDING_STATES },
              },
            ],
          },
          data: {
            reviewState: NOT_INVOICE,
            reviewReason: "REJECTED_WITH_MAIN",
            mainDocumentId: null,
          },
        });
        await resolveRun(
          transaction,
          before.suggestionDecisionRunId,
          "OVERRIDDEN",
        );
        await transaction.auditLog.create({
          data: {
            userId,
            action: "invoice-collection.suggestion-rejected",
            entityType: "IncomingSupplierDocument",
            entityId: id,
            metadata: {
              fileName: before.fileName,
              state: before.reviewState,
              sha256: before.sha256,
              confidence: before.suggestionConfidence?.toString() ?? null,
              decisionRunId: before.suggestionDecisionRunId,
              // since t-20261205-nem-szamla-kupac the document stays, in the pile; an older row of this action means it was deleted
              keptInPile: true,
            },
          },
        });
        return true;
      })
      .catch((error: unknown) => {
        if (error instanceof SuggestionAlreadyDecided) return false;
        throw error;
      });
  }
}

/**
 * A JEV FUTÁSÁNAK FELOLDÁSA (nautilus #1356: a 4. szelet oldja fel a futást a
 * decisionRunId alapján). Elfogadva ACCEPTED, a Jev osztályával; elvetve
 * OVERRIDDEN, és az ember ítélete NOT_INVOICE. Csak nyitott futást old fel: egy
 * közben STALE-re állítottat nem ír felül.
 */
async function resolveRun(
  transaction: Prisma.TransactionClient,
  decisionRunId: string | null,
  resolution: "ACCEPTED" | "OVERRIDDEN",
): Promise<void> {
  if (!decisionRunId) return;
  await transaction.decisionRun.updateMany({
    where: { id: decisionRunId, resolution: null },
    data: {
      resolution,
      resolvedValue:
        resolution === "ACCEPTED" ? "BEJOVO_SZAMLA" : "NOT_INVOICE",
      resolvedAt: new Date(),
    },
  });
}

/** A tranzakció visszagörgetéséhez: a javaslatról közben már döntöttek. */
class SuggestionAlreadyDecided extends Error {}
