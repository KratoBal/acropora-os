import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { PosLoyaltyRepository } from "./pos-loyalty.repository.js";
import { budapestDay } from "./pos-payment-summary.js";
import {
  PosSaleRepository,
  type CreatePosSaleParams,
} from "./pos-sale.repository.js";

/**
 * A BOLTI PONTBEVÁLTÁS AZ ADATBÁZISON (e295215d, 4. szelet). MI PIROSÍT: ha az eladás és a beváltás-sor lezárása nem egy tranzakcióban
 * megy (a második, ugyanazzal a sorral próbált eladás eladást vagy készletmozgást hagy maga után); ha a visszaírás kijelölése nem
 * atomi vagy a már lezárt (COMPLETED) sorra is sikerül; ha egy kulcs két sort ad; ha az elveszett sorok lekérdezése a friss vagy a
 * lezárt sort is hozza; ha a pénztári összesítő a pontból fizetett részt is bevételnek számolja.
 */
const gate = integrationDatabaseGate(process.env);
const D = (value: number | string) => new Prisma.Decimal(value);
const suffix = `${Date.now()}`;
const PREFIX = `POS-RED-IT-${suffix}`;
const KEY = (n: number) => `${PREFIX}-k${n}`;

describe(
  "a bolti pontbeváltás tárolása és az eladás tranzakciója",
  { skip: gate.mode === "skip" },
  () => {
    const loyalty = new PosLoyaltyRepository();
    const sales = new PosSaleRepository();
    let userId = "";
    let customerId = "";
    let productId = "";
    let variantId = "";
    let warehouseId = "";

    const claim = (n: number, points = 1000) =>
      loyalty.claimRedemption({
        redeemKey: KEY(n),
        customerId,
        medusaCustomerId: "cus_red_it",
        points,
        valueHuf: points,
        pointValueHuf: 1,
      });

    const saleParams = (
      orderNumber: string,
      redemptionId?: string,
    ): CreatePosSaleParams => ({
      orderNumber,
      requestKey: null,
      warehouseId,
      actorUserId: userId,
      paymentMethod: "CARD",
      customerId,
      discountPercent: null,
      lines: [
        {
          variantId,
          sku: `${PREFIX}-sku`,
          productName: "Beváltás teszt termék",
          unit: "db",
          quantity: D(1),
          taxRate: D(27),
          unitNet: D(7874.0157),
          lineGross: D(10000),
          discountPercent: null,
          syncToUnas: true,
          stockComponents: [
            {
              variantId,
              sku: `${PREFIX}-sku`,
              productName: "Beváltás teszt termék",
              unit: "db",
              quantityPerSale: D(1),
              syncToUnas: true,
            },
          ],
        },
      ],
      totals: {
        totalNet: D(7874.02),
        totalTax: D(2125.98),
        totalGross: D(10000),
      },
      ...(redemptionId
        ? {
            loyaltyRedeemed: {
              redemptionId,
              points: 1000,
              valueHuf: 1000,
            },
          }
        : {}),
    });

    const stockNow = async () =>
      (
        await prisma.stockItem.findFirstOrThrow({
          where: { variantId, warehouseId },
        })
      ).onHand.toString();

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      warehouseId = (await ensureMainWarehouse(prisma)).id;
      userId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX}@example.test`,
            displayName: "Beváltás teszt",
            role: "ADMIN",
          },
        })
      ).id;
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: PREFIX,
            type: "PERSON",
            displayName: "Beváltás Teszt Vevő",
          },
        })
      ).id;
      productId = (
        await prisma.product.create({
          data: { name: `${PREFIX} termék`, catalogAuthority: "UNAS" },
        })
      ).id;
      variantId = (
        await prisma.productVariant.create({
          data: { productId, sku: `${PREFIX}-sku` },
        })
      ).id;
      await prisma.stockItem.create({
        data: { variantId, warehouseId, onHand: D(10) },
      });
    });

    after(async () => {
      await prisma.posLoyaltyRedemption.deleteMany({
        where: { redeemKey: { startsWith: PREFIX } },
      });
      const orderIds = (
        await prisma.salesOrder.findMany({
          where: { orderNumber: { startsWith: PREFIX } },
          select: { id: true },
        })
      ).map((order) => order.id);
      await prisma.stockMovement.deleteMany({
        where: { referenceType: "SalesOrder", referenceId: { in: orderIds } },
      });
      await prisma.salesOrder.deleteMany({
        where: { orderNumber: { startsWith: PREFIX } },
      });
      await prisma.unasStockSyncOutbox.deleteMany({ where: { variantId } });
      await prisma.stockItem.deleteMany({ where: { variantId } });
      await prisma.productVariant.deleteMany({ where: { id: variantId } });
      await prisma.product.deleteMany({ where: { id: productId } });
      await prisma.customer.deleteMany({ where: { id: customerId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      nincsMaradek([
        {
          nev: "a beváltás teszt-sorai bent maradtak",
          darab: await prisma.posLoyaltyRedemption.count({
            where: { redeemKey: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a beváltás teszt-eladásai bent maradtak",
          darab: await prisma.salesOrder.count({
            where: { orderNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    it("egy kulcs egy sor: a második lefoglalás a meglévőt adja, és a sor DEBITED, levonás nélkül", async () => {
      const first = await claim(1);
      const second = await claim(1, 777);
      assert.equal(first.created, true);
      assert.equal(second.created, false);
      assert.equal(second.row.id, first.row.id);
      assert.equal(second.row.points, 1000, "a meglévő sor nem íródik felül");
      assert.equal(first.row.state, "DEBITED");
      assert.equal(first.row.entryId, null);
      assert.equal(
        await prisma.posLoyaltyRedemption.count({
          where: { redeemKey: KEY(1) },
        }),
        1,
      );
    });

    it("az eladás és a sor lezárása egy tranzakció: a sor COMPLETED és az eladáshoz kötött, az eladáson ott a pont; a második, ugyanazzal a sorral próbált eladás 409, és semmit nem hagy maga után", async () => {
      const { row } = await claim(2);
      const paidBefore = await sales.paymentSummary(
        budapestDay(new Date()),
        budapestDay(new Date()),
      );
      const stockBefore = await stockNow();

      const first = await sales.createSale(saleParams(`${PREFIX}-A`, row.id));
      assert.equal(first.detail.loyaltyRedeemedPoints, 1000);
      assert.equal(first.detail.loyaltyRedeemedHuf, "1000");
      const closed = await prisma.posLoyaltyRedemption.findUniqueOrThrow({
        where: { id: row.id },
      });
      assert.equal(closed.state, "COMPLETED");
      assert.equal(closed.salesOrderId, first.detail.id);
      assert.equal(await stockNow(), D(stockBefore).minus(1).toString());

      await assert.rejects(
        () => sales.createSale(saleParams(`${PREFIX}-B`, row.id)),
        (error: unknown) =>
          (error as { getStatus?: () => number }).getStatus?.() === 409,
      );
      assert.equal(
        await prisma.salesOrder.count({
          where: { orderNumber: `${PREFIX}-B` },
        }),
        0,
        "a bukott eladás visszagörgetődött",
      );
      assert.equal(
        await stockNow(),
        D(stockBefore).minus(1).toString(),
        "a készlet csak egyszer csökkent",
      );
      const still = await prisma.posLoyaltyRedemption.findUniqueOrThrow({
        where: { id: row.id },
      });
      assert.equal(still.salesOrderId, first.detail.id, "az első eladás sora");

      // az összesítő a pénzt számolja: 10000 bruttó, 1000 pontból, tehát 9000 kártyás bevétel jött
      const day = budapestDay(new Date());
      const paidAfter = await sales.paymentSummary(day, day);
      const card = (r: typeof paidAfter) =>
        D(r.totals.byMethod.CARD?.totalGross ?? "0");
      assert.equal(card(paidAfter).minus(card(paidBefore)).toString(), "9000");
    });

    it("a visszaírás kijelölése atomi, és a lezárt sorra nem sikerül", async () => {
      const { row: open } = await claim(3);
      assert.equal(await loyalty.claimUndo(open.id), true);
      assert.equal(
        await loyalty.claimUndo(open.id),
        false,
        "a második kijelölés elbukik",
      );
      assert.equal(
        (await loyalty.findRedemption(open.id))!.state,
        "UNDO_PENDING",
      );

      const completed = await prisma.posLoyaltyRedemption.findFirstOrThrow({
        where: { redeemKey: KEY(2) },
      });
      assert.equal(await loyalty.claimUndo(completed.id), false);
      assert.equal(
        (await loyalty.findRedemption(completed.id))!.state,
        "COMPLETED",
        "a sikeres eladás pontjait nem lehet visszaírni",
      );
    });

    it("az elveszett sorok: a régen mozdulatlan DEBITED és az UNDO_PENDING, a friss és a lezárt nem", async () => {
      const { row: stale } = await claim(4);
      const { row: fresh } = await claim(5);
      const { row: pending } = await claim(6);
      await loyalty.claimUndo(pending.id);
      const old = new Date(Date.now() - 60 * 60_000);
      for (const id of [stale.id, pending.id])
        await prisma.posLoyaltyRedemption.update({
          where: { id },
          data: { updatedAt: old },
        });
      const found = (
        await loyalty.unfinishedRedemptions(
          new Date(Date.now() - 15 * 60_000),
          100,
        )
      ).filter((row) => row.redeemKey.startsWith(PREFIX));
      const keys = found.map((row) => row.redeemKey).sort();
      assert.deepEqual(keys, [KEY(4), KEY(6)].sort());
      assert.equal(
        keys.includes(fresh.redeemKey),
        false,
        "a friss sor nem esedékes",
      );
    });

    it("a UNAS-beváltás sora (e295215d): a tervvel jön létre, Medusa-vevő nélkül, egy kulcs egy sor; a lezáratlan sorok ledger szerint válnak szét", async () => {
      const plan = {
        redeemKey: KEY(7),
        customerId,
        unasCustomerId: "4170",
        points: 300,
        valueHuf: 300,
        balanceBefore: 902.7,
        balanceAfter: 602.7,
        approval: "Balázs, teszt",
      };
      const first = await loyalty.claimUnasRedemption(plan);
      const again = await loyalty.claimUnasRedemption({ ...plan, points: 1 });
      assert.equal(first.created, true);
      assert.equal(again.created, false);
      assert.equal(again.row.id, first.row.id);
      const row = first.row;
      assert.deepEqual(
        [
          row.ledger,
          row.state,
          row.medusaCustomerId,
          row.unasCustomerId,
          row.points,
          row.pointValueHuf,
          row.balanceRead,
          row.approval,
        ],
        ["UNAS", "DEBITED", null, "4170", 300, 1, null, "Balázs, teszt"],
      );
      assert.deepEqual(
        [row.balanceBefore?.toString(), row.balanceAfter?.toString()],
        ["902.7", "602.7"],
      );
      // a Medusa-sor alapértéke továbbra is MEDUSA
      const { row: medusa } = await claim(8);
      assert.equal(medusa.ledger, "MEDUSA");

      const old = new Date(Date.now() - 60 * 60_000);
      for (const id of [row.id, medusa.id])
        await prisma.posLoyaltyRedemption.update({
          where: { id },
          data: { updatedAt: old },
        });
      const due = (ledger: "MEDUSA" | "UNAS") =>
        loyalty
          .unfinishedRedemptions(
            new Date(Date.now() - 15 * 60_000),
            100,
            ledger,
          )
          .then((rows) =>
            rows
              .filter((r) => r.redeemKey.startsWith(PREFIX))
              .map((r) => r.redeemKey),
          );
      assert.deepEqual(await due("UNAS"), [KEY(7)]);
      assert.equal(
        (await due("MEDUSA")).includes(KEY(7)),
        false,
        "a Medusa-kör nem kapja a UNAS-sort",
      );
      assert.equal((await due("MEDUSA")).includes(KEY(8)), true);
      // a DIVERGED állapot tárolható
      await loyalty.updateRedemption(row.id, {
        state: "DIVERGED",
        reason: "READBACK_MISMATCH",
      });
      assert.equal(
        (await due("UNAS")).length,
        0,
        "a DIVERGED sor nem esedékes: emberi döntésre vár",
      );
    });
  },
);
