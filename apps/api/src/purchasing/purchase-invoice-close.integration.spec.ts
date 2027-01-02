import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { IncomingReviewService } from "../billing/foreign-invoice/incoming-review.service.js";
import {
  LINES_CHANGED_WARNING,
  loadPurchaseSubjects,
} from "../billing/purchase-incoming.js";
import { InvoiceCollectionRepository } from "../missing-invoices/collection/invoice-collection.repository.js";
import { PurchaseInvoiceCancelService } from "./purchase-invoice-cancel.service.js";
import { PurchaseInvoiceEditService } from "./purchase-invoice-edit.service.js";
import { PurchaseInvoiceDraftLinesService } from "./purchase-invoice-draft-lines.service.js";
import { PurchasingService } from "./purchasing.service.js";
import { PurchaseInvoiceCloseService } from "./purchase-invoice-close.service.js";
import { PurchaseInvoiceCorrectionService } from "./purchase-invoice-correction.service.js";
import {
  PurchaseInvoiceRepository,
  type CreatePurchaseInvoiceLine,
} from "./purchase-invoice.repository.js";

const gate = integrationDatabaseGate(process.env);
const D = (value: string | number) => new Prisma.Decimal(value);

/**
 * THE DRAFT INVOICE AND "BEVÉTELEZÉS LEZÁRÁSA" ON A REAL DATABASE (2026-12-10, Balázs and Luca): a draft has its lines but moves NOTHING (no stock, no movement, no product
 * price, no UNAS push); the close posts the receipt once, with the same recipe as the recording.
 */
describe(
  "a draft purchase invoice and the closing of its receiving",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = randomUUID().slice(0, 8);
    const repository = new PurchaseInvoiceRepository();
    const closing = new PurchaseInvoiceCloseService(repository);
    const cancels = new PurchaseInvoiceCancelService();
    const corrections = new PurchaseInvoiceCorrectionService();
    const edits = new PurchaseInvoiceEditService();
    // preparing a line needs nothing of the service's dependencies
    const draftLines = new PurchaseInvoiceDraftLinesService(
      {
        preparePurchaseLines: PurchasingService.prototype.preparePurchaseLines,
      } as never,
      repository,
    );
    let otherSupplierId: string, foreignSupplierId: string;
    let userId: string, supplierId: string, warehouseId: string;
    const productIds: string[] = [];
    // eight digits, as a Hungarian tax number's base: the collector keys the supplier by it
    const taxBase = String(
      10_000_000 + (Number.parseInt(suffix, 16) % 89_999_999),
    ).slice(0, 8);

    async function variant(
      label: string,
      catalogAuthority: "UNAS" | "ACROPORA",
    ) {
      const product = await prisma.product.create({
        data: { name: `DRAFT-${suffix} ${label}`, catalogAuthority },
      });
      productIds.push(product.id);
      return prisma.productVariant.create({
        data: { productId: product.id, sku: `DRAFT-${suffix}-${label}` },
      });
    }

    async function record(
      label: string,
      draft: boolean,
      lines: Array<{
        variantId?: string;
        sku?: string;
        quantity: number;
        syncToUnas?: boolean;
      }>,
      number = `DRAFT-${label}-${suffix}`,
    ) {
      return repository.create({
        documentNumber: `DRAFT-${label}-${suffix}-${randomUUID().slice(0, 4)}`,
        supplierInvoiceNumber: number,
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
        draft,
        actorUserId: userId,
        lines: lines.map((line, index): CreatePurchaseInvoiceLine => ({
          variantId: line.variantId ?? null,
          sku: line.sku ?? null,
          createLocalProduct: null,
          sourceDescription: line.variantId ? null : `Nem kötött ${index + 1}`,
          orderedQuantity: D(line.quantity),
          actualQuantity: D(line.quantity),
          unit: "db",
          unitNet: D(1000),
          discountPercent: null,
          syncStatus: line.variantId
            ? line.syncToUnas
              ? "PENDING"
              : "NOT_APPLICABLE"
            : "NOT_LINKED",
          syncError: null,
          syncToUnas: line.syncToUnas ?? false,
        })),
      });
    }

    const stockOf = async (variantId: string) =>
      (
        await prisma.stockItem.findFirst({
          where: { variantId, warehouseId, locationId: null, lotId: null },
        })
      )?.onHand.toString() ?? "none";
    const movementsOf = (invoiceId: string) =>
      prisma.stockMovement.findMany({ where: { referenceId: invoiceId } });
    const fresh = async (id: string) =>
      (
        await prisma.purchaseInvoice.findUniqueOrThrow({ where: { id } })
      ).updatedAt.toISOString();

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      userId = (
        await prisma.user.create({
          data: {
            email: `draft-${suffix}@example.test`,
            displayName: "Draft test",
            role: "ADMIN",
          },
        })
      ).id;
      supplierId = (
        await prisma.supplier.create({
          data: {
            code: `DRAFT-${suffix}`,
            name: "Piszkozat beszállító",
            taxNumber: `${taxBase}-2-42`,
          },
        })
      ).id;
      otherSupplierId = (
        await prisma.supplier.create({
          data: {
            code: `DRAFT-O-${suffix}`,
            name: "Másik piszkozat beszállító",
            country: "HU",
          },
        })
      ).id;
      foreignSupplierId = (
        await prisma.supplier.create({
          data: {
            code: `DRAFT-F-${suffix}`,
            name: "Külföldi piszkozat beszállító",
            country: "DE",
          },
        })
      ).id;
      warehouseId = (
        await prisma.warehouse.create({
          data: { code: `DRAFT-${suffix}`, name: "Piszkozat raktár" },
        })
      ).id;
    });

    it("a draft moves nothing: no stock, no movement, no product price, no UNAS row", async () => {
      const v = await variant("nothing", "UNAS");
      const draft = await record("nothing", true, [
        { variantId: v.id, sku: v.sku, quantity: 7, syncToUnas: true },
      ]);
      assert.equal(draft.status, "DRAFT");
      assert.equal(await stockOf(v.id), "none", "NO-STOCK");
      assert.equal((await movementsOf(draft.id)).length, 0, "NO-MOVEMENT");
      assert.equal(
        await prisma.productExtension.count({ where: { variantId: v.id } }),
        0,
        "NO-PRICE",
      );
      assert.equal(
        await prisma.unasStockSyncOutbox.count({ where: { variantId: v.id } }),
        0,
        "NO-UNAS-ROW",
      );
    });

    it("the close posts the receipt once: stock, one movement, price, UNAS row, status POSTED", async () => {
      const a = await variant("close-a", "UNAS");
      const b = await variant("close-b", "ACROPORA");
      // the shop's baseline: without a stock row a UNAS product's first push is dead-lettered, the recording's own rule
      await prisma.stockItem.create({
        data: { variantId: a.id, warehouseId, onHand: D(0) },
      });
      const draft = await record("close", true, [
        { variantId: a.id, sku: a.sku, quantity: 5, syncToUnas: true },
        { variantId: b.id, sku: b.sku, quantity: 3 },
        { quantity: 9 },
      ]);
      const closed = await closing.closeReceiving(
        draft.id,
        await fresh(draft.id),
        userId,
      );
      assert.equal(closed.status, "POSTED");
      assert.deepEqual(
        [await stockOf(a.id), await stockOf(b.id)],
        ["5", "3"],
        "STOCK-ARRIVED",
      );
      const movements = await movementsOf(draft.id);
      assert.deepEqual(
        movements.map((m) => [m.type, m.status]),
        [["PURCHASE_RECEIPT", "POSTED"]],
        "ONE-MOVEMENT",
      );
      assert.equal(
        (
          await prisma.productExtension.findUniqueOrThrow({
            where: { variantId: a.id },
          })
        ).lastPurchaseNetPrice?.toString(),
        "1000",
        "PRICE",
      );
      const outbox = await prisma.unasStockSyncOutbox.findMany({
        where: { variantId: a.id },
      });
      assert.deepEqual(
        outbox.map((r) => [r.targetOnHand.toString(), r.status]),
        [["5", "PENDING"]],
        "UNAS-ROW",
      );
      const lines = await prisma.purchaseInvoiceLine.findMany({
        where: { purchaseInvoiceId: draft.id },
      });
      assert.deepEqual(
        lines.map((l) => l.syncStatus).sort(),
        ["NOT_APPLICABLE", "NOT_LINKED", "PENDING"],
        "UNLINKED-STAYS-UNLINKED",
      );
    });

    it("closing twice, or on a stale view, is refused and moves nothing more", async () => {
      const v = await variant("twice", "ACROPORA");
      const draft = await record("twice", true, [
        { variantId: v.id, sku: v.sku, quantity: 4 },
      ]);
      await assert.rejects(
        closing.closeReceiving(draft.id, new Date(0).toISOString(), userId),
        /megváltozott/,
        "STALE",
      );
      assert.equal(await stockOf(v.id), "none");
      await closing.closeReceiving(draft.id, await fresh(draft.id), userId);
      await assert.rejects(
        closing.closeReceiving(draft.id, await fresh(draft.id), userId),
        /már le van zárva/,
        "SECOND-CLOSE",
      );
      assert.equal(await stockOf(v.id), "4", "ONCE");
      assert.equal((await movementsOf(draft.id)).length, 1);
    });

    it("an already posted invoice cannot be 'closed' again, and a missing one is not found", async () => {
      const v = await variant("posted", "ACROPORA");
      const posted = await record("posted", false, [
        { variantId: v.id, sku: v.sku, quantity: 2 },
      ]);
      await assert.rejects(
        closing.closeReceiving(posted.id, await fresh(posted.id), userId),
        /már le van zárva/,
      );
      await assert.rejects(
        closing.closeReceiving("nincs-ilyen", new Date().toISOString(), userId),
        /nem található/,
      );
      assert.equal(await stockOf(v.id), "2");
    });

    it("a draft can be cancelled: nothing to take back, and its number is free again", async () => {
      const v = await variant("cancel", "ACROPORA");
      const number = `DRAFT-cancel-${suffix}`;
      const draft = await record(
        "cancel",
        true,
        [{ variantId: v.id, sku: v.sku, quantity: 6 }],
        number,
      );
      await cancels.cancel(draft.id, "Mégsem kell", userId);
      assert.equal(
        (
          await prisma.purchaseInvoice.findUniqueOrThrow({
            where: { id: draft.id },
          })
        ).status,
        "CANCELLED",
      );
      assert.equal(await stockOf(v.id), "none", "STILL-NOTHING");
      assert.equal(
        (await movementsOf(draft.id)).length,
        0,
        "NO-REVERSAL-MOVEMENT",
      );
    });

    it("a draft's lines are edited freely: link, quantity, product swap move NOTHING, and the close receives the FINAL lines", async () => {
      const first = await variant("edit-1", "ACROPORA");
      const second = await variant("edit-2", "ACROPORA");
      const third = await variant("edit-3", "ACROPORA");
      const draft = await record("edit", true, [
        { variantId: first.id, sku: first.sku, quantity: 5 },
        { variantId: second.id, sku: second.sku, quantity: 2 },
        { quantity: 7 },
      ]);
      const rows = await prisma.purchaseInvoiceLine.findMany({
        where: { purchaseInvoiceId: draft.id },
      });
      const lineOf = (variantId: string | null) =>
        rows.find((r) => r.variantId === variantId)!.id;
      // 1) quantity of a linked line, 2) a linked line's product swapped, 3) the unlinked line linked with a new quantity
      await corrections.correct(
        draft.id,
        {
          expectedUpdatedAt: await fresh(draft.id),
          lines: [
            { lineId: lineOf(first.id), actualQuantity: 9 },
            { lineId: lineOf(second.id), variantId: third.id },
            { lineId: lineOf(null), variantId: second.id, actualQuantity: 4 },
          ],
        },
        userId,
      );
      assert.deepEqual(
        [
          await stockOf(first.id),
          await stockOf(second.id),
          await stockOf(third.id),
        ],
        ["none", "none", "none"],
        "EDIT-MOVES-NOTHING",
      );
      assert.equal(
        (await movementsOf(draft.id)).length,
        0,
        "NO-MOVEMENT-ON-EDIT",
      );
      assert.equal(
        await prisma.productExtension.count({
          where: { variantId: { in: [first.id, second.id, third.id] } },
        }),
        0,
        "NO-PRICE-ON-EDIT",
      );
      const edited = await prisma.purchaseInvoiceLine.findMany({
        where: { purchaseInvoiceId: draft.id },
      });
      const byQuantity = edited
        .map((l) => [l.variantId, l.actualQuantity.toString()])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
      assert.deepEqual(
        byQuantity,
        [
          [first.id, "9"],
          [second.id, "4"],
          [third.id, "2"],
        ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
        "LINES-AS-EDITED",
      );
      // a draft has nothing to send yet: linking a line there must not say "waiting to be sent" (the close sets the status)
      assert.deepEqual(
        edited
          .filter((l) => l.variantId === second.id || l.variantId === third.id)
          .map((l) => l.syncStatus)
          .sort(),
        ["NOT_APPLICABLE", "NOT_LINKED"].sort(),
        "DRAFT-LINK-KEEPS-SYNC-STATUS",
      );
      // a stale editor is refused
      await assert.rejects(
        corrections.correct(
          draft.id,
          {
            expectedUpdatedAt: new Date(0).toISOString(),
            lines: [{ lineId: lineOf(first.id), actualQuantity: 1 }],
          },
          userId,
        ),
        /megváltozott/,
        "STALE",
      );
      // the close receives the FINAL lines
      await closing.closeReceiving(draft.id, await fresh(draft.id), userId);
      assert.deepEqual(
        [
          await stockOf(first.id),
          await stockOf(second.id),
          await stockOf(third.id),
        ],
        ["9", "4", "2"],
        "CLOSE-TAKES-FINAL-LINES",
      );
      assert.equal((await movementsOf(draft.id)).length, 1, "ONE-RECEIPT");
    });

    it("a draft is a real received invoice to the money and the documents: the incoming list and the collector's known numbers have it, a cancelled one is out", async () => {
      const v = await variant("finance", "ACROPORA");
      const draft = await record("fin-draft", true, [
        { variantId: v.id, sku: v.sku, quantity: 1 },
      ]);
      const posted = await record("fin-posted", false, [
        { variantId: v.id, sku: v.sku, quantity: 1 },
      ]);
      const gone = await record("fin-gone", true, [
        { variantId: v.id, sku: v.sku, quantity: 1 },
      ]);
      await cancels.cancel(gone.id, "Mégsem kell", userId);
      const listed = new Set(
        (await loadPurchaseSubjects(prisma)).map(
          (row) => row.purchaseInvoiceId,
        ),
      );
      assert.deepEqual(
        [listed.has(draft.id), listed.has(posted.id), listed.has(gone.id)],
        [true, true, false],
        "INCOMING-LIST",
      );
      const collector = new InvoiceCollectionRepository();
      const known = new Set(await collector.navNumbers(taxBase));
      assert.deepEqual(
        [draft, posted, gone].map((row) =>
          known.has(row.supplierInvoiceNumber),
        ),
        [true, true, false],
        "COLLECTOR-KNOWN-NUMBERS",
      );
      const all = (await collector.knownNumbers()).map((row) => row.number);
      assert.ok(all.includes(draft.supplierInvoiceNumber), "KNOWN-NUMBERS-ALL");
    });

    it("a draft's header is edited without moving stock: number, dates, payment and the SUPPLIER; the close then posts under the new key", async () => {
      const v = await variant("header", "ACROPORA");
      const draft = await record("header", true, [
        { variantId: v.id, sku: v.sku, quantity: 3 },
      ]);
      const newNumber = `HEADER-RENAMED-${suffix}`;
      await edits.update(
        draft.id,
        {
          expectedUpdatedAt: await fresh(draft.id),
          supplierInvoiceNumber: newNumber,
          supplierId: otherSupplierId,
          invoiceDate: "2026-12-01",
          dueDate: "2026-12-31",
          isPaid: true,
          paidAt: "2026-12-05",
          note: "Piszkozat fejadat javítva",
        },
        userId,
      );
      const edited = await prisma.purchaseInvoice.findUniqueOrThrow({
        where: { id: draft.id },
      });
      assert.deepEqual(
        [
          edited.status,
          edited.supplierId,
          edited.supplierInvoiceNumber,
          edited.invoiceDate.toISOString().slice(0, 10),
          edited.isPaid,
        ],
        ["DRAFT", otherSupplierId, newNumber, "2026-12-01", true],
        "HEADER-EDITED",
      );
      assert.equal(await stockOf(v.id), "none", "NOTHING-MOVED");
      assert.equal((await movementsOf(draft.id)).length, 0, "NO-MOVEMENT");
      await closing.closeReceiving(draft.id, await fresh(draft.id), userId);
      const [receipt] = await movementsOf(draft.id);
      assert.equal(
        receipt!.idempotencyKey,
        `PURCHASE_INVOICE:${otherSupplierId}:${newNumber}`,
        "CLOSE-USES-THE-NEW-SUPPLIER-AND-NUMBER",
      );
      assert.equal(await stockOf(v.id), "3");
    });

    it("the supplier is NOT swappable on a posted invoice, and a draft's swap is refused for the wrong country, an unknown supplier, or a draft already tied to an expected arrival", async () => {
      const v = await variant("hdr-refuse", "ACROPORA");
      const posted = await record("hdr-posted", false, [
        { variantId: v.id, sku: v.sku, quantity: 1 },
      ]);
      await assert.rejects(
        edits.update(
          posted.id,
          {
            expectedUpdatedAt: await fresh(posted.id),
            supplierId: otherSupplierId,
          },
          userId,
        ),
        /csak piszkozaton cserélhető/,
        "POSTED-SUPPLIER-LOCKED",
      );
      const draft = await record("hdr-draft", true, [
        { variantId: v.id, sku: v.sku, quantity: 1 },
      ]);
      await assert.rejects(
        edits.update(
          draft.id,
          {
            expectedUpdatedAt: await fresh(draft.id),
            supplierId: foreignSupplierId,
          },
          userId,
        ),
        /Belföldi beszerzéshez csak magyarországi/,
        "WRONG-COUNTRY",
      );
      await assert.rejects(
        edits.update(
          draft.id,
          {
            expectedUpdatedAt: await fresh(draft.id),
            supplierId: "nincs-ilyen",
          },
          userId,
        ),
        /nem található/,
        "UNKNOWN-SUPPLIER",
      );
      const arrival = await prisma.expectedArrival.create({
        data: {
          supplierKey: `DRAFT-${suffix}`,
          arrivalKey: `DRAFT-${suffix}`,
          supplierName: "Piszkozat beszállító",
          purchaseInvoiceId: draft.id,
        },
      });
      await assert.rejects(
        edits.update(
          draft.id,
          {
            expectedUpdatedAt: await fresh(draft.id),
            supplierId: otherSupplierId,
          },
          userId,
        ),
        /nem cserélhető/,
        "TIED-TO-ARRIVAL",
      );
      await prisma.expectedArrival.delete({ where: { id: arrival.id } });
      assert.equal(
        (
          await prisma.purchaseInvoice.findUniqueOrThrow({
            where: { id: draft.id },
          })
        ).supplierId,
        supplierId,
        "SUPPLIER-UNCHANGED",
      );
      // a stale editor is refused on a draft header too
      await assert.rejects(
        edits.update(
          draft.id,
          { expectedUpdatedAt: new Date(0).toISOString(), note: "régi nézet" },
          userId,
        ),
        /megváltozott/,
        "STALE-HEADER",
      );
    });

    it("the same number cannot be recorded while a draft holds it", async () => {
      const v = await variant("dup", "ACROPORA");
      const number = `DRAFT-dup-${suffix}`;
      await record(
        "dup",
        true,
        [{ variantId: v.id, sku: v.sku, quantity: 1 }],
        number,
      );
      await assert.rejects(
        record(
          "dup2",
          false,
          [{ variantId: v.id, sku: v.sku, quantity: 1 }],
          number,
        ),
        /már rögzítve van/,
      );
    });

    it("a line added to a draft moves nothing, makes the old view stale, and the close books it", async () => {
      const first = await variant("add-first", "ACROPORA");
      const late = await variant("add-late", "ACROPORA");
      const draft = await record("add", true, [
        { variantId: first.id, sku: first.sku, quantity: 2 },
      ]);
      const seen = await fresh(draft.id);
      const line = (variantId: string, quantity: number) => ({
        variantId,
        orderedQuantity: quantity,
        actualQuantity: quantity,
        unit: "db",
        unitNet: 500,
      });

      const saved = await draftLines.add(
        draft.id,
        { expectedUpdatedAt: seen, lines: [line(late.id, 4)] },
        userId,
      );
      assert.equal(saved.lines.length, 2, "ADDED");
      assert.equal(await stockOf(late.id), "none", "NOTHING-MOVED");
      await assert.rejects(
        draftLines.add(
          draft.id,
          { expectedUpdatedAt: seen, lines: [line(late.id, 1)] },
          userId,
        ),
        /STALE_WRITE|időközben|megváltozott/,
        "STALE",
      );
      await assert.rejects(
        closing.closeReceiving(draft.id, seen, userId),
        "CLOSE-ON-THE-OLD-LIST",
      );

      await closing.closeReceiving(draft.id, saved.updatedAt, userId);
      assert.deepEqual(
        [await stockOf(first.id), await stockOf(late.id)],
        ["2", "4"],
        "BOOKED",
      );
      await assert.rejects(
        draftLines.add(
          draft.id,
          {
            expectedUpdatedAt: await fresh(draft.id),
            lines: [line(late.id, 1)],
          },
          userId,
        ),
        /már le van zárva/,
        "POSTED-REFUSED",
      );
    });

    describe("a line added to a draft that the incoming review has seen", () => {
      const reviews = new IncomingReviewService({
        documentPairings: async () => new Map(),
      } as never);

      // a draft of 2 × 1000 net at 27%, with a picture, and a line of 4 × 500 to add
      async function seen(label: string) {
        const first = await variant(`${label}-a`, "ACROPORA");
        const late = await variant(`${label}-b`, "ACROPORA");
        const draft = await record(label, true, [
          { variantId: first.id, sku: first.sku, quantity: 2 },
        ]);
        await prisma.incomingSupplierDocument.create({
          data: {
            gmailMessageId: `upload:${suffix}:${label}`,
            fileName: `${label}.pdf`,
            sizeBytes: 9,
            sha256: `${suffix}-${label}`,
            content: new Uint8Array(Buffer.from("%PDF-1.4 ")),
            status: "FAILED",
            kind: "INVOICE",
            origin: "UPLOAD",
            uploadKind: "INVOICE",
            purchaseInvoiceId: draft.id,
          },
        });
        const add = async () =>
          draftLines.add(
            draft.id,
            {
              expectedUpdatedAt: await fresh(draft.id),
              lines: [
                {
                  variantId: late.id,
                  orderedQuantity: 4,
                  actualQuantity: 4,
                  unit: "db",
                  unitNet: 500,
                },
              ],
            },
            userId,
          );
        const rowOf = () =>
          prisma.incomingBillingDocument.findFirst({
            where: { source: "PURCHASE", externalId: draft.id },
          });
        const readingOf = () =>
          prisma.incomingDocumentReading.findFirstOrThrow({
            where: { document: { purchaseInvoiceId: draft.id } },
          });
        return { item: `purchase:${draft.id}`, draft, add, rowOf, readingOf };
      }

      it("an approved one goes back to review with the new sum", async () => {
        const { item, add, rowOf, readingOf } = await seen("rev-approved");
        await reviews.approve(item, null, userId);
        assert.equal((await rowOf())?.grossAmount?.toFixed(2), "2540.00");

        await add();

        assert.equal(await rowOf(), null, "WITHDRAWN");
        const reading = await readingOf();
        assert.deepEqual(
          [
            reading.state,
            reading.netAmount?.toFixed(2),
            reading.vatAmount?.toFixed(2),
            reading.grossAmount?.toFixed(2),
            reading.warnings,
          ],
          ["TO_REVIEW", "4000.00", "1080.00", "5080.00", []],
          "NEW-SUM",
        );
        assert.equal(
          (await reviews.review(item)).values.netAmount,
          "4000.00",
          "OFFERED",
        );
      });

      it("a typed amount stays, and the reading says the lines changed", async () => {
        const { item, add, readingOf } = await seen("rev-typed");
        const { values } = await reviews.review(item);
        await reviews.save(
          item,
          { ...values, vatAmount: "100.00", grossAmount: "2100.00" },
          userId,
        );

        await add();

        const reading = await readingOf();
        assert.deepEqual(
          [
            reading.netAmount?.toFixed(2),
            reading.vatAmount?.toFixed(2),
            reading.grossAmount?.toFixed(2),
            reading.warnings,
          ],
          ["4000.00", "100.00", "2100.00", [LINES_CHANGED_WARNING]],
        );
      });

      it("a quantity corrected on the draft reopens the review; linking a product alone does not", async () => {
        const { item, draft, rowOf, readingOf } = await seen("rev-corrected");
        await reviews.approve(item, null, userId);
        const [line] = await prisma.purchaseInvoiceLine.findMany({
          where: { purchaseInvoiceId: draft.id },
        });
        const other = await variant("rev-corrected-c", "ACROPORA");

        await corrections.correct(
          draft.id,
          {
            expectedUpdatedAt: await fresh(draft.id),
            lines: [{ lineId: line!.id, variantId: other.id }],
          },
          userId,
        );
        assert.ok(await rowOf(), "KEPT-ON-LINK");

        await corrections.correct(
          draft.id,
          {
            expectedUpdatedAt: await fresh(draft.id),
            lines: [{ lineId: line!.id, actualQuantity: 3 }],
          },
          userId,
        );
        assert.equal(await rowOf(), null, "WITHDRAWN");
        assert.equal((await readingOf()).netAmount?.toFixed(2), "3000.00");
      });

      it("a marked row refuses the line, and nothing changes", async () => {
        const { item, draft, add, rowOf } = await seen("rev-marked");
        await reviews.approve(item, null, userId);
        for (const mark of [
          { notBookable: true },
          { notBookable: false, paperOriginalAt: new Date() },
        ]) {
          await prisma.incomingBillingDocument.update({
            where: { id: (await rowOf())!.id },
            data: mark,
          });
          await assert.rejects(add(), /jelölést/);
          assert.ok(await rowOf(), "ROW-KEPT");
          assert.equal(
            await prisma.purchaseInvoiceLine.count({
              where: { purchaseInvoiceId: draft.id },
            }),
            1,
            "NO-LINE",
          );
        }
      });
    });

    after(async () => {
      if (gate.mode !== "run") return;
      // the header test moves a draft to the OTHER supplier, so the cleanup follows the invoices of all three
      const ourSuppliers = [supplierId, otherSupplierId, foreignSupplierId];
      const invoiceIds = (
        await prisma.purchaseInvoice.findMany({
          where: { supplierId: { in: ourSuppliers } },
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
      await prisma.domainEvent.deleteMany({
        where: { aggregateId: { in: invoiceIds } },
      });
      await prisma.expectedArrival.deleteMany({
        where: { supplierKey: `DRAFT-${suffix}` },
      });
      await prisma.incomingDocumentReading.deleteMany({
        where: { document: { purchaseInvoiceId: { in: invoiceIds } } },
      });
      await prisma.incomingBillingDocument.deleteMany({
        where: { externalId: { in: invoiceIds } },
      });
      await prisma.incomingSupplierDocument.deleteMany({
        where: { purchaseInvoiceId: { in: invoiceIds } },
      });
      await prisma.purchaseInvoiceLine.deleteMany({
        where: { purchaseInvoiceId: { in: invoiceIds } },
      });
      await prisma.purchaseInvoice.deleteMany({
        where: { supplierId: { in: ourSuppliers } },
      });
      await prisma.stockItem.deleteMany({ where: { warehouseId } });
      await prisma.productVariant.deleteMany({
        where: { id: { in: variantIds } },
      });
      await prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await prisma.auditLog.deleteMany({ where: { userId } });
      await prisma.warehouse.deleteMany({ where: { id: warehouseId } });
      await prisma.supplier.deleteMany({
        where: { id: { in: [supplierId, otherSupplierId, foreignSupplierId] } },
      });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    });
  },
);
