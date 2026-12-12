import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { nincsMaradek } from "../common/takaritas-leltar.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { ProductRepository, StockRuleConflict } from "./product.repository.js";

const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

/**
 * A HELYI TERMÉK KÉSZLETKEZELÉSÉNEK ÉS MÉRTÉKEGYSÉGÉNEK SZABÁLYA, VALÓDI ADATBÁZISON (acrobot 71044, kártya 94f8e5d0).
 *
 * Miért integrációs teszt: a szabály tiszta függvény, de a TÉNYEIT (nem nulla készlet vagy foglalás, készletmozgás-sor, pénztári eladás-sor) Prisma-kérdések adják a termék változatain keresztül, és
 * egy hamis tranzakció csak azt méri, hogy a kérdés ELINDUL, nem azt, hogy egy valódi sorra a jó választ adja. Mind a négy ág egy valódi sorral.
 *
 * A KONTROLLOK NEM DÍSZEK: az üres termék átkapcsolása sikerül (enélkül a tiltások bármitől jöhetnének), és egy MÁSIK termék készlete, mozgása és eladása ugyanabban a suite-ban nem érinti az
 * első termék szabályát (a kérdés a termék változataira szűr, nem az egész táblára).
 */
const PREFIX = `stock-rules-${Date.now()}`;
const WAREHOUSE = `${PREFIX}-wh`;

let sequence = 0;

/** Egy helyi (OS-ben felvett), Acropora-gazdájú termék egy változattal. */
async function newProduct(stockTracked: boolean) {
  sequence += 1;
  const id = `${PREFIX}-p${sequence}`;
  const product = await prisma.product.create({
    data: {
      id,
      name: `${PREFIX} termék ${sequence}`,
      origin: "LOCAL",
      catalogAuthority: "ACROPORA",
      stockTracked,
      variants: {
        create: { sku: `${PREFIX}-sku${sequence}`, unit: "db" },
      },
    },
    include: { variants: true },
  });
  return { id, variantId: product.variants[0]!.id };
}

async function addStock(
  variantId: string,
  onHand: string,
  reserved: string,
): Promise<void> {
  await prisma.stockItem.create({
    data: {
      variantId,
      warehouseId: WAREHOUSE,
      onHand: new Prisma.Decimal(onHand),
      reserved: new Prisma.Decimal(reserved),
    },
  });
}

async function addMovement(variantId: string): Promise<void> {
  sequence += 1;
  await prisma.stockMovement.create({
    data: {
      movementNumber: `${PREFIX}-mv${sequence}`,
      type: "ADJUSTMENT",
      status: "POSTED",
      occurredAt: new Date(),
      lines: {
        create: { variantId, quantity: new Prisma.Decimal(1), unit: "db" },
      },
    },
  });
}

async function addPosSale(variantId: string): Promise<void> {
  sequence += 1;
  await prisma.salesOrder.create({
    data: {
      orderNumber: `${PREFIX}-so${sequence}`,
      channel: "POS",
      lines: {
        create: {
          variantId,
          sku: `${PREFIX}-line`,
          description: "próba eladás",
          quantity: new Prisma.Decimal(1),
          unit: "db",
          unitNet: new Prisma.Decimal(1000),
          taxRate: new Prisma.Decimal(27),
          lineGross: new Prisma.Decimal(1270),
        },
      },
    },
  });
}

const repository = new ProductRepository();

/** A szabály kódja, amelyikkel az átkapcsolás elakad; `null`, ha átment. */
async function refusalOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (error instanceof StockRuleConflict) return error.code;
    throw error;
  }
}

describe(
  "A helyi termék készletkezelésének és mértékegységének szabálya, valódi adatbázison",
  { skip: !runIntegration },
  () => {
    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await prisma.warehouse.create({
        data: { id: WAREHOUSE, code: WAREHOUSE, name: `${PREFIX} raktár` },
      });
    });

    after(async () => {
      await prisma.salesOrder.deleteMany({
        where: { orderNumber: { startsWith: PREFIX } },
      });
      await prisma.stockMovement.deleteMany({
        where: { movementNumber: { startsWith: PREFIX } },
      });
      await prisma.domainEvent.deleteMany({
        where: { aggregateId: { startsWith: PREFIX } },
      });
      await prisma.stockItem.deleteMany({
        where: { warehouseId: WAREHOUSE },
      });
      await prisma.product.deleteMany({
        where: { id: { startsWith: PREFIX } },
      });
      await prisma.warehouse.deleteMany({ where: { id: WAREHOUSE } });
      nincsMaradek([
        {
          nev: "a suite terméke a takarítás után",
          darab: await prisma.product.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite készletmozgása a takarítás után",
          darab: await prisma.stockMovement.count({
            where: { movementNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite eladása a takarítás után",
          darab: await prisma.salesOrder.count({
            where: { orderNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite raktára a takarítás után",
          darab: await prisma.warehouse.count({ where: { id: WAREHOUSE } }),
        },
        {
          nev: "a suite domain eseménye a takarítás után",
          darab: await prisma.domainEvent.count({
            where: { aggregateId: { startsWith: PREFIX } },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    it("control: an empty stock-tracked product switches off, and the flag is stored", async () => {
      const { id } = await newProduct(true);
      assert.equal(
        await refusalOf(() => repository.setStockTracked(id, false, undefined)),
        null,
      );
      const stored = await prisma.product.findUnique({
        where: { id },
        select: { stockTracked: true },
      });
      assert.equal(stored?.stockTracked, false);
      // az átkapcsolás eseményt írt, egyet
      assert.equal(
        await prisma.domainEvent.count({
          where: { aggregateId: id, eventType: "product.stock-tracked.set" },
        }),
        1,
      );
    });

    it("refuses switching off while the on-hand quantity is not zero", async () => {
      const { id, variantId } = await newProduct(true);
      await addStock(variantId, "5", "0");
      assert.equal(
        await refusalOf(() => repository.setStockTracked(id, false)),
        "HAS_STOCK",
      );
      const stored = await prisma.product.findUnique({
        where: { id },
        select: { stockTracked: true },
      });
      assert.equal(stored?.stockTracked, true);
    });

    it("refuses switching off while only a reservation is not zero", async () => {
      const { id, variantId } = await newProduct(true);
      await addStock(variantId, "0", "3");
      assert.equal(
        await refusalOf(() => repository.setStockTracked(id, false)),
        "HAS_STOCK",
      );
    });

    it("refuses switching off once the variant had a stock movement, even with zero stock", async () => {
      const { id, variantId } = await newProduct(true);
      await addStock(variantId, "0", "0");
      await addMovement(variantId);
      assert.equal(
        await refusalOf(() => repository.setStockTracked(id, false)),
        "HAS_MOVEMENTS",
      );
    });

    it("refuses switching a stock-free product on once it was sold at the till, and allows it before", async () => {
      const clean = await newProduct(false);
      assert.equal(
        await refusalOf(() => repository.setStockTracked(clean.id, true)),
        null,
      );
      const sold = await newProduct(false);
      await addPosSale(sold.variantId);
      assert.equal(
        await refusalOf(() => repository.setStockTracked(sold.id, true)),
        "SOLD_WITHOUT_STOCK",
      );
      const stored = await prisma.product.findUnique({
        where: { id: sold.id },
        select: { stockTracked: true },
      });
      assert.equal(stored?.stockTracked, false);
    });

    it("looks only at the product's own variants: another product's stock, movement and sale change nothing", async () => {
      const quiet = await newProduct(true);
      const busy = await newProduct(true);
      await addStock(busy.variantId, "9", "2");
      await addMovement(busy.variantId);
      await addPosSale(busy.variantId);
      assert.equal(
        await refusalOf(() => repository.setStockTracked(quiet.id, false)),
        null,
      );
      assert.equal(
        await refusalOf(() =>
          repository.setVariantUnit(quiet.id, quiet.variantId, "l"),
        ),
        null,
      );
      // a bekapcsolás útja a pénztári eladást kérdezi: egy MÁSIK termék eladása nem akadálya
      const quietFree = await newProduct(false);
      assert.equal(
        await refusalOf(() => repository.setStockTracked(quietFree.id, true)),
        null,
      );
    });

    it("changes the unit of an empty product's variant, and refuses it with stock or a reservation", async () => {
      const empty = await newProduct(false);
      assert.equal(
        await refusalOf(() =>
          repository.setVariantUnit(empty.id, empty.variantId, "l"),
        ),
        null,
      );
      const stored = await prisma.productVariant.findUnique({
        where: { id: empty.variantId },
        select: { unit: true },
      });
      assert.equal(stored?.unit, "l");
      const withStock = await newProduct(true);
      await addStock(withStock.variantId, "0", "1");
      assert.equal(
        await refusalOf(() =>
          repository.setVariantUnit(withStock.id, withStock.variantId, "l"),
        ),
        "HAS_STOCK",
      );
      const unchanged = await prisma.productVariant.findUnique({
        where: { id: withStock.variantId },
        select: { unit: true },
      });
      assert.equal(unchanged?.unit, "db");
    });

    // A MÉRTÉKEGYSÉG A MOZGÁST ÉS A PÉNZTÁRI ELADÁST IS TILTJA (acrobot 71080): a régi sorok mennyisége a régi egységben áll, és az újjal olvasódna
    it("refuses a unit change once the variant had a stock movement, even with zero stock", async () => {
      const { id, variantId } = await newProduct(true);
      await addStock(variantId, "0", "0");
      await addMovement(variantId);
      assert.equal(
        await refusalOf(() => repository.setVariantUnit(id, variantId, "l")),
        "HAS_MOVEMENTS",
      );
      const stored = await prisma.productVariant.findUnique({
        where: { id: variantId },
        select: { unit: true },
      });
      assert.equal(stored?.unit, "db");
    });

    it("refuses a unit change once the product was sold at the till", async () => {
      const { id, variantId } = await newProduct(false);
      await addPosSale(variantId);
      assert.equal(
        await refusalOf(() => repository.setVariantUnit(id, variantId, "l")),
        "HAS_SALES",
      );
      const stored = await prisma.productVariant.findUnique({
        where: { id: variantId },
        select: { unit: true },
      });
      assert.equal(stored?.unit, "db");
    });

    it("refuses a UNAS-owned and a taken-over product", async () => {
      sequence += 1;
      const unasId = `${PREFIX}-unas${sequence}`;
      await prisma.product.create({
        data: {
          id: unasId,
          name: `${PREFIX} unas`,
          origin: "UNAS",
          catalogAuthority: "UNAS",
          variants: { create: { sku: `${PREFIX}-unas-sku`, unit: "db" } },
        },
      });
      assert.equal(
        await refusalOf(() => repository.setStockTracked(unasId, false)),
        "NOT_LOCAL",
      );
      sequence += 1;
      const takenId = `${PREFIX}-taken${sequence}`;
      await prisma.product.create({
        data: {
          id: takenId,
          name: `${PREFIX} átvett`,
          origin: "UNAS",
          catalogAuthority: "ACROPORA",
          variants: { create: { sku: `${PREFIX}-taken-sku`, unit: "db" } },
        },
      });
      assert.equal(
        await refusalOf(() => repository.setStockTracked(takenId, false)),
        "NOT_LOCAL",
      );
    });
  },
);
