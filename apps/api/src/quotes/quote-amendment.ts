import { ConflictException } from "@nestjs/common";
import { Prisma } from "@acropora/database";

import {
  acceptedItemIds,
  conflictingChoices,
  conflictSentence,
} from "./quote-accepted-items.js";

/**
 * AN ACCEPTED QUOTE CAN BE AMENDED UNTIL ITS FINAL INVOICE (Balázs, 2026-12-15,
 * Árajánlatok thread: "amíg nincs kiállítva számla ... addig lehessen módosítani",
 * then: the proforma does not close it, only the final invoice does; and no new
 * yes from the customer is needed, 12:32 UTC).
 *
 * An amendment is an ordinary new version of the quote: a draft, edited, then
 * published. What is different once the quote is accepted:
 *
 *   - THE LOCK is an issued invoice on the quote's own billing chain: an
 *     INVOICE made from one of its proformas, or a FINAL_INVOICE made from an
 *     advance of one of them, issued (or being issued) and not cancelled by an
 *     issued storno. A proforma, an advance invoice or a final invoice DRAFT
 *     does not lock.
 *   - A PARTNER ORDER pins the version and acceptance it was made from, and its
 *     lines come from that version. An amendment would leave it describing
 *     something else, so a quote with a partner order is not amended here.
 *   - ON PUBLISH the acceptance carries over (`carryAcceptance`): the live one
 *     is revoked with the reason, a new AMENDMENT acceptance names the new
 *     version, and the quote's `acceptedVersionId` follows. The chosen optional
 *     items follow their copies, and each milestone's proforma moves to the
 *     same milestone of the new version, so the proforma, the advance and the
 *     final invoice all read the current version.
 */

type Tx = Prisma.TransactionClient;

/**
 * Why this quote cannot be amended, in a sentence for the person, or null.
 * Asked for every quote status: after a revoked acceptance the proformas of
 * an earlier acceptance still exist.
 */
export async function amendmentBlock(
  tx: Tx,
  quoteId: string,
): Promise<string | null> {
  const invoiced = await tx.$queryRaw<
    Array<{ invoiceNumber: string | null; id: string }>
  >(Prisma.sql`
    SELECT f."invoiceNumber", f."id"
    FROM "QuotePaymentMilestone" m
    JOIN "QuoteVersion" v ON v."id" = m."versionId" AND v."quoteId" = ${quoteId}
    JOIN "Invoice" f ON (
      (f."documentType" = 'INVOICE' AND f."proformaInvoiceId" = m."proformaInvoiceId")
      OR (
        f."documentType" = 'FINAL_INVOICE'
        AND f."referencedInvoiceId" IN (
          SELECT a."id" FROM "Invoice" a
          WHERE a."documentType" = 'ADVANCE_INVOICE'
            AND a."proformaInvoiceId" = m."proformaInvoiceId"
        )
      )
    )
    WHERE m."proformaInvoiceId" IS NOT NULL
      AND f."status" IN ('ISSUING', 'ISSUED')
      AND NOT EXISTS (
        SELECT 1 FROM "Invoice" s
        WHERE s."referencedInvoiceId" = f."id"
          AND s."documentType" = 'STORNO'
          AND s."status" = 'ISSUED'
      )
    ORDER BY f."id"
    LIMIT 1
  `);
  if (invoiced.length)
    return `Az ajánlatból már számla készült (${invoiced[0]!.invoiceNumber ?? "kiállítás alatt"}), ezért nem módosítható.`;
  const partnerOrder = await tx.partnerOrder.findUnique({
    where: { quoteId },
    select: { id: true },
  });
  if (partnerOrder)
    return "Az ajánlatból partner-megrendelés készült, ezért nem módosítható.";
  return null;
}

/** `amendmentBlock` as a refusal. */
export async function assertAmendable(tx: Tx, quoteId: string) {
  const block = await amendmentBlock(tx, quoteId);
  if (block) throw new ConflictException(block);
}

/**
 * THE ACCEPTANCE FOLLOWS THE PUBLISHED AMENDMENT. Runs in the publish
 * transaction, after the new version became PUBLISHED and the earlier one
 * SUPERSEDED; the quote row is locked by the caller.
 */
export async function carryAcceptance(
  tx: Tx,
  args: {
    quoteId: string;
    versionId: string;
    versionNumber: number;
    userId: string;
  },
): Promise<{ acceptanceId: string; fromVersionNumber: number }> {
  await assertAmendable(tx, args.quoteId);
  const live = await tx.quoteAcceptance.findFirst({
    where: { quoteId: args.quoteId, revokedAt: null },
    select: {
      id: true,
      quoteVersionId: true,
      acceptedAt: true,
      acceptedByName: true,
      acceptedByEmail: true,
      selectedOptionalItemIds: true,
      version: { select: { versionNumber: true } },
    },
  });
  if (!live)
    throw new ConflictException(
      "Az elfogadott ajánlatnak nincs élő elfogadása; a módosítás nem publikálható.",
    );

  // the chosen optional items, by their copies in the new version
  const items = await tx.quoteItem.findMany({
    where: { versionId: args.versionId },
    select: {
      id: true,
      name: true,
      isOptional: true,
      replacesItemId: true,
      copiedFromItemId: true,
    },
  });
  const chosen = new Set(live.selectedOptionalItemIds);
  const selected = items
    .filter(
      (item) =>
        item.isOptional &&
        item.copiedFromItemId !== null &&
        chosen.has(item.copiedFromItemId),
    )
    .map((item) => item.id);
  // an edit may have made two chosen items alternatives of the same item
  const clash = conflictSentence(items, conflictingChoices(items, selected));
  if (clash) throw new ConflictException(clash);
  if (acceptedItemIds(items, selected).size === 0)
    throw new ConflictException(
      "A módosított verzióban nincs elfogadott tétel; így nem publikálható.",
    );

  await moveProformas(tx, live.quoteVersionId, args.versionId);

  await tx.quoteAcceptance.update({
    where: { id: live.id },
    data: {
      revokedAt: new Date(),
      revokedById: args.userId,
      revokeReason: `Módosítva: v${args.versionNumber}`,
    },
  });
  const acceptance = await tx.quoteAcceptance.create({
    data: {
      quoteId: args.quoteId,
      quoteVersionId: args.versionId,
      source: "AMENDMENT",
      // the customer's yes is still the one it was
      acceptedAt: live.acceptedAt,
      acceptedByName: live.acceptedByName,
      acceptedByEmail: live.acceptedByEmail,
      recordedByUserId: args.userId,
      selectedOptionalItemIds: selected,
      note: `A v${live.version.versionNumber} elfogadása után módosítva, új vevői elfogadás nélkül.`,
    },
    select: { id: true },
  });
  await tx.quote.update({
    where: { id: args.quoteId },
    data: { acceptedVersionId: args.versionId },
  });
  return {
    acceptanceId: acceptance.id,
    fromVersionNumber: live.version.versionNumber,
  };
}

/**
 * Each milestone's proforma moves to the same milestone (by position) of the
 * new version. A milestone that already has a proforma keeps its percent: the
 * proforma was issued for that share.
 */
async function moveProformas(
  tx: Tx,
  fromVersionId: string,
  toVersionId: string,
) {
  const billed = await tx.quotePaymentMilestone.findMany({
    where: { versionId: fromVersionId, proformaInvoiceId: { not: null } },
    select: {
      id: true,
      position: true,
      percent: true,
      label: true,
      proformaInvoiceId: true,
    },
    orderBy: { position: "asc" },
  });
  if (!billed.length) return;
  const target = await tx.quotePaymentMilestone.findMany({
    where: { versionId: toVersionId },
    select: {
      id: true,
      position: true,
      percent: true,
      proformaInvoiceId: true,
    },
  });
  const byPosition = new Map(target.map((m) => [m.position, m]));
  for (const milestone of billed) {
    const next = byPosition.get(milestone.position);
    if (!next || !next.percent.equals(milestone.percent))
      throw new ConflictException(
        `A(z) „${milestone.label}” részletre már díjbekérő készült, ezért a százaléka (${milestone.percent.toString()}%) nem változhat, és nem törölhető.`,
      );
  }
  // the proforma column is unique: free it on the old version first
  await tx.quotePaymentMilestone.updateMany({
    where: { id: { in: billed.map((m) => m.id) } },
    data: { proformaInvoiceId: null },
  });
  for (const milestone of billed)
    await tx.quotePaymentMilestone.update({
      where: { id: byPosition.get(milestone.position)!.id },
      data: { proformaInvoiceId: milestone.proformaInvoiceId },
    });
}
