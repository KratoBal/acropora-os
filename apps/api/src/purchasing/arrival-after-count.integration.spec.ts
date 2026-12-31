import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { ConflictException } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { startOfBudapestDay } from "../dashboard/budapest-day.js";
import { ARRIVAL_QUESTION_CODE } from "./arrival-after-count.js";
import { PurchaseInvoiceCloseService } from "./purchase-invoice-close.service.js";
import { PurchaseInvoiceCorrectionService } from "./purchase-invoice-correction.service.js";
import { PurchaseInvoiceRepository } from "./purchase-invoice.repository.js";

const gate = integrationDatabaseGate(process.env);
const D = (value: string | number) => new Prisma.Decimal(value);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

/** The question after a stock count (`arrival-after-count.ts`) on every road that puts an invoice's goods on the stock. */
describe(
  "goods booked in after a stock count",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = randomUUID().slice(0, 8);
    const repository = new PurchaseInvoiceRepository();
    const closing = new PurchaseInvoiceCloseService(repository);
    const corrections = new PurchaseInvoiceCorrectionService();
    let userId: string, supplierId: string, productId: string;
    let variantId: string, sku: string;
    // a warehouse per test: the question is about the last count of ONE warehouse
    let warehouseId: string;

    const record = (input: {
      draft?: boolean;
      invoiceDate?: Date;
      arrivedAfterCount?: boolean;
      number?: string;
    }) =>
      repository.create({
        documentNumber: `ARR-${suffix}-${randomUUID().slice(0, 8)}`,
        supplierInvoiceNumber: input.number ?? randomUUID(),
        source: "HU_MANUAL",
        supplierId,
        warehouseId,
        currency: "HUF",
        exchangeRate: null,
        invoiceDate: input.invoiceDate ?? new Date(),
        dueDate: null,
        isPaid: false,
        paidAt: null,
        vatRate: D(27),
        note: null,
        draft: input.draft ?? false,
        arrivedAfterCount: input.arrivedAfterCount,
        actorUserId: userId,
        lines: [
          {
            variantId,
            sku,
            createLocalProduct: null,
            sourceDescription: null,
            orderedQuantity: D(5),
            actualQuantity: D(5),
            unit: "db",
            unitNet: D(1000),
            discountPercent: null,
            syncStatus: "NOT_APPLICABLE",
            syncError: null,
            syncToUnas: false,
          },
        ],
      });

    const count = (
      status: "CORRECTED" | "DISCARDED" | "UPLOADED",
      correctedAt: Date | null,
    ) =>
      prisma.inventoryCount.create({
        data: {
          countNumber: `ARR-${suffix}-${randomUUID().slice(0, 8)}`,
          warehouseId,
          status,
          correctedAt,
        },
      });

    const stock = async () =>
      (
        await prisma.stockItem.findFirst({
          where: { variantId, warehouseId, locationId: null, lotId: null },
        })
      )?.onHand.toString() ?? "none";

    const updatedAt = async (id: string) =>
      (
        await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id } })
      ).updatedAt.toISOString();

    /** The server asks, and says in words what it asks. */
    const asks = (action: Promise<unknown>, words?: RegExp) =>
      assert.rejects(action, (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as { code: string; message: string };
        assert.equal(body.code, ARRIVAL_QUESTION_CODE);
        assert.match(
          body.message,
          words ?? /^Megszámoltátok ezt az árut a [\d. ]+ leltárban\?/,
        );
        return true;
      });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      userId = (
        await prisma.user.create({
          data: {
            email: `arrival-${suffix}@example.test`,
            displayName: "Arrival test",
            role: "ADMIN",
          },
        })
      ).id;
      supplierId = (
        await prisma.supplier.create({
          data: { code: `ARR-${suffix}`, name: "Beérkezés-teszt beszállító" },
        })
      ).id;
      productId = (
        await prisma.product.create({
          data: { name: `ARR-${suffix}`, catalogAuthority: "ACROPORA" },
        })
      ).id;
      ({ id: variantId, sku } = await prisma.productVariant.create({
        data: { productId, sku: `ARR-${suffix}` },
      }));
    });

    beforeEach(async () => {
      warehouseId = (
        await prisma.warehouse.create({
          data: {
            code: `ARR-${suffix}-${randomUUID().slice(0, 8)}`,
            name: "Beérkezés-teszt raktár",
          },
        })
      ).id;
    });

    after(async () => {
      const warehouses = {
        warehouse: { code: { startsWith: `ARR-${suffix}` } },
      };
      await prisma.stockMovementLine.deleteMany({ where: { variantId } });
      await prisma.stockMovement.deleteMany({
        where: { performedById: userId },
      });
      await prisma.stockItem.deleteMany({ where: { variantId } });
      await prisma.purchaseInvoice.deleteMany({ where: { supplierId } });
      await prisma.inventoryCount.deleteMany({ where: warehouses });
      await prisma.product.deleteMany({ where: { id: productId } });
      await prisma.supplier.deleteMany({ where: { id: supplierId } });
      await prisma.warehouse.deleteMany({
        where: { code: { startsWith: `ARR-${suffix}` } },
      });
      await prisma.auditLog.deleteMany({ where: { userId } });
      await prisma.domainEvent.deleteMany({ where: { actorUserId: userId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      assert.equal(
        await prisma.warehouse.count({
          where: { code: { startsWith: `ARR-${suffix}` } },
        }),
        0,
      );
      await prisma.$disconnect();
    });

    it("without an answer nothing is recorded; with the answer the stock moves and the answer is kept", async () => {
      // the last count is the one that matters, not the year before's
      await count("CORRECTED", daysAgo(200));
      await count("CORRECTED", daysAgo(3));
      const number = randomUUID();
      await asks(record({ number }));
      assert.equal(
        await prisma.purchaseInvoice.count({
          where: { supplierInvoiceNumber: number },
        }),
        0,
      );
      assert.equal(await stock(), "none");

      const saved = await record({ number, arrivedAfterCount: true });
      assert.equal(await stock(), "5");
      const event = await prisma.domainEvent.findFirstOrThrow({
        where: { aggregateId: saved.id, eventType: "purchase_invoice.posted" },
      });
      assert.equal(
        (event.payload as { arrivedAfterCount?: boolean }).arrivedAfterCount,
        true,
      );
    });

    it("says when the invoice is dated on a day before the count, not on the day itself or after", async () => {
      const closed = daysAgo(3);
      await count("CORRECTED", closed);
      await asks(
        record({ invoiceDate: daysAgo(10) }),
        /A számla a leltár előtti napokban kelt\.$/,
      );
      // the goods put aside while it ran: the invoice is of the count's day, and the form stores the start of that day
      await asks(
        record({ invoiceDate: startOfBudapestDay(closed) }),
        /azt nem számoltátok meg\.$/,
      );
      await asks(
        record({ invoiceDate: startOfBudapestDay(closed, -1) }),
        /A számla a leltár előtti napokban kelt\.$/,
      );
      await asks(
        record({ invoiceDate: daysAgo(1) }),
        /azt nem számoltátok meg\.$/,
      );
    });

    it("a draft is saved without the question; its close asks, also long after the count", async () => {
      await count("CORRECTED", daysAgo(3));
      const draft = await record({ draft: true });
      await asks(
        closing.closeReceiving(draft.id, await updatedAt(draft.id), userId),
      );
      assert.equal(await stock(), "none");

      // the same draft, half a year on: recorded a day after the count, closed now
      await prisma.inventoryCount.updateMany({
        where: { warehouseId },
        data: { correctedAt: daysAgo(180) },
      });
      await prisma.purchaseInvoice.update({
        where: { id: draft.id },
        data: { createdAt: daysAgo(179) },
      });
      await asks(
        closing.closeReceiving(draft.id, await updatedAt(draft.id), userId),
      );
      await closing.closeReceiving(
        draft.id,
        await updatedAt(draft.id),
        userId,
        true,
      );
      assert.equal(await stock(), "5");
    });

    it("a later correction of a recorded invoice asks before it moves the stock", async () => {
      const invoice = await record({});
      assert.equal(await stock(), "5");
      await count("CORRECTED", new Date());
      const correct = async (arrivedAfterCount?: boolean) =>
        corrections.correct(
          invoice.id,
          {
            expectedUpdatedAt: await updatedAt(invoice.id),
            lines: [{ lineId: invoice.lines[0]!.id, actualQuantity: 7 }],
            arrivedAfterCount,
          },
          userId,
        );
      await asks(correct());
      assert.equal(await stock(), "5");
      await correct(true);
      assert.equal(await stock(), "7");
    });

    it("no question without a closed count, or a month after it", async () => {
      await count("DISCARDED", null);
      await count("UPLOADED", null);
      await record({});
      assert.equal(await stock(), "5");
      await count("CORRECTED", daysAgo(31));
      await record({});
      assert.equal(await stock(), "10");
    });
  },
);
