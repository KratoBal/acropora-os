import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";
import type { CreatePosSaleLineInput } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { UnasStockSyncOutboxRepository } from "../inventory/unas-stock-sync-outbox.repository.js";
import type { PosReturnLoyaltyService } from "./pos-return-loyalty.service.js";
import { PosReturnRepository } from "./pos-return.repository.js";
import { PosReturnService } from "./pos-return.service.js";
import { PosSaleRepository } from "./pos-sale.repository.js";
import { PosSaleService } from "./pos-sale.service.js";

/*
  THE TILL LINE'S SYNC STATE ON THE REAL DATABASE (card a73dea0f). The line is written PENDING and never again; what the detail shows is
  read from the outbox rows of the sale and of its returns. WHAT TURNS IT RED: a sent line still waiting, a line with nothing to send
  waiting for ever, a missing row read as nothing to send, a return's failed push hidden behind the sale's good one, or a superseded
  row read as sent.
*/
const gate = integrationDatabaseGate(process.env);
const D = (value: number | string) => new Prisma.Decimal(value);

describe(
  "a pénztári tétel szinkronállapota valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const prefix = `POSSZ-${Date.now()}`;
    const variantIds: Record<string, string> = {};
    const productIds: Record<string, string> = {};
    let userId = "";
    let warehousesBefore: string[] = [];
    const sales = new PosSaleService(new PosSaleRepository());
    const returns = new PosReturnService(
      new PosReturnRepository(),
      // no sale here is paid with points
      undefined as unknown as PosReturnLoyaltyService,
    );

    async function sell(
      ...lines: (Omit<CreatePosSaleLineInput, "variantId"> & {
        key?: string;
      })[]
    ) {
      const { detail } = await sales.createSale(
        {
          paymentMethod: "CARD",
          lines: lines.map(({ key, ...line }) => ({
            ...line,
            ...(key ? { variantId: variantIds[key]! } : {}),
          })),
        },
        userId,
      );
      return detail.id;
    }
    const one = (key: string) => ({ key, quantity: 1, unitGross: 1000 });

    /** The states the detail shows, by product key (`typed` for the line without a product). */
    async function shown(saleId: string) {
      const keyOf = new Map(
        Object.entries(variantIds).map(([key, id]) => [id, key]),
      );
      const detail = await sales.getDetail(saleId);
      return Object.fromEntries(
        detail.lines.map((line) => [
          line.variantId ? keyOf.get(line.variantId)! : "typed",
          line.syncStatus,
        ]),
      );
    }

    const rowsOf = (sourceRecordId: string) =>
      prisma.unasStockSyncOutbox.findMany({
        where: { sourceRecordId },
        orderBy: { sequence: "asc" },
      });
    const set = (
      sourceRecordId: string,
      status: "SUCCEEDED" | "DEAD_LETTER" | "FAILED",
    ) =>
      prisma.unasStockSyncOutbox.updateMany({
        where: { sourceRecordId },
        data: { status },
      });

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
      // u, v: still the old shop's products; a: taken over
      for (const key of ["u", "v", "a"]) {
        const product = await prisma.product.create({
          data: {
            name: `${prefix} ${key}`,
            catalogAuthority: key === "a" ? "ACROPORA" : "UNAS",
            ...(key === "a"
              ? {}
              : {
                  unasSnapshot: {
                    create: {
                      rawPayload: {},
                      vatRate: D(27),
                      reportedStock: D(100),
                    },
                  },
                }),
          },
        });
        productIds[key] = product.id;
        const variant = await prisma.productVariant.create({
          data: {
            productId: product.id,
            sku: `${prefix}-${key}`,
            vatRate: D(27),
            ...(key === "a"
              ? { sellingGrossPrice: D(1000), sellingPriceCurrency: "HUF" }
              : {}),
          },
        });
        variantIds[key] = variant.id;
        await prisma.stockItem.create({
          data: { variantId: variant.id, warehouseId, onHand: D(100) },
        });
      }
    });

    after(async () => {
      const ids = Object.values(variantIds);
      const orders = await prisma.salesOrder.findMany({
        where: { soldById: userId },
        select: { id: true },
      });
      const orderIds = orders.map((row) => row.id);
      await prisma.posReturn.deleteMany({
        where: { salesOrderId: { in: orderIds } },
      });
      await prisma.salesOrder.deleteMany({ where: { id: { in: orderIds } } });
      await prisma.stockMovement.deleteMany({
        where: { performedById: userId },
      });
      await prisma.unasStockSyncOutbox.deleteMany({
        where: { variantId: { in: ids } },
      });
      await prisma.stockItem.deleteMany({ where: { variantId: { in: ids } } });
      await prisma.productVariant.deleteMany({ where: { id: { in: ids } } });
      await prisma.product.deleteMany({
        where: { id: { in: Object.values(productIds) } },
      });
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
          nev: "a teszt raktára bent maradt",
          darab: await prisma.warehouse.count({
            where: { id: { notIn: warehousesBefore } },
          }),
        },
      ]);
    });

    it("goes from waiting to sent or failed with the outbox row; a line with nothing to send says so from the start", async () => {
      const sale = await sell(one("u"), one("a"), {
        description: "Kézi tétel",
        vatRatePercent: 27,
        quantity: 1,
        unitGross: 500,
      });
      assert.deepEqual(await shown(sale), {
        u: "PENDING",
        a: "NOT_APPLICABLE",
        typed: "NOT_APPLICABLE",
      });
      await set(sale, "SUCCEEDED");
      assert.equal((await shown(sale)).u, "OK");
      await set(sale, "FAILED");
      assert.equal((await shown(sale)).u, "PENDING");
      await set(sale, "DEAD_LETTER");
      assert.equal((await shown(sale)).u, "FAILED");
      await set(sale, "SUCCEEDED");
    });

    it("follows a superseded row to the one that carries the number", async () => {
      const first = await sell(one("v"));
      const second = await sell(one("v"));
      const [row] = await rowsOf(first);
      const [next] = await rowsOf(second);
      // closed the way the worker closes it when a newer row publishes the stock
      await new UnasStockSyncOutboxRepository().markSupersededSuccess(
        row!.id,
        next!.id,
      );
      assert.equal((await shown(first)).v, "PENDING");
      await set(second, "DEAD_LETTER");
      assert.equal((await shown(first)).v, "FAILED");
      await set(second, "SUCCEEDED");
      assert.equal((await shown(first)).v, "OK");
    });

    it("counts the return's row too: a sent sale whose return did not go out is not sent", async () => {
      const sale = await sell({ key: "u", quantity: 2, unitGross: 1000 });
      await set(sale, "SUCCEEDED");
      const detail = await sales.getDetail(sale);
      const back = await returns.create(
        sale,
        {
          key: `${prefix}-return`,
          refundMethod: "CASH",
          lines: [{ lineId: detail.lines[0]!.id, quantity: 1, restock: true }],
        },
        userId,
      );
      assert.equal((await rowsOf(back.id)).length, 1);
      assert.equal((await shown(sale)).u, "PENDING");
      await set(back.id, "DEAD_LETTER");
      assert.equal((await shown(sale)).u, "FAILED");
      await set(back.id, "SUCCEEDED");
      assert.equal((await shown(sale)).u, "OK");
    });

    it("does not say nothing to send when the row is missing or the sale is older than the outbox", async () => {
      // only a taken-over product: no row of its own, yet rows were already being written
      assert.deepEqual(await shown(await sell(one("a"))), {
        a: "NOT_APPLICABLE",
      });
      const sale = await sell(one("u"), one("a"));
      await prisma.unasStockSyncOutbox.deleteMany({
        where: { sourceRecordId: sale },
      });
      assert.deepEqual(await shown(sale), {
        u: "UNKNOWN",
        a: "NOT_APPLICABLE",
      });
      // dated before every row the outbox holds
      await prisma.salesOrder.update({
        where: { id: sale },
        data: { createdAt: new Date("2000-01-01T00:00:00Z") },
      });
      assert.deepEqual(await shown(sale), { u: "UNKNOWN", a: "UNKNOWN" });
    });
  },
);
