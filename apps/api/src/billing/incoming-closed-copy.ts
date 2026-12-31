import { Prisma, type PrismaClient } from "@acropora/database";
import type { IncomingClosedCopy } from "@acropora/types";

/**
 * AZ ÁTNÉZÉSRE VÁRÓ SZÁMLA LEZÁRÁSA MÁSOLATKÉNT (kártya 92b141d0). A dokumentum ugyanazt az állapotot kapja, mint az elfogadott számla másolata a
 * Javasolt számlák lapján (`COPY`): nem jelölt, nem sora a listának, a tartalma megmarad.
 *
 * MIÉRT NEM JÓVÁHAGYÁS UTÁN „NEM KÖNYVELENDŐ”: az a másolatból is számla-sort csinál, és a két sor közül a jó példányt is kivitte a könyvelésből
 * (448a20e7). Itt számla-sor nem keletkezik, a bent lévőhöz senki nem nyúl.
 *
 * A PDF-JE A BENT LÉVŐÉ LESZ, ha annak nincs más: a begyűjtés gyakran épp azért hagyta itt, mert rossz számot olvasott belőle, és szám szerint
 * a könyvelői csomag sem találná meg (`collectedPdfIds`, `closedCopyKey`).
 *
 * VISSZAVONHATÓ a bent lévő számla adatlapjáról. Az ok (`SAME_INVOICE`) választja el az itt lezártat a Javasolt számlák másolataitól: azok
 * visszavonása más állapotba vinne.
 */
const COPY = "COPY";
export const SAME_INVOICE = "SAME_INVOICE";

const CLOSED = "billing.incoming-reading.closed-as-copy";

type Transaction = Pick<
  Prisma.TransactionClient,
  "incomingSupplierDocument" | "auditLog"
>;
export interface InvoiceRow {
  id: string;
  documentNumber: string;
  supplierName: string;
  sourceDocumentId: string | null;
}

/** Egy bent lévő számla itt lezárt másolatai. */
const copiesOf = (invoiceId: string) => ({
  reviewState: COPY,
  reviewReason: SAME_INVOICE,
  mainDocumentId: invoiceId,
});

/**
 * A LEZÁRÁS ÉS A JÓVÁHAGYÁS EGYMÁSRA VÁR, ITT (barracuda 86840). A számla kulcsának zárja nem elég: a jóváhagyó közben átírhatta a számot, és
 * akkor a kettő más kulcsot fog. A dokumentumok sorai viszont ugyanazok. Igaz, ha egyikről sem született döntés.
 */
export async function lockUndecided(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  documentIds: readonly string[],
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ reviewState: string | null }[]>`
    SELECT "reviewState" FROM "IncomingSupplierDocument"
    WHERE id IN (${Prisma.join([...documentIds])}) ORDER BY id FOR UPDATE`;
  return rows.every((row) => row.reviewState === null);
}

/**
 * A bent lévő számla sora, zárolva: ha épp leváltják vagy visszavonják, megvárjuk, és utána `null`, különben a másolat egy törölt sorra mutatna.
 * A másik oldal a törlés UTÁN nézi a másolatokat, tehát a mi most lezártunkat is látja.
 */
export async function lockInvoice(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  id: string,
): Promise<InvoiceRow | null> {
  const [row] = await tx.$queryRaw<InvoiceRow[]>`
    SELECT id, "documentNumber", "supplierName", "sourceDocumentId" FROM "IncomingBillingDocument" WHERE id = ${id} FOR UPDATE`;
  return row ?? null;
}

/** Igaz, ha lezárult. Hamis: a dokumentumról közben más döntés született, vagy ez maga a bent lévő számla dokumentuma. */
export async function closeAsCopy(
  tx: Transaction,
  input: {
    documentIds: readonly string[];
    /** a banki terhelések száma, ami eddig ezt a dokumentumot kapta: a lezárás után új párt keres */
    pairedDebits: number;
    of: InvoiceRow;
    userId: string;
    now: Date;
  },
): Promise<boolean> {
  if (
    input.of.sourceDocumentId &&
    input.documentIds.includes(input.of.sourceDocumentId)
  )
    return false;
  const where = { id: { in: [...input.documentIds] }, reviewState: null };
  // an accepted suggestion, or one a supplier's rule accepted, carries who and when: taking the closing back puts them back
  const before = await tx.incomingSupplierDocument.findMany({
    where: { ...where, reviewedAt: { not: null } },
    select: { id: true, reviewedAt: true, reviewedByUserId: true },
  });
  const { count } = await tx.incomingSupplierDocument.updateMany({
    where,
    data: {
      reviewState: COPY,
      reviewReason: SAME_INVOICE,
      mainDocumentId: input.of.id,
      reviewedAt: input.now,
      reviewedByUserId: input.userId,
    },
  });
  if (count === 0) return false;
  await tx.auditLog.create({
    data: {
      userId: input.userId,
      action: CLOSED,
      entityType: "IncomingBillingDocument",
      entityId: input.of.id,
      metadata: {
        documentIds: [...input.documentIds],
        documentNumber: input.of.documentNumber,
        pairedDebits: input.pairedDebits,
        ...(before.length && {
          before: before.map((document) => ({
            ...document,
            reviewedAt: document.reviewedAt!.toISOString(),
          })),
        }),
      },
    },
  });
  return true;
}

/**
 * A KÉRT DOKUMENTUMOK KÖZÜL AZOK, amelyekről már döntés született (`reviewState`), és amelyik helyettük áll (`null`, ha semelyik): az itt lezárt
 * másolatnál a bent lévő számla forrás-dokumentuma, a begyűjtött nyugtánál és másolatnál a fődokumentum. A kézi banki pár ezen megy tovább.
 */
export async function decidedDocuments(
  database: Pick<
    PrismaClient,
    "incomingSupplierDocument" | "incomingBillingDocument"
  >,
  ids: readonly string[],
): Promise<Map<string, string | null>> {
  if (!ids.length) return new Map();
  const decided = await database.incomingSupplierDocument.findMany({
    where: { id: { in: [...ids] }, reviewState: { not: null } },
    select: {
      id: true,
      mainDocumentId: true,
      reviewState: true,
      reviewReason: true,
    },
  });
  // az itt lezárt másolat fődokumentuma számla-sor, a begyűjtésé dokumentum
  const closedHere = (row: (typeof decided)[number]) =>
    row.reviewState === COPY && row.reviewReason === SAME_INVOICE;
  const copies = decided.filter(closedHere);
  const invoices = await database.incomingBillingDocument.findMany({
    where: { id: { in: copies.flatMap((copy) => copy.mainDocumentId ?? []) } },
    select: { id: true, sourceDocumentId: true },
  });
  const sourceOf = new Map(
    invoices.map((invoice) => [invoice.id, invoice.sourceDocumentId]),
  );
  return new Map(
    decided.map((row) => [
      row.id,
      closedHere(row)
        ? (sourceOf.get(row.mainDocumentId!) ?? null)
        : row.mainDocumentId,
    ]),
  );
}

/** A számla itt lezárt másolatai, az adatlapjára. */
export async function loadClosedCopies(
  database: Pick<PrismaClient, "incomingSupplierDocument" | "user">,
  invoiceId: string,
): Promise<IncomingClosedCopy[]> {
  const copies = await database.incomingSupplierDocument.findMany({
    where: copiesOf(invoiceId),
    orderBy: [{ reviewedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      fileName: true,
      sender: true,
      receivedAt: true,
      reviewedAt: true,
      reviewedByUserId: true,
    },
  });
  if (!copies.length) return [];
  const people = await database.user.findMany({
    where: {
      id: { in: copies.flatMap((copy) => copy.reviewedByUserId ?? []) },
    },
    select: { id: true, displayName: true },
  });
  return copies.map((copy) => ({
    id: copy.id,
    fileName: copy.fileName,
    sender: copy.sender,
    receivedAt: copy.receivedAt?.toISOString() ?? null,
    closedAt: copy.reviewedAt?.toISOString() ?? null,
    closedBy:
      people.find((person) => person.id === copy.reviewedByUserId)
        ?.displayName ?? null,
  }));
}

/** Egy itt lezárt másolat újra átnézésre vár. Hamis, ha nem ennek a számlának az itt lezárt másolata. */
async function reopen(
  tx: Transaction,
  input: {
    documentId: string;
    of: Pick<InvoiceRow, "id" | "documentNumber">;
    userId: string | null;
  },
): Promise<boolean> {
  const closing = await tx.auditLog.findFirst({
    where: {
      action: CLOSED,
      entityType: "IncomingBillingDocument",
      metadata: {
        path: ["documentIds"],
        array_contains: [input.documentId],
      },
    },
    orderBy: { createdAt: "desc" },
    select: { metadata: true },
  });
  const before = (
    closing?.metadata as {
      before?: {
        id: string;
        reviewedAt: string;
        reviewedByUserId: string | null;
      }[];
    } | null
  )?.before?.find((document) => document.id === input.documentId);
  const { count } = await tx.incomingSupplierDocument.updateMany({
    where: {
      id: input.documentId,
      ...copiesOf(input.of.id),
    },
    data: {
      reviewState: null,
      reviewReason: null,
      mainDocumentId: null,
      reviewedAt: before ? new Date(before.reviewedAt) : null,
      reviewedByUserId: before?.reviewedByUserId ?? null,
    },
  });
  if (count === 0) return false;
  await tx.auditLog.create({
    data: {
      userId: input.userId,
      action: "billing.incoming-reading.copy-reopened",
      entityType: "IncomingBillingDocument",
      entityId: input.of.id,
      metadata: {
        documentIds: [input.documentId],
        documentNumber: input.of.documentNumber,
      },
    },
  });
  return true;
}

/** A lezárás visszavonása a bent lévő számla lapjáról. */
export async function reopenCopy(
  database: Pick<PrismaClient, "$transaction">,
  input: Parameters<typeof reopen>[1],
): Promise<boolean> {
  return database.$transaction((tx) => reopen(tx, input));
}

/*
  A BENT LÉVŐ SOR MEGSZŰNIK, és a másolatai nélküle egyik lapon sem látszanának. A törlés UTÁN hívandó (`lockInvoice`): ha a beszerzés sorát a számla másik forrásból jött sora váltja
  le, ahhoz mennek; ha a beszerzést visszavonják, nincs minek a másolatai lenniük, és újra átnézésre várnak.
*/
export async function moveClosedCopies(
  tx: Pick<Prisma.TransactionClient, "incomingSupplierDocument">,
  from: string,
  to: string,
): Promise<void> {
  await tx.incomingSupplierDocument.updateMany({
    where: copiesOf(from),
    data: { mainDocumentId: to },
  });
}

export async function reopenClosedCopies(
  tx: Transaction,
  of: Pick<InvoiceRow, "id" | "documentNumber">,
  userId: string | null,
): Promise<void> {
  const copies = await tx.incomingSupplierDocument.findMany({
    where: copiesOf(of.id),
    select: { id: true },
  });
  for (const copy of copies)
    await reopen(tx, { documentId: copy.id, of, userId });
}
