import "reflect-metadata";

import { nincsMaradek } from "../common/takaritas-leltar.js";

import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import ExcelJS from "exceljs";
import { ConflictException } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { InventoryCountRepository } from "./inventory-count.repository.js";
import { InventoryCountService } from "./inventory-count.service.js";
import { InventoryCountXlsx } from "./inventory-count-xlsx.js";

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

    /** Starts a count, fills the template (`counted` by SKU, else the expected value) and uploads it; the count's id. */
    async function countedCount(counted: Record<string, number>) {
      const created = await service.createCount(userId);
      countIds.push(created.id);
      const { buffer } = await service.exportTemplate(created.id);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(buffer as unknown as ArrayBuffer);
      book.worksheets[0]!.eachRow((row, n) => {
        if (n === 1) return;
        const sku = String(row.getCell(1).value);
        row.getCell(4).value =
          counted[sku] ?? Number(row.getCell(3).value ?? 0);
      });
      await service.uploadCounts(
        created.id,
        Buffer.from(await book.xlsx.writeBuffer()),
      );
      return created.id;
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
      await prisma.stockMovement.deleteMany({
        where: {
          referenceType: "InventoryCount",
          referenceId: { in: countIds },
        },
      });
      await prisma.inventoryCount.deleteMany({
        where: { id: { in: countIds } },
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
  },
);
