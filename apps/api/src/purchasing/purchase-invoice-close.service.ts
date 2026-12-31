import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Prisma, prisma } from "@acropora/database";
import type { PurchaseInvoiceDetail } from "@acropora/types";

import {
  assertFresh,
  expectedUpdatedAtOf,
} from "../common/optimistic-write.js";
import {
  PurchaseInvoiceRepository,
  type PurchaseInvoiceCreateTransaction,
} from "./purchase-invoice.repository.js";
import {
  purchaseInvoiceDetailInclude,
  toPurchaseInvoiceDetail,
} from "./purchase-invoice.types.js";

/**
 * „BEVÉTELEZÉS LEZÁRÁSA” (2026-12-10, Balázs és Luca döntése): a piszkozat számla készlethatása EZEN a ponton jön létre, egyszer. A sorzár alatt, a látott `updatedAt`-ra;
 * a rögzítéssel azonos receptet (`PurchaseInvoiceRepository.postReceipt`) és azonos kulcsot használ, tehát a szám újrahasznosítása és a duplázás ugyanúgy védett. A nem
 * kötött tételek nem mozdítanak készletet (utólag köthetők). A második hívás már nem piszkozatot talál, és megáll.
 */
@Injectable()
export class PurchaseInvoiceCloseService {
  private readonly database = prisma;

  constructor(private readonly invoices: PurchaseInvoiceRepository) {}

  async closeReceiving(
    id: string,
    expectedUpdatedAt: string,
    actorUserId: string,
    arrivedAfterCount?: boolean,
  ): Promise<PurchaseInvoiceDetail> {
    const expected = expectedUpdatedAtOf(expectedUpdatedAt);
    const closed = await this.database.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "PurchaseInvoice" WHERE "id" = ${id} FOR UPDATE`;
        const invoice = await tx.purchaseInvoice.findUnique({
          where: { id },
          include: {
            lines: {
              include: {
                variant: {
                  select: {
                    sku: true,
                    product: { select: { catalogAuthority: true } },
                  },
                },
              },
            },
          },
        });
        if (!invoice)
          throw new NotFoundException("A beszerzési számla nem található.");
        if (invoice.status !== "DRAFT")
          throw new ConflictException(
            invoice.status === "POSTED"
              ? "A bevételezés már le van zárva."
              : "Visszavont számla bevételezése nem zárható le.",
          );
        assertFresh(invoice.updatedAt, expected, "A számla");

        const linked = invoice.lines.flatMap((line) =>
          line.variantId && line.variant
            ? [{ line, variantId: line.variantId, variant: line.variant }]
            : [],
        );
        const unas = (authority: string | null) => authority === "UNAS";
        if (linked.length > 0)
          await this.invoices.postReceipt(
            tx as unknown as PurchaseInvoiceCreateTransaction,
            {
              invoiceId: invoice.id,
              documentNumber: invoice.documentNumber,
              idempotencyKey: `PURCHASE_INVOICE:${invoice.supplierId}:${invoice.supplierInvoiceNumber}`,
              warehouseId: invoice.warehouseId,
              actorUserId,
              occurredAt: invoice.invoiceDate,
              recordedAt: invoice.createdAt,
              arrivedAfterCount,
              currency: invoice.currency,
              supplierId: invoice.supplierId,
              lines: linked.map(({ line, variantId, variant }) => ({
                variantId,
                sku: variant.sku,
                actualQuantity: line.actualQuantity,
                unit: line.unit,
                unitNet: line.unitNet,
                syncToUnas: unas(variant.product.catalogAuthority),
              })),
            },
          );
        // a line linked on the draft is pushed to UNAS now, so its status says so
        for (const { line, variant } of linked)
          await tx.purchaseInvoiceLine.update({
            where: { id: line.id },
            data: {
              syncStatus: unas(variant.product.catalogAuthority)
                ? "PENDING"
                : "NOT_APPLICABLE",
              syncError: null,
            },
          });
        await tx.purchaseInvoice.update({
          where: { id },
          data: { status: "POSTED" },
        });
        await tx.domainEvent.create({
          data: {
            id: randomUUID(),
            eventType: "purchase_invoice.posted",
            aggregateType: "PurchaseInvoice",
            aggregateId: id,
            actorUserId,
            payload: {
              documentNumber: invoice.documentNumber,
              source: invoice.source,
              supplierId: invoice.supplierId,
              lineCount: invoice.lines.length,
              closedFromDraft: true,
              ...(arrivedAfterCount ? { arrivedAfterCount: true } : {}),
            },
            occurredAt: new Date(),
            schemaVersion: 1,
          },
        });
        return tx.purchaseInvoice.findUniqueOrThrow({
          where: { id },
          include: purchaseInvoiceDetailInclude,
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 30_000,
      },
    );
    return toPurchaseInvoiceDetail(closed);
  }
}
