import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";

/**
 * THE UNAS POINTS ROW ON A REAL POSTGRES (c6607f50). WHAT TURNS RED: a second row for the same sale (the unique index is what
 * keeps a retry from planning a second write); a repeated ensure overwriting a row already planned or done; the planned numbers
 * not stored; PENDING rows not found for the retry or other states found; the dashboard list missing a DIVERGED row or a failed
 * reversal; the customer's address not read (the pairing key); two chains on one address running side by side (barracuda,
 * #3164: the second absolute write would erase the first one's points), or two addresses waiting for each other.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "POS-UNAS-IT-";

async function removeProducts() {
  await prisma.product.deleteMany({ where: { name: { startsWith: PREFIX } } });
}

async function removeLeftovers() {
  await removeProducts();
  await prisma.posLoyaltyUnasAccrual.deleteMany({
    where: { salesOrder: { orderNumber: { startsWith: PREFIX } } },
  });
  await prisma.salesOrder.deleteMany({
    where: { orderNumber: { startsWith: PREFIX } },
  });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

describe("the UNAS points row", { skip: gate.mode === "skip" }, () => {
  const repository = new PosLoyaltyUnasRepository();
  let customerId = "";

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    customerId = (
      await prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}VEVO-1`,
          type: "PERSON",
          displayName: "UNAS Pont Vevő",
          email: " unas-it@example.com ",
        },
      })
    ).id;
  });
  after(async () => {
    if (gate.mode === "run") await removeLeftovers();
  });

  const makeSale = (suffix: string) =>
    prisma.salesOrder.create({
      data: { orderNumber: `${PREFIX}${suffix}`, channel: "POS", customerId },
    });

  it("one row per sale: a repeated ensure gives the planned row back, not a new one", async () => {
    const sale = await makeSale("A");
    const input = {
      salesOrderId: sale.id,
      customerId,
      basisGross: "10000.50",
      leftOutLineIds: ["sor-2"],
      percent: 3,
      points: 300,
    };
    const first = await repository.ensureRow(input);
    assert.equal(first.state, "PENDING");
    await repository.update(first.id, {
      balanceBefore: 100,
      balanceAfter: 400,
      unasCustomerId: "4170",
    });
    const again = await repository.ensureRow({ ...input, points: 999 });
    assert.equal(again.id, first.id);
    assert.equal(again.points, 300);
    assert.deepEqual(again.leftOutLineIds, ["sor-2"]);
    assert.equal(Number(again.balanceAfter), 400);
    assert.equal(
      await prisma.posLoyaltyUnasAccrual.count({
        where: { salesOrderId: sale.id },
      }),
      1,
    );
  });

  it("finds PENDING rows for the retry, and lists DIVERGED rows and failed reversals for the dashboard", async () => {
    const pending = await repository.ensureRow({
      salesOrderId: (await makeSale("P")).id,
      customerId,
      basisGross: "1000",
      leftOutLineIds: [],
      percent: 3,
      points: 30,
    });
    const diverged = await repository.ensureRow({
      salesOrderId: (await makeSale("D")).id,
      customerId,
      basisGross: "1000",
      leftOutLineIds: [],
      percent: 3,
      points: 30,
    });
    await repository.update(diverged.id, {
      state: "DIVERGED",
      reason: "READBACK_MISMATCH",
    });
    const reversal = await repository.ensureRow({
      salesOrderId: (await makeSale("R")).id,
      customerId,
      basisGross: "1000",
      leftOutLineIds: [],
      percent: 3,
      points: 30,
    });
    await repository.update(reversal.id, {
      state: "DONE",
      reverseReason: "INSUFFICIENT_BALANCE",
    });

    const due = await repository.pending(new Date(Date.now() + 60_000), 500);
    assert.ok(due.some((row) => row.id === pending.id));
    assert.ok(!due.some((row) => row.id === diverged.id));
    const listed = (await repository.diverged(500)).map((row) => row.id);
    assert.ok(listed.includes(diverged.id));
    assert.ok(listed.includes(reversal.id));
    assert.ok(!listed.includes(pending.id));
  });

  it("serializes two chains on the same address (any case), and lets two addresses run side by side", async () => {
    const spans: Array<[string, number, number]> = [];
    const chain = (label: string, email: string) =>
      repository.withCustomerLock(email, async () => {
        const start = Date.now();
        await new Promise((done) => setTimeout(done, 150));
        spans.push([label, start, Date.now()]);
      });
    await Promise.all([
      chain("a1", "Unas-IT@example.com"),
      chain("a2", "unas-it@example.com "),
      chain("b", "masik-it@example.com"),
    ]);
    const span = (label: string) => spans.find((s) => s[0] === label)!;
    const [a1, a2, b] = [span("a1"), span("a2"), span("b")];
    const [early, late] = a1[1] <= a2[1] ? [a1, a2] : [a2, a1];
    assert.ok(
      late[1] >= early[2],
      "the same address must wait for the first chain",
    );
    assert.ok(
      b[1] < Math.max(a1[2], a2[2]),
      "another address must not wait for this one",
    );
  });

  it("names the variants on sale now: its own running sale, or a running sale in the product's UNAS mirror", async () => {
    const now = new Date("2026-12-02T12:00:00.000Z");
    const hour = 3_600_000;
    const make = async (
      key: string,
      own: { from: number; to: number } | null,
      mirror: {
        from: number | null;
        to: number | null;
        price?: string;
      } | null,
      catalogAuthority: "UNAS" | "ACROPORA" = "UNAS",
    ) => {
      const product = await prisma.product.create({
        data: { name: `${PREFIX}${key}`, catalogAuthority },
      });
      const variant = await prisma.productVariant.create({
        data: {
          productId: product.id,
          sku: `${PREFIX}${key}`,
          ...(own
            ? {
                sellingGrossPrice: "10000",
                sellingPriceCurrency: "HUF",
                sellingSaleGrossPrice: "8000",
                sellingSaleStartsAt: new Date(now.getTime() + own.from * hour),
                sellingSaleEndsAt: new Date(now.getTime() + own.to * hour),
              }
            : {}),
        },
      });
      if (mirror)
        await prisma.unasProductSnapshot.create({
          data: {
            productId: product.id,
            rawPayload: {},
            grossPrice: "10000",
            currency: "HUF",
            saleGrossPrice: mirror.price ?? "8000",
            saleStartsAt:
              mirror.from === null
                ? null
                : new Date(now.getTime() + mirror.from * hour),
            saleEndsAt:
              mirror.to === null
                ? null
                : new Date(now.getTime() + mirror.to * hour),
          },
        });
      return variant.id;
    };
    const ownRunning = await make("own-running", { from: -1, to: 1 }, null);
    const mirrorOpen = await make("mirror-open", null, { from: -1, to: null });
    const ownOver = await make("own-over", { from: -3, to: -1 }, null);
    const mirrorLater = await make("mirror-later", null, { from: 1, to: 2 });
    // the mirror keeps the last day as its midnight: on that day it is still a sale, the day after it is not
    const mirrorLastDay = await make("mirror-last", null, {
      from: -72,
      to: -20,
    });
    const mirrorOver = await make("mirror-over", null, { from: -72, to: -25 });
    // a sale price of zero is no sale: the till charges the regular price, so the points are due
    const mirrorZero = await make("mirror-zero", null, {
      from: -1,
      to: null,
      price: "0",
    });
    const plain = await make("plain", null, null);
    // átvett termék: a tükör befagyott, a benne álló vég nélküli akció nem akció
    const takenOver = await make(
      "taken-over",
      null,
      { from: -1, to: null },
      "ACROPORA",
    );
    const onSale = await repository.variantsOnSale(
      [
        ownRunning,
        mirrorOpen,
        ownOver,
        mirrorLater,
        mirrorLastDay,
        mirrorOver,
        mirrorZero,
        plain,
        takenOver,
        ownRunning,
      ],
      now,
    );
    assert.deepEqual(
      [...onSale].sort(),
      [ownRunning, mirrorOpen, mirrorLastDay].sort(),
    );
    assert.deepEqual([...(await repository.variantsOnSale([], now))], []);
  });

  it("reads the customer's address, trimmed", async () => {
    assert.equal(
      await repository.customerEmail(customerId),
      "unas-it@example.com",
    );
    assert.equal(await repository.customerEmail("nincs-ilyen"), null);
  });
});
