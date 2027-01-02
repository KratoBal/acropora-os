import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { nincsMaradek } from "../common/takaritas-leltar.js";

import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import ExcelJS from "exceljs";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import { movedLineKey } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { postInventoryMovement } from "../common/inventory-movement-writer.js";
import { InventoryCountRepository } from "./inventory-count.repository.js";
import { InventoryCountService } from "./inventory-count.service.js";
import { InventoryCountXlsx } from "./inventory-count-xlsx.js";
import {
  postStockCorrection,
  StockCorrectionConflict,
  type StockCorrectionDatabase,
} from "./stock-correction.js";
import { StockReconciliationRepository } from "./stock-reconciliation.repository.js";
import { UnasStockSyncOutboxRepository } from "./unas-stock-sync-outbox.repository.js";
import { UnasStockSyncOutboxService } from "./unas-stock-sync-outbox.service.js";

/**
 * A LELTÁR A VALÓDI ADATBÁZISON, AZ INDÍTÁSTÓL A LEZÁRÁSIG (os-leltar-s1, 2026-12-16). A #166 óta minden lezárás elbukott: a mozgásszám
 * a visszahívás külső, még üres változójából ment, és a Prisma a kötelező mezőt hiányolta. A tároló spec hamis adatbázisa a mozgásszámot
 * nem tárolta, ezért nem látta. Ez a suite a valódi szolgáltatással megy végig: indítás, XLSX-sablon le, kitöltés, feltöltés, lezárás.
 *
 * MI PIROSÍT: a lezárás elbukik (változott tétellel vagy anélkül); a negatív készlet nem a számolt értékre áll (Balázs, 2026-12-16
 * 17:11 UTC: −1 és 5 számolt darab után 5, a korrekció +6); a második lezárás nem 409; a mozgásnak nincs száma.
 *
 * A leltár a fő raktár MINDEN aktív variánsát felveszi, a más suite-okéit is. Ezért minden eset végén a leltár és a mozgásai törlődnek
 * (a soraik variáns-kapcsolata nem kaszkádol), és a lezárás által idegen variánsoknak létrehozott készletsorok is.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "LELTARINT";
const NEW_SHOP_ONLY_FROM = "STOCK_COUNT_NEW_SHOP_ONLY_FROM";

describe(
  "a leltár a valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const service = new InventoryCountService(
      new InventoryCountRepository(),
      new InventoryCountXlsx(),
    );
    let userId = "";
    let warehouseId = "";
    let negative = { id: "", sku: "" };
    let positive = { id: "", sku: "" };
    let stockItemsBefore = new Set<string>();
    // the main warehouse is the oldest one (`ensureMainWarehouse`); one this suite had to create must go, or a later suite that
    // makes its own warehouse finds that one is not the main one (the UNAS order sync suite did, on the CI)
    let warehouseCreated = false;
    const countIds: string[] = [];

    async function product(tag: string, onHand: number) {
      const sku = `${PREFIX}-${tag}-${Date.now()}`;
      const created = await prisma.product.create({
        data: {
          name: `${PREFIX} ${tag}`,
          catalogAuthority: "ACROPORA",
          variants: { create: { sku } },
        },
        select: { variants: { select: { id: true } } },
      });
      const id = created.variants[0]!.id;
      await prisma.stockItem.create({
        data: { variantId: id, warehouseId, onHand },
      });
      return { id, sku };
    }

    /** Starts a count; the count's id. */
    async function startedCount() {
      const created = await service.createCount(userId);
      countIds.push(created.id);
      return created.id;
    }

    /**
     * Fills the template (`counted` by SKU, else the line's value at start, read from the database: the sheet's own
     * expected column is not relied on) and uploads it.
     */
    async function upload(id: string, counted: Record<string, number>) {
      const atStart = new Map(
        (
          await prisma.inventoryCountLine.findMany({
            where: { inventoryCountId: id },
            select: { expectedQty: true, variant: { select: { sku: true } } },
          })
        ).map((line) => [line.variant.sku, line.expectedQty.toNumber()]),
      );
      const { buffer } = await service.exportTemplate(id);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(buffer as unknown as ArrayBuffer);
      book.worksheets[0]!.eachRow((row, n) => {
        if (n === 1) return;
        const sku = String(row.getCell(1).value);
        row.getCell(4).value = counted[sku] ?? atStart.get(sku) ?? 0;
      });
      await service.uploadCounts(
        id,
        Buffer.from(await book.xlsx.writeBuffer()),
        userId,
      );
    }

    async function countedCount(counted: Record<string, number>) {
      const id = await startedCount();
      await upload(id, counted);
      return id;
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      userId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX.toLowerCase()}-actor@example.invalid`,
            displayName: `${PREFIX} aktor`,
            role: "OWNER",
          },
          select: { id: true },
        })
      ).id;
      warehouseCreated = (await prisma.warehouse.count()) === 0;
      warehouseId = (await ensureMainWarehouse(prisma as never)).id;
      stockItemsBefore = new Set(
        (await prisma.stockItem.findMany({ select: { id: true } })).map(
          (row) => row.id,
        ),
      );
      negative = await product("NEG", -1);
      positive = await product("POS", 10);
    });

    afterEach(async () => {
      // the count's lines and movement lines point at variants without a cascade: they go first, every case
      // the count's correction, and a sale a case made during the count
      await prisma.stockMovement.deleteMany({
        where: {
          referenceType: { in: ["InventoryCount", "Test"] },
          referenceId: { in: countIds },
        },
      });
      await prisma.stockMovement.deleteMany({
        where: { movementNumber: { startsWith: `${PREFIX}-MOVED-` } },
      });
      await prisma.salesOrder.deleteMany({
        where: { orderNumber: { startsWith: `${PREFIX}-` } },
      });
      await prisma.stockMovement.deleteMany({
        where: {
          referenceType: "StockCorrection",
          lines: { some: { variant: { sku: { startsWith: PREFIX } } } },
        },
      });
      await prisma.inventoryCount.deleteMany({
        where: { id: { in: countIds } },
      });
      // the discard's audit rows (75930) of this suite's counts
      await prisma.auditLog.deleteMany({
        where: { entityType: "InventoryCount", entityId: { in: countIds } },
      });
    });

    after(async () => {
      const mine = [negative.id, positive.id].filter(Boolean);
      await prisma.unasStockSyncOutbox.deleteMany({
        where: { variantId: { in: mine } },
      });
      // the stock rows the close made for other suites' variants (new since the start), and ours
      const made = (
        await prisma.stockItem.findMany({
          select: { id: true, variantId: true },
        })
      ).filter(
        (row) => !stockItemsBefore.has(row.id) || mine.includes(row.variantId),
      );
      await prisma.unasStockSyncOutbox.deleteMany({
        where: { variantId: { in: made.map((row) => row.variantId) } },
      });
      await prisma.stockItem.deleteMany({
        where: { id: { in: made.map((row) => row.id) } },
      });
      await prisma.product.deleteMany({
        where: { name: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({
        where: { email: { startsWith: PREFIX.toLowerCase() } },
      });
      if (warehouseCreated)
        await prisma.warehouse.deleteMany({ where: { id: warehouseId } });
      nincsMaradek([
        {
          nev: "a suite által létrehozott fő raktár bent maradt",
          darab: warehouseCreated
            ? await prisma.warehouse.count({ where: { id: warehouseId } })
            : 0,
        },
        {
          nev: "a suite leltárai bent maradtak",
          darab: await prisma.inventoryCount.count({
            where: { id: { in: countIds } },
          }),
        },
        {
          nev: "a suite leltárainak auditsorai bent maradtak",
          darab: await prisma.auditLog.count({
            where: { entityType: "InventoryCount", entityId: { in: countIds } },
          }),
        },
        {
          nev: "a suite termékei bent maradtak",
          darab: await prisma.product.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite felhasználói bent maradtak",
          darab: await prisma.user.count({
            where: { email: { startsWith: PREFIX.toLowerCase() } },
          }),
        },
      ]);
    });

    it("closes with a changed line: the negative stock stands at the counted value (+6), the movement has its number, a second close is 409", async () => {
      const id = await countedCount({ [negative.sku]: 5 });
      await service.applyCorrection(id, userId);

      const stock = await prisma.stockItem.findMany({
        where: {
          variantId: { in: [negative.id, positive.id] },
          locationId: null,
          lotId: null,
        },
        select: { variantId: true, onHand: true },
      });
      const onHand = new Map(
        stock.map((row) => [row.variantId, row.onHand.toString()]),
      );
      assert.equal(new Prisma.Decimal(onHand.get(negative.id)!).toNumber(), 5);
      assert.equal(new Prisma.Decimal(onHand.get(positive.id)!).toNumber(), 10);

      const movement = await prisma.stockMovement.findFirstOrThrow({
        where: { referenceType: "InventoryCount", referenceId: id },
        select: {
          movementNumber: true,
          lines: { select: { variantId: true, quantity: true } },
        },
      });
      assert.match(movement.movementNumber, /^KORR-/);
      assert.deepEqual(
        movement.lines.map((line) => [
          line.variantId,
          line.quantity.toNumber(),
        ]),
        [[negative.id, 6]],
      );
      assert.equal(
        (await prisma.inventoryCount.findUniqueOrThrow({ where: { id } }))
          .status,
        "CORRECTED",
      );

      await assert.rejects(
        service.applyCorrection(id, userId),
        (error: unknown) => error instanceof ConflictException,
      );
    });

    /*
      HÁNY TÉTEL LESZ NULLA (kártya ffe35453). MI PIROSÍT: az ablak száma nem a mostani készletből jön; a már 0 készletű vagy a
      nem nullára számolt tétel is beleszámít; tíz fölött a lezárás jóváhagyás nélkül, vagy kisebb számra szóló jóváhagyással is
      lefut; az elutasított lezárás bármit könyvel.
    */
    it("a close that would zero more than ten stocked lines needs that number confirmed, counted at the close", async () => {
      const stocked = [];
      for (let n = 0; n < 10; n += 1)
        stocked.push(await product(`NULLA${n}`, 3));
      const empty = await product("NULLA-URES", 0);
      // no stock at the start, some at the close
      const arrived = await product("NULLA-KOZBEN", 0);
      const id = await countedCount(
        Object.fromEntries(
          [...stocked, empty, arrived].map((row) => [row.sku, 0]),
        ),
      );
      // the other suites' rows in the shared database are counted at their own stock, so only these ten change
      assert.equal((await service.closePreview(id)).zeroedLines, 10);

      // goods arrive after the window was opened: the eleventh
      await prisma.stockItem.updateMany({
        where: { variantId: arrived.id },
        data: { onHand: 4 },
      });
      const refused = (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as Record<string, unknown>;
        assert.equal(body.code, "INVENTORY_COUNT_ZEROED_NOT_CONFIRMED");
        assert.equal(body.zeroedLines, 11);
        assert.match(String(body.message), /11 tétel/);
        return true;
      };
      await assert.rejects(service.applyCorrection(id, userId), refused);
      await assert.rejects(service.applyCorrection(id, userId, 10), refused);
      const stockOf = async (variantId: string) =>
        (
          await prisma.stockItem.findFirstOrThrow({ where: { variantId } })
        ).onHand.toNumber();
      assert.equal(await stockOf(stocked[0]!.id), 3);
      assert.equal(
        await prisma.stockMovement.count({ where: { referenceId: id } }),
        0,
      );
      assert.equal(
        (await prisma.inventoryCount.findUniqueOrThrow({ where: { id } }))
          .status,
        "UPLOADED",
      );

      assert.equal((await service.closePreview(id)).zeroedLines, 11);
      await service.applyCorrection(id, userId, 11);
      assert.equal(await stockOf(stocked[0]!.id), 0);
      assert.equal(await stockOf(arrived.id), 0);
      // a closed count has nothing left to zero
      assert.deepEqual(await service.closePreview(id), {
        zeroedLines: 0,
        suspiciousLines: [],
        movedLines: [],
      });
    });

    /*
      KETTEN UGYANAZT A TERMÉKET (barracuda, #3875). MI PIROSÍT: a később érkező szám szó nélkül felülírja a másikét; két egyszerre
      érkező mentés mindkettője beíródik; az elveszett válasz ismétlése ütközés; egy régi lap más számát írja felül.
    */
    describe("a line's number goes only over what the page saw", () => {
      let other = "";
      before(async () => {
        other = (
          await prisma.user.create({
            data: {
              email: `${PREFIX.toLowerCase()}-other@example.invalid`,
              displayName: `${PREFIX} masik`,
              role: "OWNER",
            },
            select: { id: true },
          })
        ).id;
      });
      const counted = async (lineId: string) => {
        const row = await prisma.inventoryCountLine.findUniqueOrThrow({
          where: { id: lineId },
          select: { countedQty: true, countedById: true },
        });
        return [row.countedQty?.toNumber() ?? null, row.countedById];
      };
      const started = async () => {
        const id = await startedCount();
        const line = await prisma.inventoryCountLine.findFirstOrThrow({
          where: { inventoryCountId: id, variantId: positive.id },
          select: { id: true },
        });
        return { id, lineId: line.id };
      };
      const changed = (message: RegExp) => (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as Record<string, unknown>;
        assert.equal(body.code, "INVENTORY_COUNT_LINE_CHANGED");
        assert.match(String(body.message), message);
        return true;
      };

      it("refuses a number over one the page did not see, naming who wrote it, and takes the sum over it", async () => {
        const { id, lineId } = await started();
        await service.updateLineCount(id, lineId, 5, other, {
          seenCountedQty: null,
        });
        await assert.rejects(
          service.updateLineCount(id, lineId, 3, userId, {
            seenCountedQty: null,
          }),
          changed(/LELTARINT masik közben már beírt egy számot \(5\)/),
        );
        assert.deepEqual(await counted(lineId), [5, other]);
        const sum = { seenCountedQty: 5 };
        await service.updateLineCount(id, lineId, 8, userId, sum);
        assert.deepEqual(await counted(lineId), [8, userId]);
        // the same request once more (a double click): it is not added again
        await assert.rejects(
          service.updateLineCount(id, lineId, 8, userId, sum),
          changed(/beírt egy számot \(8\)/),
        );
        await service.updateLineCount(id, lineId, 8, userId, {
          ...sum,
          repeat: true,
        });
        assert.deepEqual(await counted(lineId), [8, userId]);
      });

      it("takes a repeat for the same save only from the same person, and only when the page says it is one", async () => {
        const { id, lineId } = await started();
        const first = { seenCountedQty: null };
        await service.updateLineCount(id, lineId, 5, userId, first);
        // five more on the other shelf
        await assert.rejects(
          service.updateLineCount(id, lineId, 5, userId, first),
          changed(/\(5\)/),
        );
        await assert.rejects(
          service.updateLineCount(id, lineId, 5, other, {
            ...first,
            repeat: true,
          }),
          changed(/\(5\)/),
        );
        await service.updateLineCount(id, lineId, 5, userId, {
          ...first,
          repeat: true,
        });
        assert.deepEqual(await counted(lineId), [5, userId]);
      });

      it("of two saves at once one is written and the other is refused, every time", async () => {
        const { id, lineId } = await started();
        for (let round = 0; round < 10; round += 1) {
          await prisma.inventoryCountLine.update({
            where: { id: lineId },
            data: { countedQty: null, countedById: null, countedAt: null },
          });
          const results = await Promise.allSettled([
            service.updateLineCount(id, lineId, 11, userId, {
              seenCountedQty: null,
            }),
            service.updateLineCount(id, lineId, 22, other, {
              seenCountedQty: null,
            }),
          ]);
          assert.deepEqual(results.map((row) => row.status).sort(), [
            "fulfilled",
            "rejected",
          ]);
          const won = results[0]!.status === "fulfilled";
          assert.deepEqual(
            await counted(lineId),
            won ? [11, userId] : [22, other],
          );
        }
      });

      it("an older page corrects its own number and fills an empty or 0 line, but does not write over another's", async () => {
        const { id, lineId } = await started();
        await service.updateLineCount(id, lineId, 5, userId);
        await service.updateLineCount(id, lineId, 6, userId);
        await assert.rejects(
          service.updateLineCount(id, lineId, 3, other),
          changed(/Frissítsd a lapot/),
        );
        await service.updateLineCount(id, lineId, 0, userId);
        await service.updateLineCount(id, lineId, 3, other);
        assert.deepEqual(await counted(lineId), [3, other]);
      });

      it("writes nothing into a count closed between the check and the write", async () => {
        const { id, lineId } = await started();
        await prisma.inventoryCount.update({
          where: { id },
          data: { status: "CORRECTED" },
        });
        await assert.rejects(
          new InventoryCountRepository().updateLineCount(
            id,
            lineId,
            "5",
            userId,
            { seenCountedQty: null },
          ),
          /közben lezárták/,
        );
        assert.deepEqual(await counted(lineId), [null, null]);
      });
    });

    /*
      GYANÚSAN NAGY SZÁM (acrobot 88646; barracuda, #3875). MI PIROSÍT: a szerver pipa nélkül, a régi lap kérésére vagy egy másik
      számra szóló pipával is lezár; az elutasított lezárás bármit könyvel.
    */
    it("does not close with a suspiciously large number that was not confirmed as it stands now", async () => {
      const id = await countedCount({ [positive.sku]: 500 });
      const mine = (await service.closePreview(id)).suspiciousLines.filter(
        (line) => line.sku === positive.sku,
      );
      assert.deepEqual(
        mine.map((line) => [line.expectedQty, line.countedQty]),
        [["10", "500"]],
      );
      const key = `${mine[0]!.lineId}:500`;
      const refused = (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as Record<string, unknown>;
        assert.equal(body.code, "INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED");
        return true;
      };
      // a page that does not know the list
      await assert.rejects(service.applyCorrection(id, userId), refused);
      // ticked at 500, and 5000 by the close
      await prisma.inventoryCountLine.update({
        where: { id: mine[0]!.lineId },
        data: { countedQty: 5000 },
      });
      await assert.rejects(
        service.applyCorrection(id, userId, 0, [key]),
        refused,
      );
      assert.equal(
        await prisma.stockMovement.count({ where: { referenceId: id } }),
        0,
      );
      await prisma.inventoryCountLine.update({
        where: { id: mine[0]!.lineId },
        data: { countedQty: 500 },
      });
      await service.applyCorrection(id, userId, 0, [key]);
      const stock = await prisma.stockItem.findFirstOrThrow({
        where: { variantId: positive.id },
      });
      assert.equal(stock.onHand.toNumber(), 500);
      await prisma.stockItem.updateMany({
        where: { variantId: positive.id },
        data: { onHand: 10 },
      });
    });

    /*
      MI MOZGOTT A LELTÁR INDÍTÁSA ÓTA (acrobot 88688; barracuda). MI PIROSÍT: az indítás előtti mozgás is a listán van; az indítás utáni
      eladás nincs, vagy a feltöltött lap után eltűnik; egy régi keltű bevételezés kimarad; a foglalás felkerül; a szerver pipa nélkül, vagy
      egy azóta jött eladás mellett a régi pipával zár; az elutasított lezárás bármit könyvel; a lezárt készlet nem a számolt szám.
    */
    it("lists what moved since the count started, and closes only when it was confirmed as it stands now", async () => {
      const move = (
        variant: { id: string; sku: string },
        quantity: number,
        over: Partial<Parameters<typeof postInventoryMovement>[1]> = {},
      ) =>
        prisma.$transaction((transaction) =>
          postInventoryMovement(transaction, {
            idempotencyKey: `${PREFIX}-MOVED-${randomUUID()}`,
            movementNumber: `${PREFIX}-MOVED-${randomUUID()}`,
            type: "SALE",
            warehouseId,
            referenceType: "Invoice",
            referenceId: `${PREFIX}-MOVED`,
            performedById: userId,
            sourceProcess: "POS_SALE",
            lines: [
              {
                variantId: variant.id,
                sku: variant.sku,
                unit: "db",
                quantityDelta: new Prisma.Decimal(quantity),
                syncToUnas: false,
              },
            ],
            ...over,
          }),
        );
      const sold = await product("MOZGOTT", 10);
      const received = await product("ERKEZETT", 1);
      const still = await product("ALLO", 4);
      await move(sold, -1);
      const id = await startedCount();
      const mine = async () =>
        (await service.closePreview(id)).movedLines.filter((line) =>
          [sold.sku, received.sku, still.sku].includes(line.sku),
        );
      assert.deepEqual(await mine(), [], "a move before the start");

      const order = await prisma.salesOrder.create({
        data: { orderNumber: `${PREFIX}-${randomUUID()}`, channel: "UNAS" },
        select: { id: true, orderNumber: true },
      });
      const line = await prisma.inventoryCountLine.findFirstOrThrow({
        where: { inventoryCountId: id, variantId: sold.id },
        select: { id: true },
      });
      await service.updateLineCount(id, line.id, 9, userId);
      await move(sold, -2, {
        referenceType: "SalesOrder",
        referenceId: order.id,
      });
      // the receipt's own date is the supplier invoice's, a month earlier; it still moved during the count
      await move(received, 3, {
        type: "PURCHASE_RECEIPT",
        referenceType: "PurchaseInvoice",
        occurredAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      });
      await move(still, 1, { type: "RESERVATION" });
      const view = (rows: Awaited<ReturnType<typeof mine>>) =>
        rows.map((row) => [
          row.sku,
          row.movedAfterCount,
          row.moves.map((m) => [m.quantity, m.kind, m.reference]),
        ]);
      const orderMove = ["-2", "ORDER", order.orderNumber];
      assert.deepEqual(view(await mine()), [
        [sold.sku, true, [orderMove]],
        [received.sku, false, [["3", "RECEIPT", null]]],
      ]);

      // the sheet stamps every line with the upload, and the sale before it is still on the list
      await upload(id, {
        [sold.sku]: 8,
        [received.sku]: 4,
        [still.sku]: 4,
        [negative.sku]: 0,
      });
      const shown = (await service.closePreview(id)).movedLines;
      assert.deepEqual(
        view(await mine()).sort(),
        [
          [received.sku, false, [["3", "RECEIPT", null]]],
          [sold.sku, false, [orderMove]],
        ].sort(),
      );

      const refused = (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as Record<string, unknown>;
        assert.equal(body.code, "INVENTORY_COUNT_MOVED_NOT_CONFIRMED");
        return true;
      };
      const close = (lines: typeof shown) =>
        service.applyCorrection(id, userId, 0, [], lines.map(movedLineKey));
      // a page that does not know the list
      await assert.rejects(service.applyCorrection(id, userId), refused);
      // ticked, and sold again before the close
      await move(sold, -1);
      await assert.rejects(close(shown), refused);
      // ticked, and another number written since
      const again = (await service.closePreview(id)).movedLines;
      await service.updateLineCount(id, line.id, 6, userId);
      await assert.rejects(close(again), refused);
      assert.equal(
        await prisma.stockMovement.count({ where: { referenceId: id } }),
        0,
      );

      await close((await service.closePreview(id)).movedLines);
      const onHand = async (variantId: string) =>
        (
          await prisma.stockItem.findFirstOrThrow({ where: { variantId } })
        ).onHand.toNumber();
      // the counted number, whatever moved
      assert.equal(await onHand(sold.id), 6);
      assert.equal(await onHand(received.id), 4);
    });

    it("ten stocked lines to zero close without a confirmation", async () => {
      const rows = [];
      for (let n = 0; n < 10; n += 1) rows.push(await product(`TIZ${n}`, 1));
      const id = await countedCount(
        Object.fromEntries(rows.map((row) => [row.sku, 0])),
      );
      assert.equal((await service.closePreview(id)).zeroedLines, 10);
      await service.applyCorrection(id, userId);
      assert.equal(
        (await prisma.inventoryCount.findUniqueOrThrow({ where: { id } }))
          .status,
        "CORRECTED",
      );
    });

    /*
      KÉT POLC, KÉT SOR (leltár-átnézés 8. pont, acrobot 75591). MI PIROSÍT: a második sor felülírja az elsőt (alulszámolt
      kétpolcos termék); egy üres sor nullaként számít bele; a válasz nem nevezi meg a cikkszámot és a sorokat.
    */
    it("sums a SKU written on two rows of the sheet, an empty third row left out, and names the rows", async () => {
      const id = await startedCount();
      const { buffer } = await service.exportTemplate(id);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(buffer as unknown as ArrayBuffer);
      const sheet = book.worksheets[0]!;
      let original = 0;
      sheet.eachRow((row, n) => {
        if (n > 1 && String(row.getCell(1).value) === positive.sku) {
          original = n;
          row.getCell(4).value = 3;
        }
      });
      // the second shelf, and a third row someone started but left empty
      const second = sheet.addRow([positive.sku, "", 0, 4]).number;
      sheet.addRow([positive.sku, "", 0, null]);
      const result = await service.uploadCounts(
        id,
        Buffer.from(await book.xlsx.writeBuffer()),
        userId,
      );
      const line = await prisma.inventoryCountLine.findFirstOrThrow({
        where: { inventoryCountId: id, variantId: positive.id },
        select: { countedQty: true },
      });
      assert.equal(line.countedQty?.toNumber(), 7);
      assert.deepEqual(result.summedRows, [
        { sku: positive.sku, rows: [original, second], countedQty: "7" },
      ]);
      await upload(id, {});
      await service.applyCorrection(id, userId);
    });

    // one open count at a time (stock-take review point 18): a second start is refused while the first is open, and allowed after its close
    it("refuses a second open count, and starts one after the close", async () => {
      await prisma.stockItem.updateMany({
        where: { variantId: negative.id },
        data: { onHand: 5 },
      });
      const first = await countedCount({});
      const open = await prisma.inventoryCount.findUniqueOrThrow({
        where: { id: first },
        select: { countNumber: true },
      });
      await assert.rejects(
        service.createCount(userId),
        (error: unknown) =>
          error instanceof ConflictException &&
          error.message.includes(open.countNumber),
      );
      await service.applyCorrection(first, userId);
      const next = await startedCount();
      await upload(next, {});
      await service.applyCorrection(next, userId);
    });

    it("closes with nothing changed: the count is corrected and its movement has a number", async () => {
      // independent of the case above: our negative variant stands at 5 whatever that case left (a count cannot be negative)
      await prisma.stockItem.updateMany({
        where: { variantId: negative.id },
        data: { onHand: 5 },
      });
      const id = await countedCount({});
      await service.applyCorrection(id, userId);
      const movement = await prisma.stockMovement.findFirstOrThrow({
        where: { referenceType: "InventoryCount", referenceId: id },
        select: { movementNumber: true },
      });
      assert.match(movement.movementNumber, /^KORR-/);
      assert.equal(
        (await prisma.inventoryCount.findUniqueOrThrow({ where: { id } }))
          .status,
        "CORRECTED",
      );
    });

    /*
      A DUPLA KATTINTÁS TISZTA 409-ET AD (leltár-átnézés 15. pont), A SZOLGÁLTATÁSON ÁT, AHOGY A FELÜLET HÍVJA, MINDKÉT ÁGON: egy
      eltérő tétellel és „semmi nem változott”. MI PIROSÍT: a vesztes hívás nem ConflictException (nyers adatbázis- vagy Prisma-hiba,
      a felületen 500), vagy mindkettő sikeres.
    */
    for (const [label, change] of [
      ["with a changed line", true],
      ["with nothing changed", false],
    ] as const)
      it(`a double click on the close ${label}: one closes, the other is a clean conflict`, async () => {
        await prisma.stockItem.updateMany({
          where: { variantId: negative.id },
          data: { onHand: 5 },
        });
        const id = await countedCount(change ? { [negative.sku]: 7 } : {});
        const outcomes = await Promise.allSettled([
          service.applyCorrection(id, userId),
          service.applyCorrection(id, userId),
        ]);
        assert.equal(
          outcomes.filter((outcome) => outcome.status === "fulfilled").length,
          1,
        );
        const lost = outcomes.find(
          (outcome): outcome is PromiseRejectedResult =>
            outcome.status === "rejected",
        );
        assert.ok(
          lost?.reason instanceof ConflictException,
          `the second close: ${String(lost?.reason?.constructor?.name)} ${String(lost?.reason?.code)} ${String(lost?.reason?.message).split("\n").slice(-2).join(" ")}`,
        );
      });

    /*
      KÉT EGYSZERRE INDULÓ LEZÁRÁS (dupla kattintás, két ember): az abszolút lezárás után a második hívásnak nincs eltérése, ezért
      a mozgás kulcsa önmagában nem fogná meg. A párhuzamos párt a Serializable elkülönítés is megfogja, a később érkező második
      hívást (a szolgáltatás őrén túl, közvetlenül a tárolón) csak a tranzakción belüli állapot-őr. MI PIROSÍT: mindkettő sikeres,
      a később érkező hívás nem bukik, vagy egynél több korrekciós mozgás keletkezik.
    */
    it("two closes at once, and one more after: exactly one succeeds, and one correction movement is posted", async () => {
      await prisma.stockItem.updateMany({
        where: { variantId: negative.id },
        data: { onHand: -1 },
      });
      const id = await countedCount({ [negative.sku]: 5 });
      const repository = new InventoryCountRepository();
      const outcomes = await Promise.allSettled([
        repository.applyCorrection(id, userId),
        repository.applyCorrection(id, userId),
      ]);
      assert.equal(
        outcomes.filter((outcome) => outcome.status === "fulfilled").length,
        1,
      );
      await assert.rejects(
        repository.applyCorrection(id, userId),
        (error: unknown) => error instanceof ConflictException,
      );
      assert.equal(
        await prisma.stockMovement.count({
          where: { referenceType: "InventoryCount", referenceId: id },
        }),
        1,
      );
      const stock = await prisma.stockItem.findFirstOrThrow({
        where: { variantId: negative.id, locationId: null, lotId: null },
        select: { onHand: true },
      });
      assert.equal(stock.onHand.toNumber(), 5);
    });

    /*
      A LEZÁRÁS ABSZOLÚT (Balázs, 2026-12-16 17:40 UTC): a leltár indítása után eladnak egyet, a polcon már a maradékot számolják.
      MI PIROSÍT: a korrekció az indításkori pillanatképhez mér, és az eladás kétszer vonódik le (10 -> 9 eladva, 9 számolva -> 8).
    */
    it("a sale after the start is not deducted twice: the stock ends at the counted value, and the line shows the stock at close", async () => {
      await prisma.stockItem.updateMany({
        where: { variantId: positive.id },
        data: { onHand: 10 },
      });
      const id = await startedCount();
      // the sale during the count, through the shared writer as every sale goes
      await prisma.$transaction((transaction) =>
        postInventoryMovement(transaction, {
          idempotencyKey: `${PREFIX}-SALE-${Date.now()}`,
          movementNumber: `${PREFIX}-SALE-${Date.now()}`,
          type: "SALE",
          warehouseId,
          referenceType: "Test",
          referenceId: id,
          performedById: userId,
          sourceProcess: "POS_SALE",
          lines: [
            {
              variantId: positive.id,
              sku: positive.sku,
              unit: "db",
              quantityDelta: new Prisma.Decimal(-1),
              syncToUnas: false,
            },
          ],
        }),
      );
      await upload(id, { [positive.sku]: 9 });
      const { movedLines } = await service.closePreview(id);
      await service.applyCorrection(
        id,
        userId,
        0,
        [],
        movedLines.map(movedLineKey),
      );

      const stock = await prisma.stockItem.findFirstOrThrow({
        where: { variantId: positive.id, locationId: null, lotId: null },
        select: { onHand: true },
      });
      assert.equal(stock.onHand.toNumber(), 9);
      const line = await prisma.inventoryCountLine.findFirstOrThrow({
        where: { inventoryCountId: id, variantId: positive.id },
        select: { expectedQty: true },
      });
      assert.equal(line.expectedQty.toNumber(), 9);
    });

    /*
      A LELTÁR CSAK AZ ÚJ BOLTBA MEGY (acrobot 78096, 2026-12-22): 10 volt, 7-et számolnak, utána a régi boltban eladnak egyet.
      Az eladás előtt kiderül, hogy a számolt 7 is téves volt: 5. A helyi készlet 4, a régi boltnak 9 megy ki. MI PIROSÍT: a zárás kiküldendő sort ír a régi bolt felé; az eladás utáni,
      abszolút szám magával viszi a leltár vagy a kézi javítás korrekcióját. Az ellenpróba küszöb nélkül: a zárás sort ír, a kézi
      javítás nem megy (a régi bolt nem kapná meg), és 6 megy ki.
    */
    for (const newShopOnly of [true, false])
      it(`${newShopOnly ? "from the set instant a close sends nothing to the old shop, and the next sale's number leaves the correction out" : "without the instant the close is queued for the old shop, and the next sale's number contains the correction"}`, async () => {
        const saved = process.env[NEW_SHOP_ONLY_FROM];
        try {
          if (newShopOnly)
            process.env[NEW_SHOP_ONLY_FROM] = new Date(
              Date.now() - 60_000,
            ).toISOString();
          else delete process.env[NEW_SHOP_ONLY_FROM];

          const old = await product(newShopOnly ? "REGI" : "REGIKI", 10);
          // an imported UNAS product: a count takes it only with its (non-package) snapshot
          const { productId } = await prisma.productVariant.findUniqueOrThrow({
            where: { id: old.id },
            select: { productId: true },
          });
          await prisma.product.update({
            where: { id: productId },
            data: {
              catalogAuthority: "UNAS",
              unasSnapshot: { create: { rawPayload: {} } },
            },
          });
          const id = await countedCount({ [old.sku]: 7 });
          await service.applyCorrection(id, userId);
          assert.equal(
            await prisma.unasStockSyncOutbox.count({
              where: { variantId: old.id },
            }),
            newShopOnly ? 0 : 1,
          );
          assert.equal(
            (
              await prisma.inventoryCountLine.findFirstOrThrow({
                where: { inventoryCountId: id, variantId: old.id },
                select: { syncStatus: true },
              })
            ).syncStatus,
            newShopOnly ? "OK" : "PENDING",
          );

          // a product the old shop has and the OS has no stock row of: no start to correct from (barracuda on #3846)
          const added = await product(newShopOnly ? "UJ" : "UJKI", 0);
          await prisma.stockItem.deleteMany({ where: { variantId: added.id } });
          await prisma.productVariant.update({
            where: { id: added.id },
            data: {
              unasReportedStock: 3,
              product: { update: { catalogAuthority: "UNAS" } },
            },
          });

          // the count was wrong about this one: put right by hand
          const correct = (variantId = old.id, from = 7) =>
            prisma.$transaction((transaction) =>
              postStockCorrection(
                transaction as unknown as StockCorrectionDatabase,
                {
                  variantId,
                  expectedOnHand: new Prisma.Decimal(from),
                  onHand: new Prisma.Decimal(5),
                  reason: "elszámolt darab",
                  actorUserId: userId,
                  warehouseId,
                },
              ),
            );
          if (newShopOnly) await correct();
          else
            await assert.rejects(
              correct(),
              (error: unknown) =>
                error instanceof StockCorrectionConflict &&
                error.code === "NOT_ACROPORA",
            );
          await assert.rejects(
            correct(added.id, 0),
            (error: unknown) =>
              error instanceof StockCorrectionConflict &&
              error.code === (newShopOnly ? "NO_BASELINE" : "NOT_ACROPORA"),
          );
          assert.deepEqual(
            [
              await prisma.stockItem.count({ where: { variantId: added.id } }),
              await prisma.stockMovementLine.count({
                where: { variantId: added.id },
              }),
            ],
            [0, 0],
          );
          assert.equal(
            await prisma.unasStockSyncOutbox.count({
              where: { variantId: old.id },
            }),
            newShopOnly ? 0 : 1,
          );

          // the sale from the old shop, after the close; claimed by its own reference, so no other suite's row is touched
          await prisma.$transaction((transaction) =>
            postInventoryMovement(transaction, {
              idempotencyKey: `${old.sku}-SALE`,
              movementNumber: `${old.sku}-SALE`,
              type: "SALE",
              warehouseId,
              referenceType: "Test",
              referenceId: id,
              performedById: userId,
              sourceProcess: "UNAS_ORDER_IMPORT",
              lines: [
                {
                  variantId: old.id,
                  sku: old.sku,
                  unit: "db",
                  quantityDelta: new Prisma.Decimal(-1),
                  syncToUnas: true,
                },
              ],
            }),
          );
          const sent: Array<{ sku: string; qty: string }> = [];
          const summary = await new UnasStockSyncOutboxService(
            new UnasStockSyncOutboxRepository(),
            {
              setStock: async (
                _token: string,
                input: { sku: string; qty: string },
              ) => {
                sent.push({ sku: input.sku, qty: input.qty });
              },
            } as never,
            {} as never,
          ).processForUnasOrder(id, "test-token");
          assert.equal(summary.succeeded, 1);
          assert.deepEqual(sent, [
            { sku: old.sku, qty: newShopOnly ? "9" : "6" },
          ]);
          const stock = await prisma.stockItem.findFirstOrThrow({
            where: { variantId: old.id, locationId: null, lotId: null },
            select: { onHand: true },
          });
          assert.equal(stock.onHand.toNumber(), newShopOnly ? 4 : 6);
        } finally {
          if (saved === undefined) delete process.env[NEW_SHOP_ONLY_FROM];
          else process.env[NEW_SHOP_ONLY_FROM] = saved;
        }
      });

    /*
      A LELTÁR KÖZBEN FELVETT TERMÉK (leltár-átnézés 18. pont, acrobot 75670). MI PIROSÍT: a később felvett termék nem kerül be;
      a kiinduló készlet nem a felvételkori; a sor nem mondja meg, ki és mikor vette fel; a második kattintás duplikál; az
      indításkori sorok is felvettnek látszanak; a lezárt leltárba is felvehető.
    */
    it("adds a product created during the count with its stock at that moment, marked, once; not on a closed count", async () => {
      const id = await startedCount();
      const later = await product("LATER", 4);
      const before = Date.now();
      assert.ok((await service.missingLineCount(id)).count >= 1);
      // the stock moved after the product was created: the line takes the stock at the click
      await prisma.stockItem.updateMany({
        where: { variantId: later.id },
        data: { onHand: 6 },
      });
      const first = await service.addMissingLines(id, userId);
      assert.ok(first.count >= 1);
      const added = await prisma.inventoryCountLine.findFirstOrThrow({
        where: { inventoryCountId: id, variantId: later.id },
        select: { expectedQty: true, addedById: true, addedAt: true },
      });
      assert.equal(added.expectedQty.toNumber(), 6);
      assert.equal(added.addedById, userId);
      assert.ok(added.addedAt && added.addedAt.getTime() >= before - 1000);
      assert.equal(
        first.detail.lines.find((line) => line.sku === later.sku)?.addedByName,
        `${PREFIX} aktor`,
      );
      // a line made at the start is not marked as added
      const original = await prisma.inventoryCountLine.findFirstOrThrow({
        where: { inventoryCountId: id, variantId: positive.id },
        select: { addedAt: true },
      });
      assert.equal(original.addedAt, null);

      // a second click adds nothing, and there is one line for the product
      assert.equal((await service.addMissingLines(id, userId)).count, 0);
      assert.equal((await service.missingLineCount(id)).count, 0);
      assert.equal(
        await prisma.inventoryCountLine.count({
          where: { inventoryCountId: id, variantId: later.id },
        }),
        1,
      );

      await upload(id, {});
      await service.applyCorrection(id, userId);
      await assert.rejects(
        service.addMissingLines(id, userId),
        (error: unknown) => error instanceof ConflictException,
      );
    });

    /*
      A MOZGÁSSOR IRÁNYA MEGMARAD (leltár-átnézés 17. pont, acrobot 75668). Eddig a sor mennyisége abszolút volt, és a lezárás
      ADJUSTMENT-je után a készlet-egyeztetés a változatot „nem bizonyítható”-nak jelölte. MI PIROSÍT: az előjeles mennyiség hiányzik
      vagy rossz irányú; az egyeztetés a jelölt sor mellett sem tud összegezni; egy régi, előjel nélküli sor bizonyíthatóvá válik.
    */
    it("a close's adjustment keeps its direction, so the reconciliation sums it; an old unsigned line stays unprovable", async () => {
      await prisma.stockItem.updateMany({
        where: { variantId: negative.id },
        data: { onHand: 5 },
      });
      await prisma.stockItem.updateMany({
        where: { variantId: positive.id },
        data: { onHand: 10 },
      });
      const id = await countedCount({ [negative.sku]: 8, [positive.sku]: 7 });
      await service.applyCorrection(id, userId);
      const lineOf = (variantId: string) =>
        prisma.stockMovementLine.findFirstOrThrow({
          where: {
            variantId,
            movement: { referenceType: "InventoryCount", referenceId: id },
          },
          select: { quantity: true, signedQuantity: true },
        });
      const up = await lineOf(negative.id);
      const down = await lineOf(positive.id);
      // the absolute column is unchanged for its readers; the new one carries the direction
      assert.deepEqual(
        [up.quantity.toNumber(), up.signedQuantity?.toNumber()],
        [3, 3],
      );
      assert.deepEqual(
        [down.quantity.toNumber(), down.signedQuantity?.toNumber()],
        [3, -3],
      );

      const reconciliation = new StockReconciliationRepository();
      const stockItemId = (
        await prisma.stockItem.findFirstOrThrow({
          where: { variantId: positive.id, locationId: null, lotId: null },
          select: { id: true },
        })
      ).id;
      const ledger = await prisma.stockMovementLine.findMany({
        where: {
          variantId: positive.id,
          movement: { sourceWarehouseId: warehouseId },
        },
        select: { signedQuantity: true },
      });
      const row = await reconciliation.reconcileByStockItemId(stockItemId);
      assert.equal(row?.ledgerProvable, true);
      assert.equal(
        Number(row?.ledgerExpectedOnHand),
        ledger.reduce(
          (sum, line) => sum + (line.signedQuantity?.toNumber() ?? 0),
          0,
        ),
      );

      // a line written before the column (no signed quantity): the type decides, and an ADJUSTMENT stays unprovable
      const legacy = `${PREFIX}-LEGACY-${Date.now()}`;
      countIds.push(legacy);
      await prisma.stockMovement.create({
        data: {
          movementNumber: legacy,
          type: "ADJUSTMENT",
          status: "POSTED",
          sourceWarehouseId: warehouseId,
          referenceType: "Test",
          referenceId: legacy,
          occurredAt: new Date(),
          lines: {
            create: { variantId: positive.id, quantity: 1, unit: "db" },
          },
        },
      });
      assert.equal(
        (await reconciliation.reconcileByStockItemId(stockItemId))
          ?.ledgerProvable,
        false,
      );
    });

    /*
      LELTÁR ELVETÉSE = TÖRLÉSE (acrobot 75691, Balázs 2026-12-17 09:24 UTC, acrobot 75930). MI PIROSÍT: az elvetés a készlethez
      vagy a mozgásokhoz nyúl; a leltár vagy a tételei megmaradnak; a lista még mutatja; nem marad auditsor (szám, ki, hány tétel);
      utána sem indul új leltár; a törölt még szerkeszthető, lezárható vagy újra elvethető; a lezárt elvethető.
    */
    it("discards an open count by deleting it with its lines, without touching the stock, leaving an audit row", async () => {
      await prisma.stockItem.updateMany({
        where: { variantId: positive.id },
        data: { onHand: 10 },
      });
      const id = await countedCount({ [positive.sku]: 4 });
      const lineCount = await prisma.inventoryCountLine.count({
        where: { inventoryCountId: id },
      });
      const { countNumber } = await prisma.inventoryCount.findUniqueOrThrow({
        where: { id },
        select: { countNumber: true },
      });
      const line = await prisma.inventoryCountLine.findFirstOrThrow({
        where: { inventoryCountId: id, variantId: positive.id },
        select: { id: true },
      });
      const countedBefore = await prisma.inventoryCountLine.count({
        where: { inventoryCountId: id, countedQty: { not: null } },
      });
      const answer = await service.discard(id, userId);
      assert.deepEqual(answer, { deleted: true, countNumber });
      // the count and its lines are gone, and the list does not show it
      assert.equal(await prisma.inventoryCount.count({ where: { id } }), 0);
      assert.equal(
        await prisma.inventoryCountLine.count({
          where: { inventoryCountId: id },
        }),
        0,
      );
      // an older discarded count (a DISCARDED row from before the deletion) is not listed either
      const old = await prisma.inventoryCount.create({
        data: {
          countNumber: `${PREFIX}-REGI-ELVETETT`,
          warehouseId,
          status: "DISCARDED",
        },
        select: { id: true },
      });
      countIds.push(old.id);
      const listed = await service.list({ page: 1, pageSize: 100 } as never);
      assert.equal(
        listed.items.some((item) => item.id === id || item.id === old.id),
        false,
      );
      // the trace: number, status, lines, counted lines, who
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: {
          entityType: "InventoryCount",
          entityId: id,
          action: "inventory_count.discarded",
        },
        select: { userId: true, metadata: true },
      });
      assert.equal(audit.userId, userId);
      assert.deepEqual(
        {
          countNumber: (audit.metadata as Record<string, unknown>).countNumber,
          lines: (audit.metadata as Record<string, unknown>).lines,
          countedLines: (audit.metadata as Record<string, unknown>)
            .countedLines,
        },
        { countNumber, lines: lineCount, countedLines: countedBefore },
      );
      // the stock and the movements are untouched
      const stock = await prisma.stockItem.findFirstOrThrow({
        where: { variantId: positive.id, locationId: null, lotId: null },
        select: { onHand: true },
      });
      assert.equal(stock.onHand.toNumber(), 10);
      assert.equal(
        await prisma.stockMovement.count({
          where: { referenceType: "InventoryCount", referenceId: id },
        }),
        0,
      );

      // gone for edits, for the close and for a second discard
      for (const attempt of [
        () => service.updateLineCount(id, line.id, 5, userId),
        () => service.applyCorrection(id, userId),
        () => service.discard(id, userId),
      ])
        await assert.rejects(
          attempt(),
          (error: unknown) =>
            error instanceof NotFoundException ||
            error instanceof ConflictException,
        );

      // a new one starts; a closed one cannot be discarded
      const next = await startedCount();
      await upload(next, {});
      await service.applyCorrection(next, userId);
      await assert.rejects(
        service.discard(next, userId),
        (error: unknown) => error instanceof ConflictException,
      );
    });
  },
);
