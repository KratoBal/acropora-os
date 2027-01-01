import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { ConflictException } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import {
  postInventoryMovement,
  type InventoryMovementDatabase,
} from "../common/inventory-movement-writer.js";
import { InventoryCountRepository } from "../inventory/inventory-count.repository.js";
import { StockReconciliationRepository } from "../inventory/stock-reconciliation.repository.js";
import { CANCEL_QUESTION_CODE } from "./cancel-after-count.js";
import { PurchaseInvoiceCancelService } from "./purchase-invoice-cancel.service.js";
import { PurchaseInvoiceCorrectionService } from "./purchase-invoice-correction.service.js";
import { ProjectReservationService } from "./project-reservation.service.js";
import {
  PurchaseInvoiceRepository,
  type CreatePurchaseInvoiceLine,
} from "./purchase-invoice.repository.js";

const gate = integrationDatabaseGate(process.env);
const D = (value: string | number) => new Prisma.Decimal(value);

/**
 * THE CANCELLATION ON A REAL DATABASE (Balázs „A 1”, acrobot 28092). The
 * invoices are recorded through the same repository the recording endpoint
 * uses, so the receipt, its key, the reservations and the outbox rows are the
 * real ones the cancellation has to undo.
 */
describe(
  "cancelling a recorded purchase invoice",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = randomUUID().slice(0, 8);
    const repository = new PurchaseInvoiceRepository();
    const cancels = new PurchaseInvoiceCancelService();
    let userId: string, supplierId: string, warehouseId: string;
    let projectId: string;
    const productIds: string[] = [];

    async function variant(
      label: string,
      catalogAuthority: "UNAS" | "ACROPORA",
    ) {
      const product = await prisma.product.create({
        data: { name: `CANCEL-${suffix} ${label}`, catalogAuthority },
      });
      productIds.push(product.id);
      return prisma.productVariant.create({
        data: { productId: product.id, sku: `CANCEL-${suffix}-${label}` },
      });
    }

    async function record(
      label: string,
      lines: Array<{
        variantId: string;
        sku: string;
        quantity: number;
        syncToUnas?: boolean;
        reserve?: number;
      }>,
      extra: {
        isPaid?: boolean;
        number?: string;
        navIncomingInvoiceId?: string;
        expectedArrivalId?: string;
      } = {},
    ) {
      return repository.create({
        documentNumber: `CANCEL-${label}-${suffix}-${randomUUID().slice(0, 4)}`,
        supplierInvoiceNumber: extra.number ?? `CANCEL-${label}-${suffix}`,
        source: "HU_MANUAL",
        supplierId,
        warehouseId,
        currency: "HUF",
        exchangeRate: null,
        invoiceDate: new Date("2026-10-08T00:00:00Z"),
        dueDate: null,
        isPaid: extra.isPaid ?? false,
        paidAt: extra.isPaid ? new Date() : null,
        vatRate: D(27),
        note: null,
        navIncomingInvoiceId: extra.navIncomingInvoiceId,
        expectedArrivalId: extra.expectedArrivalId,
        // the recording's own question after a count is another spec's (`arrival-after-count`)
        arrivedAfterCount: true,
        actorUserId: userId,
        lines: lines.map((line): CreatePurchaseInvoiceLine => ({
          variantId: line.variantId,
          sku: line.sku,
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
          ...(line.reserve
            ? {
                projectAllocations: [{ projectId, quantity: D(line.reserve) }],
              }
            : {}),
        })),
      });
    }

    const stock = (variantId: string) =>
      prisma.stockItem.findFirstOrThrow({
        where: { variantId, warehouseId, locationId: null, lotId: null },
      });
    const status = async (id: string) =>
      (await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id } }))
        .status;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      userId = (
        await prisma.user.create({
          data: {
            email: `cancel-${suffix}@example.test`,
            displayName: "Cancel test",
            role: "ADMIN",
          },
        })
      ).id;
      supplierId = (
        await prisma.supplier.create({
          data: { code: `CANCEL-${suffix}`, name: "Sztornó beszállító" },
        })
      ).id;
      warehouseId = (
        await prisma.warehouse.create({
          data: { code: `CANCEL-${suffix}`, name: "Sztornó raktár" },
        })
      ).id;
      projectId = (
        await prisma.project.create({
          data: { projectNumber: `CANCEL-${suffix}`, name: "Sztornó projekt" },
        })
      ).id;
    });

    it("the stock goes back out, the reservation is released, and the receipt is reversed", async () => {
      const v = await variant("undo", "ACROPORA");
      const invoice = await record("undo", [
        { variantId: v.id, sku: v.sku, quantity: 3, reserve: 1 },
      ]);
      await cancels.cancel(invoice.id, "Rossz szállítóra rögzítve", userId);
      const item = await stock(v.id);
      const reservation =
        await prisma.projectInventoryReservation.findFirstOrThrow({
          where: { variantId: v.id },
        });
      assert.deepEqual(
        [
          item.onHand.toString(),
          item.reserved.toString(),
          reservation.status,
          await status(invoice.id),
        ],
        ["0", "0", "RELEASED", "CANCELLED"],
        "CANCEL-UNDONE",
      );
      const movements = await prisma.stockMovement.findMany({
        where: { referenceType: "PurchaseInvoice", referenceId: invoice.id },
        orderBy: { createdAt: "asc" },
      });
      assert.deepEqual(
        movements.map((m) => [m.type, m.status]),
        [
          ["PURCHASE_RECEIPT", "REVERSED"],
          // the receipt's mirror, so the ledger reads its sign (task os-beszerzes-sztorno-mozgastipus)
          ["RETURN_OUT", "POSTED"],
        ],
      );
      const saved = await prisma.purchaseInvoice.findUniqueOrThrow({
        where: { id: invoice.id },
      });
      assert.equal(saved.cancelReason, "Rossz szállítóra rögzítve");
      assert.equal(saved.cancelledById, userId);
    });

    /*
      THE LEDGER STAYS PROVABLE AFTER A CANCEL (task os-beszerzes-sztorno-mozgastipus; murena 60c1aa6b, measured on stage 2026-12-10: after a
      cancel the product was INVALID_LEDGER_DATA). Read through the real reconciliation query, so the movement's key is selected for real.
      RED WHEN: the cancel writes a sign-ambiguous type; an old cancel's ADJUSTMENT under its key is not recognised (the query or the
      classifier); any other ADJUSTMENT becomes provable.
    */
    it("after a cancel, and after an old cancel written as an ADJUSTMENT, the product's ledger is provable; another ADJUSTMENT is not", async () => {
      const reconcile = async (variantId: string) =>
        new StockReconciliationRepository().reconcileByStockItemId(
          (await stock(variantId)).id,
        );

      const fresh = await variant("ledger-new", "ACROPORA");
      const invoice = await record("ledger-new", [
        { variantId: fresh.id, sku: fresh.sku, quantity: 3 },
      ]);
      await cancels.cancel(invoice.id, "Főkönyv-próba", userId);
      const afterCancel = await reconcile(fresh.id);
      assert.deepEqual(
        [
          afterCancel?.ledgerProvable,
          afterCancel?.ledgerExpectedOnHand,
          afterCancel?.status,
        ],
        [true, "0", "CONSISTENT"],
        "NEW-CANCEL-PROVABLE",
      );

      // the shape a cancel wrote before this change: the receipt, then an ADJUSTMENT taking it back under the cancel's key
      // keyPrefix + the invoice's id is the key; the movement references the invoice, as an old cancel did (and the cleanup finds it)
      const oldStyle = async (label: string, keyPrefix: string) => {
        const v = await variant(label, "ACROPORA");
        const recorded = await record(label, [
          { variantId: v.id, sku: v.sku, quantity: 2 },
        ]);
        await prisma.$transaction((tx) =>
          postInventoryMovement(tx as unknown as InventoryMovementDatabase, {
            idempotencyKey: `${keyPrefix}${recorded.id}`,
            movementNumber: `BESZSTORNO-${label}-${suffix}`,
            type: "ADJUSTMENT",
            warehouseId,
            referenceType: "PurchaseInvoice",
            referenceId: recorded.id,
            performedById: userId,
            occurredAt: new Date(),
            note: "régi alakú sztornó",
            sourceProcess: "PURCHASE_INVOICE",
            lines: [
              {
                variantId: v.id,
                sku: v.sku,
                quantityDelta: D(-2),
                unit: "db",
                syncToUnas: false,
              },
            ],
          }),
        );
        // a row written before the signed quantity (stock-take review point 17): the writer fills it now, an old row has it null
        await prisma.stockMovementLine.updateMany({
          where: { movement: { idempotencyKey: `${keyPrefix}${recorded.id}` } },
          data: { signedQuantity: null },
        });
        return reconcile(v.id);
      };
      const old = await oldStyle("ledger-old", "PURCHASE_INVOICE_CANCEL:");
      assert.deepEqual(
        [old?.ledgerProvable, old?.ledgerExpectedOnHand, old?.status],
        [true, "0", "CONSISTENT"],
        "OLD-CANCEL-PROVABLE",
      );
      const other = await oldStyle("ledger-other", "INVENTORY_COUNT:");
      assert.deepEqual(
        [other?.ledgerProvable, other?.status],
        [false, "INVALID_LEDGER_DATA"],
        "OTHER-ADJUSTMENT-STAYS-AMBIGUOUS",
      );
    });

    it("the cancelled invoice's number can be recorded again, and its stock arrives", async () => {
      const v = await variant("again", "ACROPORA");
      const number = `CANCEL-again-${suffix}`;
      const first = await record("again", [
        { variantId: v.id, sku: v.sku, quantity: 2 },
      ]);
      await cancels.cancel(first.id, "Újra rögzítem", userId);
      // both ways this can fail carry the trace: the number refused, or the
      // receipt found "already posted" and the stock never arriving
      const second = await record(
        "again2",
        [{ variantId: v.id, sku: v.sku, quantity: 2 }],
        { number },
      ).catch((error: unknown) => error);
      assert.ok(
        !(second instanceof Error),
        `NUMBER-REUSABLE: ${String(second)}`,
      );
      assert.equal(
        (await stock(v.id)).onHand.toString(),
        "2",
        "NUMBER-REUSABLE",
      );
    });

    it("a cancel and a release by hand at once take the hold down once", async () => {
      const v = await variant("race", "ACROPORA");
      const invoice = await record("race", [
        { variantId: v.id, sku: v.sku, quantity: 3, reserve: 2 },
      ]);
      const hold = await prisma.projectInventoryReservation.findFirstOrThrow({
        where: { variantId: v.id },
      });
      const outcomes = await Promise.all([
        new ProjectReservationService()
          .release(projectId, hold.id, userId)
          .then(
            () => "released",
            (e: unknown) => String(e),
          ),
        cancels.cancel(invoice.id, "Verseny", userId).then(
          () => "cancelled",
          (e: unknown) => String(e),
        ),
      ]);
      const item = await stock(v.id);
      assert.equal(
        item.reserved.toString(),
        "0",
        `RACE-RESERVED-ONCE: ${outcomes.join(" | ")}`,
      );
    });

    it("a paid invoice is refused, and stays recorded", async () => {
      const v = await variant("paid", "ACROPORA");
      const invoice = await record(
        "paid",
        [{ variantId: v.id, sku: v.sku, quantity: 1 }],
        { isPaid: true },
      );
      await assert.rejects(
        cancels.cancel(invoice.id, "Fizetve volt", userId),
        /Kifizetett számla nem sztornózható/,
        "PAID-409",
      );
      assert.equal(await status(invoice.id), "POSTED");
    });

    it("an invoice whose stock is already partly gone is refused, and nothing moves", async () => {
      const v = await variant("short", "ACROPORA");
      const invoice = await record("short", [
        { variantId: v.id, sku: v.sku, quantity: 3 },
      ]);
      // two of the three were sold since
      await prisma.stockItem.updateMany({
        where: { variantId: v.id, warehouseId },
        data: { onHand: D(1) },
      });
      await assert.rejects(
        cancels.cancel(invoice.id, "Késő", userId),
        /készlete már kevesebb/,
        "STOCK-SHORT-409",
      );
      assert.deepEqual(
        [(await stock(v.id)).onHand.toString(), await status(invoice.id)],
        ["1", "POSTED"],
      );
    });

    it("stock another project holds stays held: the cancel is refused", async () => {
      const v = await variant("others", "ACROPORA");
      const invoice = await record("others", [
        { variantId: v.id, sku: v.sku, quantity: 5, reserve: 2 },
      ]);
      // 10 on hand: 2 ours, 7 another project's; only 3 can go out of 5
      await prisma.stockItem.updateMany({
        where: { variantId: v.id, warehouseId },
        data: { onHand: D(10), reserved: D(9) },
      });
      await assert.rejects(
        cancels.cancel(invoice.id, "Más projekt fogja", userId),
        /más foglalás köt le/,
        "OTHER-RESERVED-409",
      );
      assert.equal(await status(invoice.id), "POSTED");
    });

    it("the receipt's own key is freed, even when it differs from today's number", async () => {
      const v = await variant("legacy", "ACROPORA");
      const first = await record("legacy", [
        { variantId: v.id, sku: v.sku, quantity: 2 },
      ]);
      // renamed before renames moved the key: the receipt keeps the old one
      await prisma.purchaseInvoice.update({
        where: { id: first.id },
        data: { supplierInvoiceNumber: `CANCEL-legacy-renamed-${suffix}` },
      });
      await cancels.cancel(first.id, "Régi átnevezés", userId);
      const again = await record(
        "legacy2",
        [{ variantId: v.id, sku: v.sku, quantity: 2 }],
        { number: `CANCEL-legacy-${suffix}` },
      ).catch((error: unknown) => error);
      assert.ok(
        !(again instanceof Error),
        `OLD-KEY-FROM-RECEIPT: ${String(again)}`,
      );
      assert.equal(
        (await stock(v.id)).onHand.toString(),
        "2",
        "OLD-KEY-FROM-RECEIPT",
      );
    });

    it("two recorded invoices still cannot share a number (the partial index is there)", async () => {
      const number = `CANCEL-twice-${suffix}`;
      const base = {
        supplierInvoiceNumber: number,
        source: "HU_MANUAL" as const,
        supplierId,
        warehouseId,
        invoiceDate: new Date("2026-10-08T00:00:00Z"),
      };
      await prisma.purchaseInvoice.create({
        data: { ...base, documentNumber: `CANCEL-twice-a-${suffix}` },
      });
      await assert.rejects(
        prisma.purchaseInvoice.create({
          data: { ...base, documentNumber: `CANCEL-twice-b-${suffix}` },
        }),
        (error: unknown) =>
          typeof error === "object" &&
          error !== null &&
          (error as { code?: string }).code === "P2002",
        "INDEX-STILL-UNIQUE",
      );
    });

    it("an invoice with a consumed project reservation is refused", async () => {
      const v = await variant("consumed", "ACROPORA");
      const invoice = await record("consumed", [
        { variantId: v.id, sku: v.sku, quantity: 2, reserve: 1 },
      ]);
      await prisma.projectInventoryReservation.updateMany({
        where: { variantId: v.id },
        data: { status: "CONSUMED", consumedAt: new Date() },
      });
      await assert.rejects(
        cancels.cancel(invoice.id, "Már beépült", userId),
        /már felhasználták/,
        "CONSUMED-409",
      );
      assert.equal(await status(invoice.id), "POSTED");
    });

    it("a UNAS product's shop stock goes back to what it was before the receipt", async () => {
      const v = await variant("unas", "UNAS");
      // a known baseline, so the outbox publishes a real absolute
      await prisma.stockItem.create({
        data: { variantId: v.id, warehouseId, onHand: D(10) },
      });
      const invoice = await record("unas", [
        { variantId: v.id, sku: v.sku, quantity: 3, syncToUnas: true },
      ]);
      await cancels.cancel(invoice.id, "UNAS-os termék", userId);
      const row = await prisma.unasStockSyncOutbox.findFirst({
        where: {
          idempotencyKey: `PURCHASE_INVOICE_CANCEL:${invoice.id}:${v.id}`,
        },
      });
      assert.equal(row?.targetOnHand.toString(), "10", "UNAS-TARGET");
    });

    it("the NAV row and the expected arrival can be recorded again", async () => {
      const v = await variant("links", "ACROPORA");
      const nav = await prisma.navIncomingInvoice.create({
        data: {
          navInvoiceNumber: `CANCEL-NAV-${suffix}`,
          supplierTaxNumber: "99999996-2-42",
          supplierName: "Sztornó beszállító",
          invoiceIssueDate: new Date("2026-10-08T00:00:00Z"),
          insDate: new Date("2026-10-08T08:00:00Z"),
          status: "DATA_FETCHED",
          parsedData: { lines: [] },
        },
      });
      const arrival = await prisma.expectedArrival.create({
        data: {
          supplierKey: `CANCEL-${suffix}`,
          arrivalKey: `CANCEL-${suffix}`,
          supplierName: "Sztornó beszállító",
        },
      });
      const invoice = await record(
        "links",
        [{ variantId: v.id, sku: v.sku, quantity: 1 }],
        { navIncomingInvoiceId: nav.id, expectedArrivalId: arrival.id },
      );
      await cancels.cancel(invoice.id, "Rossz NAV-sor", userId);
      const navAfter = await prisma.navIncomingInvoice.findUniqueOrThrow({
        where: { id: nav.id },
      });
      const arrivalAfter = await prisma.expectedArrival.findUniqueOrThrow({
        where: { id: arrival.id },
      });
      assert.deepEqual(
        [
          navAfter.status,
          navAfter.purchaseInvoiceId,
          arrivalAfter.status,
          arrivalAfter.purchaseInvoiceId,
        ],
        ["DATA_FETCHED", null, "OPEN", null],
        "LINKS-REOPENED",
      );
    });

    /** A count of these products only, closed through the real close: the stock becomes the counted number; `null` is a line left empty. */
    async function closedCount(counted: Record<string, number | null>) {
      const count = await prisma.inventoryCount.create({
        data: {
          countNumber: `CANCEL-${suffix}-${randomUUID().slice(0, 8)}`,
          warehouseId,
          status: "UPLOADED",
          lines: {
            create: Object.entries(counted).map(([variantId, quantity]) => ({
              variantId,
              expectedQty: D(0),
              countedQty: quantity === null ? null : D(quantity),
            })),
          },
        },
      });
      await new InventoryCountRepository().applyCorrection(count.id, userId);
    }

    const asksAboutTheCount = (cancel: Promise<void>, name: RegExp) =>
      assert.rejects(cancel, (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as { code: string; message: string };
        assert.equal(body.code, CANCEL_QUESTION_CODE);
        assert.match(body.message, name);
        return true;
      });

    it("goods counted after the receipt are asked about, and stay as counted when they did not leave", async () => {
      const counted = await variant("counted", "ACROPORA");
      const uncounted = await variant("uncounted", "ACROPORA");
      // an earlier count is not the one that matters: the last is
      await closedCount({ [counted.id]: 1 });
      const invoice = await record("count-stay", [
        { variantId: counted.id, sku: counted.sku, quantity: 5, reserve: 1 },
        { variantId: uncounted.id, sku: uncounted.sku, quantity: 2 },
      ]);
      // 4 of the 5 were on the shelf: fewer than arrived, so the old rule would even refuse
      await closedCount({ [counted.id]: 4, [uncounted.id]: null });

      await asksAboutTheCount(
        cancels.cancel(invoice.id, "Rossz számla", userId),
        /1 termékének készletét.*: CANCEL-\w+ counted\./,
      );
      assert.deepEqual(
        [
          await status(invoice.id),
          (await stock(counted.id)).onHand.toString(),
          (await stock(uncounted.id)).onHand.toString(),
        ],
        ["POSTED", "4", "2"],
        "ASKED-NOTHING-MOVED",
      );

      await cancels.cancel(invoice.id, "Rossz számla", userId, false);
      const item = await stock(counted.id);
      assert.deepEqual(
        [
          await status(invoice.id),
          item.onHand.toString(),
          item.reserved.toString(),
          (await stock(uncounted.id)).onHand.toString(),
        ],
        ["CANCELLED", "4", "0", "0"],
        "COUNTED-STAYS",
      );
      const reconciled =
        await new StockReconciliationRepository().reconcileByStockItemId(
          item.id,
        );
      assert.equal(reconciled?.ledgerExpectedOnHand?.toString(), "4");
      const log = await prisma.auditLog.findFirstOrThrow({
        where: {
          entityId: invoice.id,
          action: "purchase_invoice.cancelled",
        },
      });
      const metadata = log.metadata as {
        countedGoodsLeft?: boolean;
        countedProducts?: string[];
      };
      assert.deepEqual(
        [metadata.countedGoodsLeft, metadata.countedProducts],
        [false, [counted.id]],
      );
    });

    it("counted goods that left the shop since go out, and cannot take more than there is", async () => {
      const v = await variant("count-left", "ACROPORA");
      const invoice = await record("count-left", [
        { variantId: v.id, sku: v.sku, quantity: 3 },
      ]);
      await closedCount({ [v.id]: 3 });
      await cancels.cancel(invoice.id, "Visszaküldtük", userId, true);
      assert.equal((await stock(v.id)).onHand.toString(), "0");

      const few = await variant("count-few", "ACROPORA");
      const second = await record("count-few", [
        { variantId: few.id, sku: few.sku, quantity: 3 },
      ]);
      await closedCount({ [few.id]: 2 });
      await assert.rejects(
        cancels.cancel(second.id, "Visszaküldtük", userId, true),
        /készlete már kevesebb/,
      );
      assert.equal((await stock(few.id)).onHand.toString(), "2");
    });

    it("a quantity taken out by a correction after the count is not put back when the goods stay", async () => {
      const v = await variant("count-less", "ACROPORA");
      const invoice = await record("count-less", [
        { variantId: v.id, sku: v.sku, quantity: 5 },
      ]);
      await closedCount({ [v.id]: 5 });
      const detail = await prisma.purchaseInvoice.findUniqueOrThrow({
        where: { id: invoice.id },
        select: { updatedAt: true, lines: { select: { id: true } } },
      });
      await new PurchaseInvoiceCorrectionService().correct(
        invoice.id,
        {
          expectedUpdatedAt: detail.updatedAt.toISOString(),
          lines: [{ lineId: detail.lines[0]!.id, actualQuantity: 3 }],
          arrivedAfterCount: true,
        },
        userId,
      );
      assert.equal((await stock(v.id)).onHand.toString(), "3");
      await cancels.cancel(invoice.id, "Rossz számla", userId, false);
      assert.deepEqual(
        [await status(invoice.id), (await stock(v.id)).onHand.toString()],
        ["CANCELLED", "3"],
      );
    });

    it("goods booked in after the count, and a count of another product, ask nothing", async () => {
      const v = await variant("count-before", "ACROPORA");
      const other = await variant("count-other", "ACROPORA");
      await closedCount({ [v.id]: 1, [other.id]: 7 });
      const invoice = await record("count-before", [
        { variantId: v.id, sku: v.sku, quantity: 3 },
      ]);
      await closedCount({ [other.id]: 6 });
      await cancels.cancel(invoice.id, "Rossz számla", userId);
      assert.equal((await stock(v.id)).onHand.toString(), "1");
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
          where: {
            OR: [
              { referenceId: { in: invoiceIds } },
              // the counts' own movements
              { performedById: userId, type: "ADJUSTMENT" },
            ],
          },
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
      const reservationIds = (
        await prisma.projectInventoryReservation.findMany({
          where: { projectId },
          select: { id: true },
        })
      ).map((row) => row.id);
      await prisma.domainEvent.deleteMany({
        where: { aggregateId: { in: reservationIds } },
      });
      await prisma.projectInventoryReservation.deleteMany({
        where: { projectId },
      });
      await prisma.navIncomingInvoice.deleteMany({
        where: { supplierTaxNumber: "99999996-2-42" },
      });
      await prisma.expectedArrival.deleteMany({
        where: { supplierKey: `CANCEL-${suffix}` },
      });
      await prisma.productExtension.deleteMany({
        where: { variantId: { in: variantIds } },
      });
      await prisma.purchaseInvoiceLine.deleteMany({
        where: { purchaseInvoiceId: { in: invoiceIds } },
      });
      await prisma.purchaseInvoice.deleteMany({ where: { supplierId } });
      await prisma.inventoryCount.deleteMany({ where: { warehouseId } });
      await prisma.stockItem.deleteMany({ where: { warehouseId } });
      await prisma.productVariant.deleteMany({
        where: { id: { in: variantIds } },
      });
      await prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await prisma.project.deleteMany({ where: { id: projectId } });
      await prisma.auditLog.deleteMany({ where: { userId } });
      await prisma.warehouse.deleteMany({ where: { id: warehouseId } });
      await prisma.supplier.deleteMany({ where: { id: supplierId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    });
  },
);
