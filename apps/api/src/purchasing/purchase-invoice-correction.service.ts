import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { CorrectPurchaseInvoiceLinesInput } from "@acropora/types";

import {
  postInventoryMovement,
  type InventoryMovementDatabase,
} from "../common/inventory-movement-writer.js";
import {
  assertFresh,
  expectedUpdatedAtOf,
} from "../common/optimistic-write.js";
import { assertArrivedAfterCount } from "./arrival-after-count.js";
import {
  planLineCorrections,
  stockDeltasOf,
  type CorrectionVariant,
} from "./purchase-invoice-correction.plan.js";
import { reopenPurchaseReview } from "../billing/purchase-incoming.js";

/** The movements a correction posts are tied to the invoice by this reference, apart from the recording's own (`PurchaseInvoice`): the cancel reads both. */
export const CORRECTION_REFERENCE_TYPE = "PurchaseInvoiceCorrection";

/**
 * CORRECTING A RECORDED INVOICE'S LINES, WITH THE STOCK FOLLOWING (2026-12-10, Luca's half-recorded invoice; Balázs and Luca's decision 70095: first this, then the draft and
 * the "Bevételezés lezárása" button). The recording posted one receipt for the lines that had a product and left the others "not linked"; the edit ("Adatok javítása") cannot
 * touch quantities or products because those posted stock, cost, reservations and the UNAS push. This does, as a CORRECTION on top of the recording, not an edit of it:
 *
 *   - the difference goes to the stock as its own movement(s) (`PURCHASE_RECEIPT` for more, `RETURN_OUT` for less: the type carries the sign, because a movement line stores the
 *     size only), tied to the invoice by `PurchaseInvoiceCorrection`, so the ledger stays provable and the cancel can take every part back;
 *   - a line linked now gets its price into the product's last purchase price and the supplier, as the recording did;
 *   - the UNAS push is the movement writer's: a new ABSOLUTE target for each UNAS product, which the worker publishes newest-first, so a corrected +N never goes out stale.
 *
 * All or nothing, under the invoice's row lock, on the state the editor saw (`expectedUpdatedAt`).
 */
@Injectable()
export class PurchaseInvoiceCorrectionService {
  private readonly database = prisma;

  async correct(
    id: string,
    input: CorrectPurchaseInvoiceLinesInput,
    userId: string,
  ): Promise<void> {
    const expectedUpdatedAt = expectedUpdatedAtOf(input.expectedUpdatedAt);
    await this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PurchaseInvoice" WHERE "id" = ${id} FOR UPDATE`;
      const invoice = await tx.purchaseInvoice.findUnique({
        where: { id },
        select: {
          status: true,
          createdAt: true,
          updatedAt: true,
          invoiceDate: true,
          documentNumber: true,
          warehouseId: true,
          supplierId: true,
          currency: true,
          lines: {
            select: {
              id: true,
              variantId: true,
              actualQuantity: true,
              unit: true,
              unitNet: true,
            },
          },
        },
      });
      if (!invoice)
        throw new NotFoundException("A beszerzési számla nem található.");
      // a DRAFT has moved no stock: its lines are edited freely and the close takes the final ones (Balázs and Luca, 2026-12-10)
      const isDraft = invoice.status === "DRAFT";
      if (!isDraft && invoice.status !== "POSTED")
        throw new ConflictException("Visszavont számla nem javítható.");
      assertFresh(invoice.updatedAt, expectedUpdatedAt, "A számla");

      const reservations = await tx.projectInventoryReservation.groupBy({
        by: ["purchaseInvoiceLineId"],
        where: {
          purchaseInvoiceLineId: { in: invoice.lines.map((line) => line.id) },
          status: { in: ["ACTIVE", "CONSUMED"] },
        },
        _count: true,
      });
      const reserved = new Map(
        reservations.map((row) => [row.purchaseInvoiceLineId, row._count]),
      );

      const variantIds = [
        ...new Set([
          ...invoice.lines.map((line) => line.variantId),
          ...input.lines.map((line) => line.variantId),
        ]),
      ].filter((value): value is string => typeof value === "string");
      const variants = new Map<string, CorrectionVariant>(
        (
          await tx.productVariant.findMany({
            where: { id: { in: variantIds } },
            select: {
              id: true,
              sku: true,
              unit: true,
              product: {
                select: {
                  catalogAuthority: true,
                  unasSnapshot: { select: { isPackageProduct: true } },
                },
              },
            },
          })
        ).map((variant) => [
          variant.id,
          {
            sku: variant.sku,
            unit: variant.unit,
            catalogAuthority: variant.product.catalogAuthority,
            isPackageProduct:
              variant.product.unasSnapshot?.isPackageProduct ?? false,
          },
        ]),
      );

      const planned = planLineCorrections(
        invoice.lines.map((line) => ({
          id: line.id,
          variantId: line.variantId,
          actualQuantity: line.actualQuantity,
          unit: line.unit,
          reservations: reserved.get(line.id) ?? 0,
        })),
        input.lines,
        variants,
        { draft: isDraft },
      );
      // a draft's changes carry no stock difference, so nothing is posted for it
      const deltas = stockDeltasOf(planned);

      // the stock: receipts for the products that gain, take-outs for the ones that lose; both movements are the invoice's, both can be taken back by its cancel
      if (deltas.length > 0)
        await assertArrivedAfterCount(tx, {
          warehouseId: invoice.warehouseId,
          recordedAt: invoice.createdAt,
          invoiceDate: invoice.invoiceDate,
          arrivedAfterCount: input.arrivedAfterCount,
        });
      const now = new Date();
      const stamp = `${invoice.documentNumber}-${now.getTime().toString(36)}`;
      const movementIds: string[] = [];
      for (const [sign, type] of [
        [1, "PURCHASE_RECEIPT"],
        [-1, "RETURN_OUT"],
      ] as const) {
        const lines = deltas.filter((d) =>
          sign > 0 ? d.delta.greaterThan(0) : d.delta.lessThan(0),
        );
        if (lines.length === 0) continue;
        const posted = await postInventoryMovement(
          tx as unknown as InventoryMovementDatabase,
          {
            idempotencyKey: `PURCHASE_INVOICE_CORRECTION:${id}:${invoice.updatedAt.getTime()}:${type}`,
            movementNumber: `BESZKORR-${stamp}-${sign > 0 ? "P" : "N"}`,
            type,
            warehouseId: invoice.warehouseId,
            referenceType: CORRECTION_REFERENCE_TYPE,
            referenceId: id,
            performedById: userId,
            occurredAt: now,
            note:
              input.note?.trim() || "A rögzített számla tételeinek javítása",
            sourceProcess: "PURCHASE_INVOICE",
            lines: lines.map((d) => ({
              variantId: d.variantId,
              sku: d.sku,
              quantityDelta: d.delta,
              unit: d.unit,
              syncToUnas: d.syncToUnas,
            })),
          },
        );
        movementIds.push(posted.movementId);
      }

      // the lines themselves, and the price a newly linked line brings with it
      const lineById = new Map(invoice.lines.map((line) => [line.id, line]));
      for (const change of planned) {
        await tx.purchaseInvoiceLine.update({
          where: { id: change.lineId },
          data: {
            actualQuantity: new Prisma.Decimal(change.quantityAfter),
            // a draft has nothing to send until the close (which sets the status), so only the product changes there (barracuda, #3409 review)
            ...(change.link
              ? {
                  variantId: change.variantId,
                  ...(isDraft
                    ? {}
                    : {
                        syncStatus: change.syncToUnas
                          ? "PENDING"
                          : "NOT_APPLICABLE",
                        syncError: null,
                      }),
                }
              : change.variantId && change.syncToUnas && !isDraft
                ? { syncStatus: "PENDING", syncError: null }
                : {}),
          },
        });
        // the product's last price and supplier follow a RECEIVED line; a draft's lines are received at the close
        if (!isDraft && change.link && change.variantId) {
          const line = lineById.get(change.lineId)!;
          await tx.productExtension.upsert({
            where: { variantId: change.variantId },
            update: {
              lastPurchaseNetPrice: line.unitNet,
              defaultPurchaseCurrency: invoice.currency,
              preferredSupplierId: invoice.supplierId,
            },
            create: {
              variantId: change.variantId,
              lastPurchaseNetPrice: line.unitNet,
              defaultPurchaseCurrency: invoice.currency,
              preferredSupplierId: invoice.supplierId,
            },
          });
        }
      }
      // a draft's amounts in the incoming review come from its lines; linking a product alone does not change them
      const amountsChanged =
        isDraft &&
        planned.some(
          (change) => change.quantityAfter !== change.quantityBefore,
        );
      const { withdrawnRowId } = amountsChanged
        ? await reopenPurchaseReview(tx, id, userId)
        : { withdrawnRowId: null };
      // the invoice's own state moves, so the next editor sees it changed
      await tx.purchaseInvoice.update({
        where: { id },
        data: { updatedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: isDraft
            ? "purchase_invoice.draft_lines_edited"
            : "purchase_invoice.lines_corrected",
          entityType: "PurchaseInvoice",
          entityId: id,
          metadata: {
            note: input.note?.trim() || null,
            movementIds,
            ...(withdrawnRowId ? { incomingWithdrawn: withdrawnRowId } : {}),
            changes: planned.map((change) => ({
              lineId: change.lineId,
              sku: change.sku,
              link: change.link,
              quantityBefore: change.quantityBefore,
              quantityAfter: change.quantityAfter,
              stockDelta: change.delta.toString(),
            })),
          } as Prisma.InputJsonValue,
        },
      });
    });
  }
}
