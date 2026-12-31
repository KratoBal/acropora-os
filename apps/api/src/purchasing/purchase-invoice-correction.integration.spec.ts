import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { PurchaseInvoiceCancelService } from "./purchase-invoice-cancel.service.js";
import { PurchaseInvoiceCorrectionService } from "./purchase-invoice-correction.service.js";
import {
  PurchaseInvoiceRepository,
  type CreatePurchaseInvoiceLine,
} from "./purchase-invoice.repository.js";

const gate = integrationDatabaseGate(process.env);
const D = (value: string | number) => new Prisma.Decimal(value);

/**
 * CORRECTING A RECORDED INVOICE'S LINES ON A REAL DATABASE (2026-12-10, Luca's half-recorded invoice). The invoices are recorded through the same repository the recording endpoint
 * uses, with some lines linked to a product and some not; the correction links them later and changes quantities, and the cancel has to take every part back.
 */
describe(
  "correcting a recorded purchase invoice's lines",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = randomUUID().slice(0, 8);
    const repository = new PurchaseInvoiceRepository();
    const corrections = new PurchaseInvoiceCorrectionService();
    const cancels = new PurchaseInvoiceCancelService();
    let userId: string, supplierId: string, warehouseId: string;
    const productIds: string[] = [];

    async function variant(
      label: string,
      catalogAuthority: "UNAS" | "ACROPORA",
    ) {
      const product = await prisma.product.create({
        data: { name: `CORR-${suffix} ${label}`, catalogAuthority },
      });
      productIds.push(product.id);
      return prisma.productVariant.create({
        data: { productId: product.id, sku: `CORR-${suffix}-${label}` },
      });
    }

    /** lines with a variant are linked (and received); lines without are recorded "not linked" with a name only */
    async function record(
      label: string,
      lines: Array<{
        variantId?: string;
        sku?: string;
        quantity: number;
        syncToUnas?: boolean;
      }>,
    ) {
      return repository.create({
        documentNumber: `CORR-${label}-${suffix}-${randomUUID().slice(0, 4)}`,
        supplierInvoiceNumber: `CORR-${label}-${suffix}`,
        source: "HU_MANUAL",
        supplierId,
        warehouseId,
        currency: "HUF",
        exchangeRate: null,
        invoiceDate: new Date("2026-12-10T00:00:00Z"),
        dueDate: null,
        isPaid: false,
        paidAt: null,
        vatRate: D(27),
        note: null,
        actorUserId: userId,
        lines: lines.map((line, index): CreatePurchaseInvoiceLine =>
          line.variantId
            ? {
                variantId: line.variantId,
                sku: line.sku ?? null,
                createLocalProduct: null,
                sourceDescription: null,
                orderedQuantity: D(line.quantity),
                actualQuantity: D(line.quantity),
                unit: "db",
                unitNet: D(1000),
                discountPercent: null,
                syncStatus: line.syncToUnas ? "PENDING" : "NOT_APPLICABLE",
                syncError: null,
                syncToUnas: line.syncToUnas ?? false,
              }
            : {
                variantId: null,
                sku: null,
                createLocalProduct: null,
                sourceDescription: `Nem kötött tétel ${index + 1}`,
                orderedQuantity: D(line.quantity),
                actualQuantity: D(line.quantity),
                unit: "db",
                unitNet: D(1000),
                discountPercent: null,
                syncStatus: "NOT_LINKED",
                syncError: null,
                syncToUnas: false,
              },
        ),
      });
    }

    const detail = (id: string) =>
      prisma.purchaseInvoice.findUniqueOrThrow({
        where: { id },
        include: { lines: { orderBy: { id: "asc" } } },
      });
    const stockOf = async (variantId: string) =>
      (
        await prisma.stockItem.findFirst({
          where: { variantId, warehouseId, locationId: null, lotId: null },
        })
      )?.onHand.toString() ?? "none";
    const correct = async (
      invoiceId: string,
      lines: Array<{
        lineId: string;
        variantId?: string;
        actualQuantity?: number;
      }>,
    ) => {
      const invoice = await detail(invoiceId);
      return corrections.correct(
        invoiceId,
        { expectedUpdatedAt: invoice.updatedAt.toISOString(), lines },
        userId,
      );
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      userId = (
        await prisma.user.create({
          data: {
            email: `corr-${suffix}@example.test`,
            displayName: "Correction test",
            role: "ADMIN",
          },
        })
      ).id;
      supplierId = (
        await prisma.supplier.create({
          data: { code: `CORR-${suffix}`, name: "Javító beszállító" },
        })
      ).id;
      warehouseId = (
        await prisma.warehouse.create({
          data: { code: `CORR-${suffix}`, name: "Javító raktár" },
        })
      ).id;
    });

    it("an unlinked line is linked later: the whole quantity is received, the line and the price follow", async () => {
      const v = await variant("link", "ACROPORA");
      const invoice = await record("link", [{ quantity: 15 }]);
      assert.equal(
        await stockOf(v.id),
        "none",
        "NOTHING-RECEIVED-AT-RECORDING",
      );
      const [line] = (await detail(invoice.id)).lines;
      await correct(invoice.id, [{ lineId: line!.id, variantId: v.id }]);
      const after = (await detail(invoice.id)).lines[0]!;
      assert.deepEqual(
        [await stockOf(v.id), after.variantId, after.syncStatus],
        ["15", v.id, "NOT_APPLICABLE"],
        "LINKED-AND-RECEIVED",
      );
      const extension = await prisma.productExtension.findUniqueOrThrow({
        where: { variantId: v.id },
      });
      assert.deepEqual(
        [
          extension.lastPurchaseNetPrice?.toString(),
          extension.preferredSupplierId,
        ],
        ["1000", supplierId],
        "PRICE-AND-SUPPLIER",
      );
      const movements = await prisma.stockMovement.findMany({
        where: {
          referenceType: "PurchaseInvoiceCorrection",
          referenceId: invoice.id,
        },
      });
      assert.deepEqual(
        movements.map((m) => [m.type, m.status]),
        [["PURCHASE_RECEIPT", "POSTED"]],
      );
    });

    it("a quantity correction moves only the difference: more is a receipt, less a take-out", async () => {
      const v = await variant("qty", "ACROPORA");
      const invoice = await record("qty", [
        { variantId: v.id, sku: v.sku, quantity: 10 },
      ]);
      const lineId = (await detail(invoice.id)).lines[0]!.id;
      await correct(invoice.id, [{ lineId, actualQuantity: 13 }]);
      assert.equal(await stockOf(v.id), "13", "MORE");
      await correct(invoice.id, [{ lineId, actualQuantity: 4 }]);
      assert.equal(await stockOf(v.id), "4", "LESS");
      assert.equal(
        (await detail(invoice.id)).lines[0]!.actualQuantity.toString(),
        "4",
      );
      const types = (
        await prisma.stockMovement.findMany({
          where: {
            referenceType: "PurchaseInvoiceCorrection",
            referenceId: invoice.id,
          },
          orderBy: { createdAt: "asc" },
        })
      ).map((m) => m.type);
      assert.deepEqual(types, ["PURCHASE_RECEIPT", "RETURN_OUT"]);
    });

    it("the cancel takes the recording AND the corrections back: the net", async () => {
      const a = await variant("cancel-a", "ACROPORA");
      const b = await variant("cancel-b", "ACROPORA");
      const invoice = await record("cancel", [
        { variantId: a.id, sku: a.sku, quantity: 6 },
        { quantity: 9 },
      ]);
      const lines = (await detail(invoice.id)).lines;
      const unlinked = lines.find((l) => !l.variantId)!;
      const linked = lines.find((l) => l.variantId)!;
      await correct(invoice.id, [
        { lineId: unlinked.id, variantId: b.id },
        { lineId: linked.id, actualQuantity: 4 },
      ]);
      assert.deepEqual(
        [await stockOf(a.id), await stockOf(b.id)],
        ["4", "9"],
        "BEFORE-CANCEL",
      );
      await cancels.cancel(invoice.id, "Rossz számla", userId);
      assert.deepEqual(
        [await stockOf(a.id), await stockOf(b.id)],
        ["0", "0"],
        "NET-TAKEN-BACK",
      );
      const after = await prisma.stockMovement.findMany({
        where: { referenceId: invoice.id },
        orderBy: { createdAt: "asc" },
      });
      assert.deepEqual(
        after.map((m) => [m.type, m.status]).sort(),
        [
          // the cancel's take-out is the receipt's mirror (task os-beszerzes-sztorno-mozgastipus)
          ["RETURN_OUT", "POSTED"],
          ["PURCHASE_RECEIPT", "REVERSED"],
          ["PURCHASE_RECEIPT", "REVERSED"],
          ["RETURN_OUT", "REVERSED"],
        ].sort(),
      );
    });

    it("an invoice whose lines were ALL unlinked at the recording can be cancelled after a late link", async () => {
      const v = await variant("allunlinked", "ACROPORA");
      const invoice = await record("allunlinked", [{ quantity: 5 }]);
      const lineId = (await detail(invoice.id)).lines[0]!.id;
      await correct(invoice.id, [{ lineId, variantId: v.id }]);
      assert.equal(await stockOf(v.id), "5");
      await cancels.cancel(invoice.id, "Mégsem kell", userId);
      assert.deepEqual(
        [await stockOf(v.id), (await detail(invoice.id)).status],
        ["0", "CANCELLED"],
      );
    });

    it("refused: a stale editor, a cancelled invoice, a swapped product, a reserved line; nothing moves", async () => {
      const v = await variant("refuse", "ACROPORA");
      const other = await variant("refuse-other", "ACROPORA");
      const invoice = await record("refuse", [
        { variantId: v.id, sku: v.sku, quantity: 3 },
      ]);
      const lineId = (await detail(invoice.id)).lines[0]!.id;
      // an editor that saw an older state
      await assert.rejects(
        corrections.correct(
          invoice.id,
          {
            expectedUpdatedAt: new Date(0).toISOString(),
            lines: [{ lineId, actualQuantity: 5 }],
          },
          userId,
        ),
        /STALE|megváltozott|frissít/i,
        "STALE-WRITE",
      );
      // a product swap on a linked line
      await assert.rejects(
        correct(invoice.id, [{ lineId, variantId: other.id }]),
        /már termékhez kötött/,
        "NO-SWAP",
      );
      assert.equal(await stockOf(v.id), "3");
      // a cancelled invoice
      await cancels.cancel(invoice.id, "Mégsem", userId);
      await assert.rejects(
        correct(invoice.id, [{ lineId, actualQuantity: 9 }]),
        /Visszavont számla nem javítható/,
        "CANCELLED",
      );
      assert.equal(await stockOf(v.id), "0");
    });

    it("a UNAS product's late link: the shop's newest push is the new absolute", async () => {
      const v = await variant("unas", "UNAS");
      await prisma.stockItem.create({
        data: { variantId: v.id, warehouseId, onHand: D(10) },
      });
      const invoice = await record("unas", [{ quantity: 4 }]);
      const lineId = (await detail(invoice.id)).lines[0]!.id;
      await correct(invoice.id, [{ lineId, variantId: v.id }]);
      assert.equal(await stockOf(v.id), "14");
      assert.equal((await detail(invoice.id)).lines[0]!.syncStatus, "PENDING");
      const rows = await prisma.unasStockSyncOutbox.findMany({
        where: { variantId: v.id, warehouseId },
        orderBy: { sequence: "asc" },
      });
      assert.equal(
        rows.at(-1)?.targetOnHand.toString(),
        "14",
        "NEWEST-PUSH-IS-THE-NEW-ABSOLUTE",
      );
      assert.equal(rows.at(-1)?.status, "PENDING");
    });

    after(async () => {
      if (gate.mode !== "run") return;
      const invoiceIds = (
        await prisma.purchaseInvoice.findMany({
          where: { supplierId },
          select: { id: true },
        })
      ).map((row) => row.id);
      const variantIds = (
        await prisma.productVariant.findMany({
          where: { productId: { in: productIds } },
          select: { id: true },
        })
      ).map((row) => row.id);
      const movementIds = (
        await prisma.stockMovement.findMany({
          where: { referenceId: { in: invoiceIds } },
          select: { id: true },
        })
      ).map((row) => row.id);
      await prisma.unasStockSyncOutbox.deleteMany({
        where: { variantId: { in: variantIds } },
      });
      await prisma.stockMovementLine.deleteMany({
        where: { movementId: { in: movementIds } },
      });
      await prisma.stockMovement.deleteMany({
        where: { id: { in: movementIds } },
      });
      await prisma.productExtension.deleteMany({
        where: { variantId: { in: variantIds } },
      });
      await prisma.purchaseInvoiceLine.deleteMany({
        where: { purchaseInvoiceId: { in: invoiceIds } },
      });
      await prisma.purchaseInvoice.deleteMany({ where: { supplierId } });
      await prisma.stockItem.deleteMany({ where: { warehouseId } });
      await prisma.productVariant.deleteMany({
        where: { id: { in: variantIds } },
      });
      await prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await prisma.auditLog.deleteMany({ where: { userId } });
      await prisma.warehouse.deleteMany({ where: { id: warehouseId } });
      await prisma.supplier.deleteMany({ where: { id: supplierId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    });
  },
);
