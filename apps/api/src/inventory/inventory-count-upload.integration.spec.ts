import "reflect-metadata";

import { nincsMaradek } from "../common/takaritas-leltar.js";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import ExcelJS from "exceljs";
import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { InventoryCountRepository } from "./inventory-count.repository.js";
import { InventoryCountService } from "./inventory-count.service.js";
import { InventoryCountXlsx } from "./inventory-count-xlsx.js";

/**
 * KÉT EMBER, UGYANAZ A LEVÉL (os-leltar-s1, acrobot 75427, a B út), VALÓDI ADATBÁZISON. A leltárív 0-val töltődik (Balázs, 2026-10-07:
 * a kihagyott polc 0 legyen), és eddig egy visszatöltött teljes lap a másik ember közben beírt számait is felülírta. MI PIROSÍT: a lap
 * változatlan sora felülírja, amit a letöltés óta más beírt; a lap szándékosan beírt száma nem íródik be; a senki által ki nem töltött
 * sor nem 0 lesz; a visszatöltés nem mondja meg, melyik sor maradt meg.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "LELTARFEL";

describe(
  "a leltárív visszatöltése, két emberrel",
  { skip: gate.mode === "skip" },
  () => {
    const service = new InventoryCountService(
      new InventoryCountRepository(),
      new InventoryCountXlsx(),
    );
    let userId = "";
    let countId = "";
    const sku = { x: "", y: "", z: "" };
    // the main warehouse is the oldest one (`ensureMainWarehouse`); one this suite had to create must go, or a later suite that
    // makes its own warehouse finds that one is not the main one (the UNAS order sync suite did, on the CI, after #3558's suite)
    let warehouseCreated = false;
    let warehouseId = "";
    let stockItemsBefore = new Set<string>();

    async function product(tag: string, onHand: number) {
      const code = `${PREFIX}-${tag}-${Date.now()}`;
      const created = await prisma.product.create({
        data: {
          name: `${PREFIX} ${tag}`,
          catalogAuthority: "ACROPORA",
          variants: { create: { sku: code } },
        },
        select: { variants: { select: { id: true } } },
      });
      await prisma.stockItem.create({
        data: { variantId: created.variants[0]!.id, warehouseId, onHand },
      });
      return code;
    }

    async function sheetOf(id: string) {
      const { buffer } = await service.exportTemplate(id);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(buffer as unknown as ArrayBuffer);
      return book;
    }

    function fill(book: ExcelJS.Workbook, counted: Record<string, number>) {
      book.worksheets[0]!.eachRow((row, n) => {
        if (n === 1) return;
        const code = String(row.getCell(1).value);
        if (code in counted) row.getCell(4).value = counted[code]!;
      });
    }

    const countedOf = async (code: string) =>
      (
        await prisma.inventoryCountLine.findFirstOrThrow({
          where: { inventoryCountId: countId, variant: { sku: code } },
          select: { countedQty: true },
        })
      ).countedQty?.toNumber() ?? null;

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
      sku.x = await product("X", 3);
      sku.y = await product("Y", 4);
      sku.z = await product("Z", 9);
      countId = (await service.createCount(userId)).id;
    });

    after(async () => {
      // the close's movement and the stock rows it made for other suites' variants: neither cascades
      await prisma.stockMovement.deleteMany({
        where: { referenceType: "InventoryCount", referenceId: countId },
      });
      await prisma.inventoryCount.deleteMany({ where: { id: countId } });
      const made = (
        await prisma.stockItem.findMany({
          select: {
            id: true,
            variantId: true,
            variant: { select: { product: { select: { name: true } } } },
          },
        })
      ).filter(
        (row) =>
          !stockItemsBefore.has(row.id) ||
          row.variant.product.name.startsWith(PREFIX),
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
          nev: "a suite leltára bent maradt",
          darab: await prisma.inventoryCount.count({ where: { id: countId } }),
        },
        {
          nev: "a suite termékei bent maradtak",
          darab: await prisma.product.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    /*
      KI ÉS MIKOR SZÁMOLTA (leltár-átnézés 7. pont). MI PIROSÍT: a feltöltés vagy a felületi mentés nem írja a számolót és az időt;
      a változatlanul hagyott sor felülírja a korábbi számolót; a részletek nem adják vissza a nevet.
    */
    it("records who wrote each count and when: the uploader for the sheet's rows, the saver for a line", async () => {
      const second = (
        await prisma.user.create({
          data: {
            email: `${PREFIX.toLowerCase()}-second@example.invalid`,
            displayName: `${PREFIX} masodik`,
            role: "OWNER",
          },
          select: { id: true },
        })
      ).id;
      const before = Date.now();
      const sheet = await sheetOf(countId);
      fill(sheet, { [sku.x]: 2 });
      await service.uploadCounts(
        countId,
        Buffer.from(await sheet.xlsx.writeBuffer()),
        userId,
      );
      const lineOf = (code: string) =>
        prisma.inventoryCountLine.findFirstOrThrow({
          where: { inventoryCountId: countId, variant: { sku: code } },
          select: { id: true, countedById: true, countedAt: true },
        });
      const x = await lineOf(sku.x);
      assert.equal(x.countedById, userId);
      assert.ok(x.countedAt && x.countedAt.getTime() >= before - 1000);

      // a line that is not this count's is a 404 by the light read (stock-take review point 11), and nothing is written
      await assert.rejects(
        service.updateLineCount(countId, "not-a-line-of-this-count", 6, second),
        (error: Error) => error.constructor.name === "NotFoundException",
      );
      const detail = await service.updateLineCount(
        countId,
        (await lineOf(sku.y)).id,
        6,
        second,
      );
      assert.equal((await lineOf(sku.y)).countedById, second);
      assert.equal(
        detail.lines.find((line) => line.sku === sku.y)?.countedByName,
        `${PREFIX} masodik`,
      );
      assert.equal(
        detail.lines.find((line) => line.sku === sku.x)?.countedByName,
        `${PREFIX} aktor`,
      );

      // the same sheet again: X is unchanged (2), so its counter stays the uploader, not a re-upload's
      await service.uploadCounts(
        countId,
        Buffer.from(await sheet.xlsx.writeBuffer()),
        second,
      );
      assert.equal((await lineOf(sku.x)).countedById, userId);
    });

    it("an untouched row does not overwrite what the other person wrote since; a written one does; an uncounted one is 0", async () => {
      // both download the same count at the same time
      const sheetA = await sheetOf(countId);
      const sheetB = await sheetOf(countId);

      // B counts X and uploads the whole sheet (Y and Z left at the template's 0)
      fill(sheetB, { [sku.x]: 7 });
      await service.uploadCounts(
        countId,
        Buffer.from(await sheetB.xlsx.writeBuffer()),
        userId,
      );
      assert.equal(await countedOf(sku.x), 7);

      // A counts Y, leaves X as it was at download (0), and uploads
      fill(sheetA, { [sku.y]: 4 });
      const result = await service.uploadCounts(
        countId,
        Buffer.from(await sheetA.xlsx.writeBuffer()),
        userId,
      );

      assert.equal(await countedOf(sku.x), 7, "B's 7 stays");
      assert.equal(await countedOf(sku.y), 4, "A's 4 is written");
      assert.equal(
        await countedOf(sku.z),
        0,
        "a row nobody counted is 0 (2026-10-07)",
      );
      assert.deepEqual(
        (result.keptRows ?? []).map((row) => row.sku),
        [sku.x],
      );

      // and the close (absolute, #3558): every line ends at its count, the one nobody counted at 0
      // (confirmed with the window's number: other suites' stock in the shared database is on this sheet at 0 too, ffe35453)
      await service.applyCorrection(
        countId,
        userId,
        (await service.closePreview(countId)).zeroedLines,
      );
      const stock = new Map(
        (
          await prisma.stockItem.findMany({
            where: {
              variant: { sku: { in: [sku.x, sku.y, sku.z] } },
              locationId: null,
              lotId: null,
            },
            select: { onHand: true, variant: { select: { sku: true } } },
          })
        ).map((row) => [row.variant.sku, row.onHand.toNumber()]),
      );
      assert.deepEqual(
        [sku.x, sku.y, sku.z].map((code) => stock.get(code)),
        [7, 4, 0],
      );
    });
  },
);
