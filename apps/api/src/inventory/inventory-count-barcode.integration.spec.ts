import "reflect-metadata";

import { nincsMaradek } from "../common/takaritas-leltar.js";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import ExcelJS from "exceljs";
import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { eanCheckDigitValid } from "../products/barcode.util.js";
import { InventoryCountRepository } from "./inventory-count.repository.js";
import { InventoryCountService } from "./inventory-count.service.js";
import { InventoryCountXlsx } from "./inventory-count-xlsx.js";

/**
 * VONALKÓD A LELTÁRBAN, CSAK HOZZÁADÁS (os-leltar-s4, acrobot 75490), VALÓDI ADATBÁZISON. MI PIROSÍT: a vonalkód nélküli változat
 * kódja nem elsődleges; a más kódú változat kódja lecserélődik vagy elsődleges lesz; másik változat kódja (akár vezető nulla nélküli
 * írásmóddal) átkerül; a hibás ellenőrző számú EAN beíródik; a felvett sor forrása, felvevője vagy auditsora hiányzik; a lap
 * Vonalkód oszlopa nem ír, vagy a meg nem számolt sorét kihagyja; a lezárt leltárhoz még felvehető kód.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "LELTARVK";
const AUDIT_ACTION = "product-barcode.added-from-inventory-count";

/** a valid EAN-13 from a 12-digit body, unique per run */
function ean13(body12: string): string {
  for (let digit = 0; digit <= 9; digit += 1)
    if (eanCheckDigitValid(`${body12}${digit}`)) return `${body12}${digit}`;
  throw new Error("no check digit");
}

describe(
  "vonalkód felvétele a leltárban",
  { skip: gate.mode === "skip" },
  () => {
    const service = new InventoryCountService(
      new InventoryCountRepository(),
      new InventoryCountXlsx(),
    );
    const run = String(Date.now()).slice(-8);
    // a 0-prefixed body: the UPC-A spelling (the 13 digits without the leading 0) is the same GTIN
    const ownedByOther = ean13(`0${run}099`);
    const existingOnB = `${PREFIX}${run}B`;
    let userId = "";
    let countId = "";
    let warehouseCreated = false;
    let warehouseId = "";
    const variant: Record<"a" | "b" | "c" | "d" | "e", string> = {
      a: "",
      b: "",
      c: "",
      d: "",
      e: "",
    };
    const sku: Record<keyof typeof variant, string> = {
      a: "",
      b: "",
      c: "",
      d: "",
      e: "",
    };

    async function product(tag: keyof typeof variant, codes: string[]) {
      const code = `${PREFIX}-${tag}-${run}`;
      const created = await prisma.product.create({
        data: {
          name: `${PREFIX} ${tag}`,
          catalogAuthority: "ACROPORA",
          variants: {
            create: {
              sku: code,
              barcodes: {
                create: codes.map((barcode, index) => ({
                  code: barcode,
                  isPrimary: index === 0,
                })),
              },
            },
          },
        },
        select: { variants: { select: { id: true } } },
      });
      variant[tag] = created.variants[0]!.id;
      sku[tag] = code;
    }

    const lineOf = async (tag: keyof typeof variant) =>
      (
        await prisma.inventoryCountLine.findFirstOrThrow({
          where: { inventoryCountId: countId, variantId: variant[tag] },
          select: { id: true },
        })
      ).id;

    const barcodesOf = (tag: keyof typeof variant) =>
      prisma.productBarcode.findMany({
        where: { variantId: variant[tag] },
        orderBy: [{ isPrimary: "desc" }, { code: "asc" }],
        select: {
          code: true,
          isPrimary: true,
          type: true,
          source: true,
          verifiedById: true,
          verifiedAt: true,
        },
      });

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
      await product("a", []);
      await product("b", [existingOnB]);
      await product("c", [ownedByOther]);
      await product("d", []);
      await product("e", []);
      countId = (await service.createCount(userId)).id;
    });

    after(async () => {
      const barcodeIds = (
        await prisma.productBarcode.findMany({
          where: { variant: { sku: { startsWith: PREFIX } } },
          select: { id: true },
        })
      ).map((row) => row.id);
      await prisma.auditLog.deleteMany({
        where: { action: AUDIT_ACTION, entityId: { in: barcodeIds } },
      });
      await prisma.inventoryCount.deleteMany({ where: { id: countId } });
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
        {
          nev: "a suite auditsorai bent maradtak",
          darab: await prisma.auditLog.count({
            where: { action: AUDIT_ACTION, entityId: { in: barcodeIds } },
          }),
        },
      ]);
    });

    it("the detail carries each line's barcodes, the primary first", async () => {
      const detail = await service.getDetail(countId);
      const bySku = new Map(detail.lines.map((line) => [line.sku, line]));
      assert.deepEqual(bySku.get(sku.a)?.barcodes, []);
      assert.deepEqual(bySku.get(sku.b)?.barcodes, [existingOnB]);
    });

    it("a line without a barcode gets its first, primary, recorded as the count's, with the user, the time and an audit row", async () => {
      const code = ean13(`59${run}01`);
      const detail = await service.addLineBarcode(
        countId,
        await lineOf("a"),
        ` ${code}\n`,
        userId,
      );
      const rows = await barcodesOf("a");
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.code, code);
      assert.equal(rows[0]!.isPrimary, true);
      assert.equal(rows[0]!.type, "EAN13");
      assert.equal(rows[0]!.source, "INVENTORY_COUNT");
      assert.equal(rows[0]!.verifiedById, userId);
      assert.ok(rows[0]!.verifiedAt);
      assert.deepEqual(
        detail.lines.find((line) => line.sku === sku.a)?.barcodes,
        [code],
      );
      const audit = await prisma.auditLog.findMany({
        where: { action: AUDIT_ACTION, userId },
        select: { metadata: true },
      });
      assert.equal(audit.length, 1);
      assert.deepEqual(
        {
          code: (audit[0]!.metadata as Record<string, unknown>).code,
          via: (audit[0]!.metadata as Record<string, unknown>).via,
          inventoryCountId: (audit[0]!.metadata as Record<string, unknown>)
            .inventoryCountId,
        },
        { code, via: "line", inventoryCountId: countId },
      );

      // the same code again writes nothing
      await service.addLineBarcode(countId, await lineOf("a"), code, userId);
      assert.equal((await barcodesOf("a")).length, 1);
    });

    it("a line that has a barcode gets a second one; the existing stays primary", async () => {
      await service.addLineBarcode(
        countId,
        await lineOf("b"),
        "belso42",
        userId,
      );
      assert.deepEqual(
        (await barcodesOf("b")).map((row) => [
          row.code,
          row.isPrimary,
          row.type,
        ]),
        [
          [existingOnB, true, null],
          ["BELSO42", false, "INTERNAL"],
        ],
      );
    });

    it("another variant's code is refused in either GTIN spelling, and a wrong check digit too; nothing is written", async () => {
      for (const code of [ownedByOther, ownedByOther.slice(1)])
        await assert.rejects(
          service.addLineBarcode(countId, await lineOf("d"), code, userId),
          (error: Error) =>
            error.constructor.name === "ConflictException" &&
            error.message.includes(sku.c),
        );
      const wrong = ean13(`59${run}02`);
      const broken = `${wrong.slice(0, 12)}${(Number(wrong[12]) + 1) % 10}`;
      await assert.rejects(
        service.addLineBarcode(countId, await lineOf("d"), broken, userId),
        (error: Error) => error.constructor.name === "BadRequestException",
      );
      assert.deepEqual(await barcodesOf("d"), []);
      assert.deepEqual(
        (await barcodesOf("c")).map((row) => row.code),
        [ownedByOther],
      );
    });

    it("the sheet's Vonalkód column adds codes, an uncounted row's too, and lists what it refused", async () => {
      const { buffer } = await service.exportTemplate(countId);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(buffer as unknown as ArrayBuffer);
      const sheet = book.worksheets[0]!;
      assert.equal(sheet.getRow(1).getCell(6).value, "Vonalkód");
      const fromSheet = ean13(`59${run}03`);
      let rowOfD = 0;
      let rowOfE = 0;
      sheet.eachRow((row, n) => {
        const code = String(row.getCell(1).value);
        if (code === sku.b)
          assert.equal(
            row.getCell(6).value,
            existingOnB,
            "B's primary is on the sheet",
          );
        if (code === sku.d) {
          rowOfD = n;
          row.getCell(4).value = 3;
          row.getCell(6).value = fromSheet;
        }
        if (code === sku.e) {
          rowOfE = n;
          // not counted (the cell cleared), only scanned
          row.getCell(4).value = null;
          row.getCell(6).value = ownedByOther;
        }
      });

      const result = await service.uploadCounts(
        countId,
        Buffer.from(await book.xlsx.writeBuffer()),
        userId,
      );

      assert.deepEqual(result.addedBarcodes, [
        { sku: sku.d, row: rowOfD, code: fromSheet },
      ]);
      assert.deepEqual(
        result.rejectedBarcodes?.map(({ sku: rowSku, row, code }) => ({
          sku: rowSku,
          row,
          code,
        })),
        [{ sku: sku.e, row: rowOfE, code: ownedByOther }],
      );
      const d = await barcodesOf("d");
      assert.deepEqual(
        d.map((row) => [row.code, row.isPrimary, row.source, row.verifiedById]),
        [[fromSheet, true, "INVENTORY_COUNT", userId]],
      );
      assert.deepEqual(
        result.detail.lines.find((line) => line.sku === sku.d)?.barcodes,
        [fromSheet],
        "the answer already shows the new code",
      );
      // the codes already there (A's, B's) wrote nothing new
      assert.equal((await barcodesOf("a")).length, 1);
      assert.equal((await barcodesOf("b")).length, 2);
    });

    it("a closed count takes no barcode", async () => {
      await prisma.inventoryCount.update({
        where: { id: countId },
        data: { status: "CORRECTED" },
      });
      await assert.rejects(
        service.addLineBarcode(
          countId,
          await lineOf("e"),
          ean13(`59${run}04`),
          userId,
        ),
        (error: Error) => error.constructor.name === "ConflictException",
      );
      assert.deepEqual(await barcodesOf("e"), []);
    });
  },
);
