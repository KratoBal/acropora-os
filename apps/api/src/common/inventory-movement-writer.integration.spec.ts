import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "./integration-database.js";
import {
  enqueueStockSyncOutboxEntry,
  OUTBOX_BASELINE_UNKNOWN_NOTE,
} from "./inventory-movement-writer.js";

/*
  THE OUTBOX'S SUPERSEDE ON THE REAL DATABASE (card 658ed936). A newer row publishes the variant's current stock, so every older row
  that has not been published is closed when it is written. WHAT TURNS IT RED: an older row without a note stays open (a bare `not`
  on the nullable note skips it: the database never matches NULL with it, a hand-written double did), or the baseline-unknown row is
  closed and its signal lost.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "a készletfeltöltési sor lezárása valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const prefix = `OUTBOX-${Date.now()}`;
    let variantId = "";
    let productId = "";
    let warehouseId = "";
    let counter = 0;

    const enqueue = () => {
      counter += 1;
      return enqueueStockSyncOutboxEntry(prisma, {
        variantId,
        warehouseId,
        sku: prefix,
        targetOnHand: new Prisma.Decimal(counter),
        idempotencyKey: `${prefix}-${counter}`,
        sourceProcess: "POS_SALE",
        sourceRecordId: prefix,
      });
    };
    const read = async (id: string) => {
      const row = await prisma.unasStockSyncOutbox.findUniqueOrThrow({
        where: { id },
        select: { status: true, resolutionNote: true },
      });
      return [row.status, row.resolutionNote?.split(":")[0] ?? null];
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      warehouseId = (
        await prisma.warehouse.create({
          data: { code: prefix, name: prefix },
        })
      ).id;
      productId = (await prisma.product.create({ data: { name: prefix } })).id;
      variantId = (
        await prisma.productVariant.create({
          data: { productId, sku: prefix },
        })
      ).id;
    });

    after(async () => {
      await prisma.unasStockSyncOutbox.deleteMany({ where: { variantId } });
      await prisma.productVariant.deleteMany({ where: { id: variantId } });
      await prisma.product.deleteMany({ where: { id: productId } });
      await prisma.warehouse.deleteMany({ where: { id: warehouseId } });
    });

    for (const [name, data] of [
      ["pending", { status: "PENDING" }],
      ["waiting for a retry", { status: "FAILED" }],
      ["dead-lettered", { status: "DEAD_LETTER" }],
      [
        "put back by hand",
        { status: "PENDING", resolutionNote: "manual_retry" },
      ],
    ] as const)
      it(`closes an older row that is ${name} when a newer one is written`, async () => {
        const older = await enqueue();
        await prisma.unasStockSyncOutbox.update({
          where: { id: older.id },
          data,
        });
        await enqueue();
        assert.deepEqual(await read(older.id), ["SUCCEEDED", "superseded_by"]);
      });

    it("leaves a published row and the baseline-unknown row as they are", async () => {
      const published = await enqueue();
      await prisma.unasStockSyncOutbox.update({
        where: { id: published.id },
        data: { status: "SUCCEEDED" },
      });
      const unknown = await enqueue();
      await prisma.unasStockSyncOutbox.update({
        where: { id: unknown.id },
        data: {
          status: "DEAD_LETTER",
          resolutionNote: OUTBOX_BASELINE_UNKNOWN_NOTE,
        },
      });
      await enqueue();
      assert.deepEqual(await read(published.id), ["SUCCEEDED", null]);
      assert.deepEqual(await read(unknown.id), [
        "DEAD_LETTER",
        OUTBOX_BASELINE_UNKNOWN_NOTE,
      ]);
    });
  },
);
