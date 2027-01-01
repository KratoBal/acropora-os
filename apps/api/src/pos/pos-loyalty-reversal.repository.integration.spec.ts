import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { PosLoyaltyReversalRepository } from "./pos-loyalty-reversal.repository.js";
import { planReversal } from "./pos-loyalty-reversal.rules.js";

/**
 * THE POINT REVERSAL ROWS ON A REAL POSTGRES (d21d0594). WHAT TURNS RED: two requests on one sale at once both seeing the same free
 * pieces (the sale lock is what keeps them from reversing more than sold); a SKIPPED or DRY_RUN row counted as reserving; a second
 * row with the same request key; the sale read without its lines or its accruals, or with a line removed from the UNAS order;
 * PENDING rows not found for the retry; the issues list missing a SKIPPED or DIVERGED row; two debits of one webshop customer
 * running side by side (both would pass the balance check).
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "POS-STORNO-IT-";

async function removeLeftovers() {
  const sales = { salesOrder: { orderNumber: { startsWith: PREFIX } } };
  await prisma.posReturn.deleteMany({ where: sales });
  await prisma.user.deleteMany({
    where: { email: { startsWith: PREFIX.toLowerCase() } },
  });
  await prisma.posLoyaltyReversal.deleteMany({ where: sales });
  await prisma.posLoyaltyAccrual.deleteMany({ where: sales });
  await prisma.salesOrder.deleteMany({
    where: { orderNumber: { startsWith: PREFIX } },
  });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

describe("the point reversal rows", { skip: gate.mode === "skip" }, () => {
  const repository = new PosLoyaltyReversalRepository();
  let customerId = "";

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    customerId = (
      await prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}VEVO-1`,
          type: "PERSON",
          displayName: "Sztornó Pont Vevő",
        },
      })
    ).id;
  });
  after(async () => {
    if (gate.mode === "run") await removeLeftovers();
  });

  const line = (sku: string, quantity: string, gross: string) => ({
    sku,
    description: sku,
    quantity,
    unit: "db",
    unitNet: gross,
    taxRate: "27",
    lineGross: gross,
  });

  /** A sale with one line of one piece (and a removed line), and a done webshop accrual of 30 points. */
  const makeSale = async (suffix: string) => {
    const sale = await prisma.salesOrder.create({
      data: {
        orderNumber: `${PREFIX}${suffix}`,
        channel: "POS",
        customerId,
        lines: {
          create: [
            line("EGY", "1", "1000"),
            { ...line("TOROLT", "1", "500"), unasRemovedAt: new Date() },
          ],
        },
      },
      include: { lines: true },
    });
    await prisma.posLoyaltyAccrual.create({
      data: {
        salesOrderId: sale.id,
        customerId,
        basisGross: "1000",
        leftOutLineIds: ["sor-2"],
        percent: 3,
        points: 30,
        state: "DONE",
        medusaCustomerId: "cus_it",
      },
    });
    return {
      id: sale.id,
      lineId: sale.lines.find((l) => l.sku === "EGY")!.id,
    };
  };

  const planOne =
    (lineId: string, key: string) =>
    (
      earlier: Parameters<
        Parameters<PosLoyaltyReversalRepository["createPlanned"]>[1]
      >[0],
    ) => {
      const plan = planReversal({
        lines: [{ id: lineId, quantity: 1, weight: 1000 }],
        accruedPoints: 30,
        earlier,
        request: [{ lineId, quantity: 1 }],
      });
      if (!plan.ok) return plan.error;
      return {
        requestKey: key,
        mode: "LOCAL" as const,
        customerId,
        lines: plan.lines,
        points: plan.points,
        state: "PENDING" as const,
      };
    };

  it("sums what came back at the till per line, sellable or not", async () => {
    const sale = await makeSale("RET");
    assert.equal((await repository.returnedBySale(sale.id)).size, 0);
    const clerk = await prisma.user.create({
      data: {
        email: `${PREFIX.toLowerCase()}clerk@pos-storno.invalid`,
        displayName: "Sztornó Pénztáros",
        role: "OWNER",
        isActive: true,
      },
    });
    for (const [n, restock] of [
      [1, true],
      [2, false],
    ] as const)
      await prisma.posReturn.create({
        data: {
          number: `${PREFIX}R${n}`,
          requestKey: `${PREFIX}ret${n}`,
          salesOrderId: sale.id,
          performedById: clerk.id,
          occurredAt: new Date(),
          refundMethod: "CASH",
          totalGross: "500",
          lines: {
            create: [
              {
                salesOrderLineId: sale.lineId,
                quantity: "0.5",
                gross: "500",
                restock,
              },
            ],
          },
        },
      });
    const returned = await repository.returnedBySale(sale.id);
    assert.equal(returned.get(sale.lineId)?.toString(), "1");
    await prisma.posReturn.deleteMany({ where: { salesOrderId: sale.id } });
  });

  it("reads the sale with its live lines and its accrual", async () => {
    const sale = await makeSale("R");
    const read = await repository.sale(sale.id);
    assert.deepEqual(
      read?.lines.map((l) => [
        l.id,
        l.quantity.toString(),
        l.lineGross.toString(),
      ]),
      [[sale.lineId, "1", "1000"]],
    );
    assert.deepEqual(read?.posLoyaltyAccrual, {
      state: "DONE",
      points: 30,
      basisGross: new Prisma.Decimal(1000),
      leftOutLineIds: ["sor-2"],
      customerId,
      medusaCustomerId: "cus_it",
    });
    assert.equal(read?.posLoyaltyUnasAccrual, null);
  });

  it("two requests on one sale at once: one gets the piece, the other is refused", async () => {
    const sale = await makeSale("A");
    const results = await Promise.all([
      repository.createPlanned(sale.id, planOne(sale.lineId, `${PREFIX}a1`)),
      repository.createPlanned(sale.id, planOne(sale.lineId, `${PREFIX}a2`)),
    ]);
    assert.equal(results.filter((r) => typeof r === "string").length, 1);
    assert.equal(
      await prisma.posLoyaltyReversal.count({
        where: { salesOrderId: sale.id },
      }),
      1,
    );
  });

  it("a SKIPPED or DRY_RUN row frees its pieces; the request key is unique", async () => {
    const sale = await makeSale("S");
    const first = await repository.createPlanned(
      sale.id,
      planOne(sale.lineId, `${PREFIX}s1`),
    );
    assert.ok(typeof first !== "string");
    await repository.update(first.id, {
      state: "SKIPPED",
      reason: "INSUFFICIENT_BALANCE",
    });
    const second = await repository.createPlanned(
      sale.id,
      planOne(sale.lineId, `${PREFIX}s2`),
    );
    assert.ok(typeof second !== "string");
    await repository.update(second.id, { state: "DRY_RUN" });
    const third = await repository.createPlanned(
      sale.id,
      planOne(sale.lineId, `${PREFIX}s3`),
    );
    assert.ok(typeof third !== "string");
    assert.equal(third.points, 30);
    await assert.rejects(
      repository.createPlanned(sale.id, (earlier) => {
        void earlier;
        return {
          requestKey: `${PREFIX}s3`,
          mode: "LOCAL",
          customerId,
          lines: [],
          points: 0,
          state: "DONE",
        };
      }),
      (error: { code?: string }) => error.code === "P2002",
    );
    assert.equal((await repository.byKey(`${PREFIX}s3`))?.id, third.id);
    assert.deepEqual(
      (await repository.bySale(sale.id)).map((r) => r.state),
      ["SKIPPED", "DRY_RUN", "PENDING"],
    );
  });

  it("finds PENDING rows for the retry, and lists SKIPPED and DIVERGED rows as issues", async () => {
    const make = async (
      suffix: string,
      state: "PENDING" | "SKIPPED" | "DIVERGED" | "DONE",
    ) => {
      const sale = await makeSale(suffix);
      const row = await repository.createPlanned(
        sale.id,
        planOne(sale.lineId, `${PREFIX}${suffix}`),
      );
      assert.ok(typeof row !== "string");
      return repository.update(row.id, { state });
    };
    const pending = await make("P", "PENDING");
    const skipped = await make("K", "SKIPPED");
    const diverged = await make("D", "DIVERGED");
    const done = await make("O", "DONE");
    const due = (
      await repository.pending(new Date(Date.now() + 60_000), 500)
    ).map((r) => r.id);
    assert.ok(due.includes(pending.id));
    assert.ok(!due.includes(skipped.id) && !due.includes(done.id));
    const issues = await repository.issues(500);
    const listed = issues.map((r) => r.id);
    assert.ok(listed.includes(skipped.id) && listed.includes(diverged.id));
    assert.ok(!listed.includes(pending.id) && !listed.includes(done.id));
    assert.equal(
      issues.find((r) => r.id === diverged.id)?.salesOrder.orderNumber,
      `${PREFIX}D`,
    );
  });

  it("serializes two debits of one webshop customer, and lets two customers run side by side", async () => {
    const spans: Array<[string, number, number]> = [];
    const chain = (label: string, customer: string) =>
      repository.withLocalCustomerLock(customer, async () => {
        const start = Date.now();
        await new Promise((done) => setTimeout(done, 150));
        spans.push([label, start, Date.now()]);
      });
    await Promise.all([
      chain("a1", "cus_a"),
      chain("a2", "cus_a"),
      chain("b", "cus_b"),
    ]);
    const span = (label: string) => spans.find((s) => s[0] === label)!;
    const [a1, a2, b] = [span("a1"), span("a2"), span("b")];
    const [early, late] = a1[1] <= a2[1] ? [a1, a2] : [a2, a1];
    assert.ok(
      late[1] >= early[2],
      "the same customer must wait for the first debit",
    );
    assert.ok(
      b[1] < Math.max(a1[2], a2[2]),
      "another customer must not wait for this one",
    );
  });
});
