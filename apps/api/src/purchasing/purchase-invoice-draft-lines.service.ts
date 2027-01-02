import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { PurchaseInvoiceDetail } from "@acropora/types";

import { reopenPurchaseReview } from "../billing/purchase-incoming.js";
import {
  assertFresh,
  expectedUpdatedAtOf,
} from "../common/optimistic-write.js";
import type { AddPurchaseInvoiceLinesDto } from "./dto/create-purchase-invoice.dto.js";
import { PurchaseInvoiceRepository } from "./purchase-invoice.repository.js";
import {
  purchaseInvoiceDetailInclude,
  toPurchaseInvoiceDetail,
} from "./purchase-invoice.types.js";
import { PurchasingService } from "./purchasing.service.js";

/**
 * LINES ADDED TO A SAVED DRAFT (card 174331a5): a product read while the invoice was being saved, or one left off it. Only a draft
 * takes them, so no stock, price or UNAS push moves here; the close books them with the other lines. A new product and a project
 * allocation belong to the recording, not to this.
 *
 * The draft's incoming review starts again with the new sum (`reopenPurchaseReview`).
 */
@Injectable()
export class PurchaseInvoiceDraftLinesService {
  private readonly database = prisma;

  constructor(
    private readonly purchasing: PurchasingService,
    private readonly invoices: PurchaseInvoiceRepository,
  ) {}

  async add(
    id: string,
    input: AddPurchaseInvoiceLinesDto,
    actorUserId: string,
  ): Promise<PurchaseInvoiceDetail> {
    const expected = expectedUpdatedAtOf(input.expectedUpdatedAt);
    if (input.lines.some((line) => line.createLocalProduct))
      throw new BadRequestException(
        "Új terméket itt nem lehet felvenni: vedd fel a termékek között, vagy add hozzá a sort termék nélkül.",
      );
    if (input.lines.some((line) => (line.projectAllocations?.length ?? 0) > 0))
      throw new BadRequestException(
        "Piszkozaton nem rögzíthető projektfoglalás: a foglalás a készlet bevételezésekor jön létre.",
      );
    const header = await this.database.purchaseInvoice.findUnique({
      where: { id },
      select: { source: true, vatRate: true },
    });
    if (!header)
      throw new NotFoundException("A beszerzési számla nem található.");
    const { variants } = await this.invoices.currentStock(
      input.lines.flatMap((line) => (line.variantId ? [line.variantId] : [])),
    );
    const lines = this.purchasing.preparePurchaseLines({
      lines: input.lines,
      source: header.source,
      vatRate: header.vatRate?.toNumber(),
      variants,
      navLines: null,
    });

    const saved = await this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PurchaseInvoice" WHERE "id" = ${id} FOR UPDATE`;
      const invoice = await tx.purchaseInvoice.findUnique({
        where: { id },
        select: { status: true, updatedAt: true },
      });
      if (!invoice)
        throw new NotFoundException("A beszerzési számla nem található.");
      if (invoice.status !== "DRAFT")
        throw new ConflictException(
          invoice.status === "POSTED"
            ? "Sor csak piszkozathoz adható: ennek a számlának a bevételezése már le van zárva."
            : "Visszavont számla nem módosítható.",
        );
      assertFresh(invoice.updatedAt, expected, "A számla");

      const rows = lines.map((line) => ({
        id: randomUUID(),
        purchaseInvoiceId: id,
        variantId: line.variantId,
        sourceDescription: line.sourceDescription,
        orderedQuantity: line.orderedQuantity,
        actualQuantity: line.actualQuantity,
        unit: line.unit,
        unitNet: line.unitNet,
        discountPercent: line.discountPercent,
        syncStatus: line.syncStatus,
        syncError: line.syncError,
      }));
      await tx.purchaseInvoiceLine.createMany({ data: rows });
      // the lines are part of what a screen saw: without this, a close on the old list would pass
      await tx.purchaseInvoice.update({
        where: { id },
        data: { updatedAt: new Date() },
      });
      const { withdrawnRowId } = await reopenPurchaseReview(
        tx,
        id,
        actorUserId,
      );
      await tx.auditLog.create({
        data: {
          userId: actorUserId,
          action: "purchase_invoice.lines_added",
          entityType: "PurchaseInvoice",
          entityId: id,
          metadata: {
            lineIds: rows.map((row) => row.id),
            variantIds: rows.map((row) => row.variantId),
            ...(withdrawnRowId ? { incomingWithdrawn: withdrawnRowId } : {}),
          } as Prisma.InputJsonValue,
        },
      });
      return tx.purchaseInvoice.findUniqueOrThrow({
        where: { id },
        include: purchaseInvoiceDetailInclude,
      });
    });
    return toPurchaseInvoiceDetail(saved);
  }
}
