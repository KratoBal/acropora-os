import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { CreatePosSaleInput } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { PosInternalUseRepository } from "./pos-internal-use.repository.js";
import { PosInternalUseService } from "./pos-internal-use.service.js";
import { budapestDay } from "./pos-payment-summary.js";
import { PosSaleRepository } from "./pos-sale.repository.js";
import { PosSaleService } from "./pos-sale.service.js";

/*
  THE TILL'S REPEATED REQUEST ON THE REAL DATABASE (card 53db2255): the sale is recorded, its answer is lost, the seller presses again.
  WHAT TURNS IT RED: a second sale or internal use, the stock taken twice, the day counting it twice; the repeat refused because the
  catalogue changed meanwhile; a different cart answered with the old sale; two requests at the same moment both recorded; a till page
  without a key not served.
*/
const gate = integrationDatabaseGate(process.env);
const D = (value: number | string) => new Prisma.Decimal(value);

describe(
  "a pénztár ismételt kérése valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const prefix = `ISM-${Date.now()}`;
    const variantIds: string[] = [];
    const productIds: string[] = [];
    let userId = "";
    let warehousesBefore: string[] = [];
    let keyCounter = 0;
    const sales = new PosSaleService(new PosSaleRepository());
    const uses = new PosInternalUseService(
      new PosSaleRepository(),
      new PosInternalUseRepository(),
    );
    const nextKey = () => `${prefix}-key-${(keyCounter += 1)}`;

    // merged product lines, a manual line and a rounded third: everything the comparison has to see through
    const cart = (over: Partial<CreatePosSaleInput> = {}) => ({
      paymentMethod: "CARD" as const,
      discountPercent: 12.5,
      lines: [
        { variantId: variantIds[0]!, quantity: 1, unitGross: 999 },
        {
          description: " Kézi tétel ",
          vatRatePercent: 27,
          quantity: 1,
          unitGross: 333.33,
          discountPercent: 7.5,
        },
        { variantId: variantIds[0]!, quantity: 2, unitGross: 333.33 },
        {
          variantId: variantIds[1]!,
          quantity: 3,
          unitGross: 333.33,
          discountPercent: 33.33,
        },
      ],
      ...over,
    });

    /** What the shelves, the records and today's summary say; every check looks at the difference. */
    async function state() {
      const day = budapestDay(new Date());
      const [stock, saleCount, useCount, movements, summary] =
        await Promise.all([
          prisma.stockItem.findMany({
            where: { variantId: { in: variantIds } },
            select: { variantId: true, onHand: true },
          }),
          prisma.salesOrder.count({ where: { soldById: userId } }),
          prisma.posInternalUse.count({ where: { performedById: userId } }),
          prisma.stockMovement.count({ where: { performedById: userId } }),
          sales.paymentSummary({ from: day, to: day }),
        ]);
      const onHand = (id: string) =>
        stock.find((row) => row.variantId === id)!.onHand.toNumber();
      return {
        first: onHand(variantIds[0]!),
        second: onHand(variantIds[1]!),
        sales: saleCount,
        uses: useCount,
        movements,
        counted: summary.days[0]!.total.count,
      };
    }
    async function changed(run: () => Promise<unknown>) {
      const from = await state();
      await run();
      const to = await state();
      return Object.fromEntries(
        (Object.keys(to) as (keyof typeof to)[]).flatMap((key) =>
          to[key] === from[key] ? [] : [[key, to[key] - from[key]]],
        ),
      );
    }
    const ONE_SALE = {
      first: -3,
      second: -3,
      sales: 1,
      movements: 1,
      counted: 1,
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      warehousesBefore = (
        await prisma.warehouse.findMany({ select: { id: true } })
      ).map((row) => row.id);
      const warehouseId = (await ensureMainWarehouse(prisma)).id;
      userId = (
        await prisma.user.create({
          data: {
            email: `${prefix.toLowerCase()}@example.test`,
            displayName: `${prefix} pénztáros`,
            role: "ADMIN",
          },
        })
      ).id;
      for (const label of ["a", "b"]) {
        const product = await prisma.product.create({
          data: { name: `${prefix} ${label}`, catalogAuthority: "ACROPORA" },
        });
        productIds.push(product.id);
        const variant = await prisma.productVariant.create({
          data: {
            productId: product.id,
            sku: `${prefix}-${label}`,
            vatRate: D(27),
            sellingGrossPrice: D(1000),
            sellingPriceCurrency: "HUF",
          },
        });
        variantIds.push(variant.id);
        await prisma.stockItem.create({
          data: { variantId: variant.id, warehouseId, onHand: D(100) },
        });
      }
    });

    after(async () => {
      await prisma.salesOrder.deleteMany({ where: { soldById: userId } });
      await prisma.posInternalUse.deleteMany({
        where: { performedById: userId },
      });
      await prisma.stockMovement.deleteMany({
        where: { performedById: userId },
      });
      await prisma.unasStockSyncOutbox.deleteMany({
        where: { variantId: { in: variantIds } },
      });
      await prisma.stockItem.deleteMany({
        where: { variantId: { in: variantIds } },
      });
      await prisma.productVariant.deleteMany({
        where: { id: { in: variantIds } },
      });
      await prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.warehouse.deleteMany({
        where: { id: { notIn: warehousesBefore } },
      });
      nincsMaradek([
        {
          nev: "a teszt termékei bent maradtak",
          darab: await prisma.product.count({
            where: { name: { startsWith: prefix } },
          }),
        },
        {
          nev: "a teszt eladásai bent maradtak",
          darab: await prisma.salesOrder.count({
            where: { posRequestKey: { startsWith: prefix } },
          }),
        },
        {
          nev: "a teszt raktára bent maradt",
          darab: await prisma.warehouse.count({
            where: { id: { notIn: warehousesBefore } },
          }),
        },
      ]);
    });

    it("the same sale again gives the recorded one: one sale, one movement, once in the day", async () => {
      const input = cart({ key: nextKey() });
      const answers: Awaited<ReturnType<typeof sales.createSale>>[] = [];
      assert.deepEqual(
        await changed(async () => {
          answers.push(await sales.createSale(input, userId));
          // the answer was lost here: the seller presses the button again
          answers.push(await sales.createSale(input, userId));
        }),
        ONE_SALE,
      );
      const [first, again] = answers;
      const lines = (answer: typeof first) =>
        [...answer!.detail.lines].sort((a, b) => a.id.localeCompare(b.id));
      assert.deepEqual(
        { ...again!.detail, lines: lines(again) },
        { ...first!.detail, lines: lines(first) },
      );
      assert.equal(again!.successCount, first!.successCount);
    });

    it("the repeat is answered although the product can no longer be sold", async () => {
      const input = cart({ key: nextKey() });
      const first = await sales.createSale(input, userId);
      await prisma.productVariant.update({
        where: { id: variantIds[0]! },
        data: { sellingGrossPrice: null, sellingPriceCurrency: null },
      });
      try {
        // the control: a new request is refused now
        await assert.rejects(
          sales.createSale({ ...input, key: nextKey() }, userId),
          /nem adható el/,
        );
        const again = await sales.createSale(input, userId);
        assert.equal(again.detail.id, first.detail.id);
      } finally {
        await prisma.productVariant.update({
          where: { id: variantIds[0]! },
          data: { sellingGrossPrice: D(1000), sellingPriceCurrency: "HUF" },
        });
      }
    });

    it("another cart with a known key is refused, names the recorded sale, and changes nothing", async () => {
      const input = cart({ key: nextKey() });
      const { detail } = await sales.createSale(input, userId);
      assert.deepEqual(
        await changed(() =>
          assert.rejects(
            sales.createSale({ ...input, lines: input.lines.slice(1) }, userId),
            (error: unknown) =>
              error instanceof ConflictException &&
              error.message.includes(detail.orderNumber),
          ),
        ),
        {},
      );
    });

    it("the same request several times at the same moment is one sale, and each gets it", async () => {
      const input = cart({ key: nextKey() });
      const ids = new Set<string>();
      assert.deepEqual(
        await changed(async () => {
          const answers = await Promise.all(
            Array.from({ length: 5 }, () => sales.createSale(input, userId)),
          );
          for (const answer of answers) ids.add(answer.detail.id);
        }),
        ONE_SALE,
      );
      assert.equal(ids.size, 1);
    });

    it("a till page from before the key still sells, and two of its sales are two", async () => {
      assert.deepEqual(
        await changed(async () => {
          await sales.createSale(cart(), userId);
          await sales.createSale(cart(), userId);
        }),
        { first: -6, second: -6, sales: 2, movements: 2, counted: 2 },
      );
    });

    it("the repeat of an internal use is answered although the product has no stock kept any more", async () => {
      const input = {
        key: nextKey(),
        note: "Bemutató",
        lines: [{ variantId: variantIds[0]!, quantity: 1 }],
      };
      const first = await uses.create(input, userId);
      const track = (stockTracked: boolean) =>
        prisma.product.update({
          where: { id: productIds[0]! },
          data: { stockTracked },
        });
      await track(false);
      try {
        await assert.rejects(
          uses.create({ ...input, key: nextKey() }, userId),
          /Nem készletkezelt/,
        );
        const again = await uses.create(input, userId);
        assert.equal(again.detail.id, first.detail.id);
      } finally {
        await track(true);
      }
    });

    it("an internal use: the repeat gives the recorded one, another list is refused, five at once are one", async () => {
      const input = {
        key: nextKey(),
        note: " Bemutató akvárium ",
        lines: [
          { variantId: variantIds[0]!, quantity: 1 },
          { variantId: variantIds[1]!, quantity: 2 },
          { variantId: variantIds[0]!, quantity: 1 },
        ],
      };
      const ONE_USE = { first: -2, second: -2, uses: 1, movements: 1 };
      let number = "";
      assert.deepEqual(
        await changed(async () => {
          const first = await uses.create(input, userId);
          number = first.detail.number;
          assert.equal(
            (await uses.create(input, userId)).detail.id,
            first.detail.id,
          );
        }),
        ONE_USE,
      );
      assert.deepEqual(
        await changed(() =>
          assert.rejects(
            uses.create({ ...input, note: "Más" }, userId),
            (error: unknown) =>
              error instanceof ConflictException &&
              error.message.includes(number),
          ),
        ),
        {},
      );
      const twin = { ...input, key: nextKey() };
      assert.deepEqual(
        await changed(async () => {
          const answers = await Promise.all(
            Array.from({ length: 5 }, () => uses.create(twin, userId)),
          );
          assert.equal(new Set(answers.map((row) => row.detail.id)).size, 1);
        }),
        ONE_USE,
      );
      assert.deepEqual(
        await changed(async () => {
          await uses.create({ ...input, key: undefined }, userId);
          await uses.create({ ...input, key: undefined }, userId);
        }),
        { first: -4, second: -4, uses: 2, movements: 2 },
      );
    });
  },
);
