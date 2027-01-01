import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma, type PosLoyaltyReversal } from "@acropora/database";

import {
  PosLoyaltyShopError,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";
import {
  asEarlier,
  type PosLoyaltyReversalRepository,
  type ReversalSale,
} from "./pos-loyalty-reversal.repository.js";
import {
  planReversal,
  reservesReversal,
} from "./pos-loyalty-reversal.rules.js";
import { formatUnasPoints } from "../imports/unas/unas-points-amount.js";
import { PosLoyaltyReversalService } from "./pos-loyalty-reversal.service.js";
import type {
  UnasPointsAccount,
  UnasPointsPort,
} from "./pos-loyalty-unas.ports.js";
import type { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";

/*
  THE POINT REVERSAL OF A STORE SALE (d21d0594, ac1ef733; acrobot 65293, variant A). WHAT TURNS RED:
  - points not proportional to the reversed lines, a sale item (no points on the UNAS road) taking points back, or partial reversals
    whose rounding adds up to more (or less) than the points accrued;
  - more pieces reversed than sold, or more points than accrued, over several requests;
  - the same request key reversing twice, or a retry sending a second debit;
  - a debit below zero (the customer spent the points meanwhile): it must stop, write nothing, and leave the lines free;
  - on the UNAS road: a write without the switch or on a dry-run accrual, a moved balance written over, a lost write answer written
    again, two reversals of one customer reading the same balance (the lock);
  - on the webshop road: two reversals of one customer passing the balance check together (the lock), a retry re-checking the
    balance its own debit lowered;
  - on the UNAS road with a fractional balance (acrobot 65561): the fraction lost, or a floating-point difference
    (119.74 - 90 = 29.739999999999995) stored or compared as it is, so a correct readback turns DIVERGED.
*/

const D = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);

/** l1: 2 pieces, 6000; l2: a sale item (no points, unless the webshop let it in), 4000. */
function saleWith(accrual: {
  local?: {
    state: string;
    points: number;
    basis?: number;
    leftOut?: string[];
  };
  unas?: { state: string; points: number; leftOut?: string[] };
}): ReversalSale {
  return {
    id: "sale-1",
    orderNumber: "POS-1",
    customerId: "os-1",
    createdAt: new Date("2026-12-02T10:00:00Z"),
    totalGross: D(10000),
    loyaltyRedeemedHuf: null,
    lines: [
      { id: "l1", variantId: "v1", quantity: D(2), lineGross: D(6000) },
      { id: "l2", variantId: "akcios-v2", quantity: D(1), lineGross: D(4000) },
    ],
    posLoyaltyAccrual: accrual.local
      ? {
          state: accrual.local.state,
          points: accrual.local.points,
          basisGross: D(accrual.local.basis ?? 10000),
          leftOutLineIds: accrual.local.leftOut ?? null,
          customerId: "os-1",
          medusaCustomerId: "cus_1",
        }
      : null,
    posLoyaltyUnasAccrual: accrual.unas
      ? {
          state: accrual.unas.state,
          points: accrual.unas.points,
          leftOutLineIds: accrual.unas.leftOut ?? null,
          customerId: "os-1",
          unasCustomerId: "4170",
        }
      : null,
  } as unknown as ReversalSale;
}

/** A Postgres advisory lock, in memory: one run per key at a time (`locking: false` takes it away, for the calibration). */
function memoryLocks(locking: boolean) {
  const locks = new Map<string, Promise<void>>();
  return async <T>(key: string, run: () => Promise<T>): Promise<T> => {
    if (!locking) return run();
    const previous = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((done) => (release = done));
    locks.set(
      key,
      previous.then(() => mine),
    );
    await previous;
    try {
      return await run();
    } finally {
      release();
    }
  };
}

function memoryReversals(sale: ReversalSale, locking = true) {
  const rows = new Map<string, PosLoyaltyReversal>();
  const lock = memoryLocks(locking);
  let n = 0;
  const repo = {
    sale: async (id: string) => (id === sale.id ? sale : null),
    orderNumber: async () => sale.orderNumber,
    bySale: async (id: string) =>
      [...rows.values()].filter((row) => row.salesOrderId === id),
    returnedBySale: async () => new Map<string, never>(),
    byKey: async (key: string) =>
      [...rows.values()].find((row) => row.requestKey === key) ?? null,
    find: async (id: string) => rows.get(id) ?? null,
    update: async (id: string, data: Record<string, unknown>) => {
      const row = rows.get(id)!;
      Object.assign(row, data, { updatedAt: new Date(0) });
      return row;
    },
    createPlanned: (
      salesOrderId: string,
      plan: (
        earlier: ReturnType<typeof asEarlier>[],
      ) => Record<string, unknown> | string,
    ) =>
      lock(`sale:${salesOrderId}`, async () => {
        const earlier = [...rows.values()]
          .filter(
            (row) =>
              row.salesOrderId === salesOrderId && reservesReversal(row.state),
          )
          .map(asEarlier);
        const data = plan(earlier);
        if (typeof data === "string") return data;
        const row = {
          id: `rev-${++n}`,
          salesOrderId,
          reason: null,
          attempts: 0,
          medusaCustomerId: null,
          entryId: null,
          unasCustomerId: null,
          balanceBefore: null,
          balanceAfter: null,
          balanceRead: null,
          approval: null,
          lastError: null,
          createdById: null,
          createdAt: new Date(),
          updatedAt: new Date(0),
          doneAt: null,
          ...data,
        } as unknown as PosLoyaltyReversal;
        rows.set(row.id, row);
        return row;
      }),
    pending: async () =>
      [...rows.values()].filter((row) => row.state === "PENDING"),
    issues: async () => [],
    withLocalCustomerLock: <T>(customer: string, run: () => Promise<T>) =>
      lock(`local:${customer}`, run),
  } as unknown as PosLoyaltyReversalRepository;
  return { repo, rows };
}

function unasRowsFake(
  accrualState: string,
  email: string | null = "vevo@example.test",
  locking = true,
) {
  const lock = memoryLocks(locking);
  return {
    variantsOnSale: async (ids: readonly string[]) =>
      new Set(ids.filter((id) => id.startsWith("akcios-"))),
    customerEmail: async () => email,
    bySale: async () => ({ state: accrualState }),
    withCustomerLock: <T>(key: string, run: () => Promise<T>) => lock(key, run),
  } as unknown as PosLoyaltyUnasRepository;
}

/** The fake UNAS (as in the accrual spec): one account per address; `write` sets it; hooks to fail or move the balance. */
function fakeUnas(balance: number | null) {
  const account: UnasPointsAccount = { externalId: "4170", balance };
  const calls: string[] = [];
  const hooks = {
    failFind: 0,
    failWrite: false,
    loseWriteAnswer: false,
    moveBeforeWrite: 0,
  };
  const unas: UnasPointsPort = {
    find: async () => {
      await new Promise((tick) => setImmediate(tick));
      calls.push("find");
      if (hooks.failFind > 0) {
        hooks.failFind -= 1;
        throw Object.assign(new Error("down"), { code: "TIMEOUT" });
      }
      return [{ ...account }];
    },
    write: async (_id, next) => {
      await new Promise((tick) => setImmediate(tick));
      calls.push(`write ${next}`);
      if (hooks.failWrite)
        throw Object.assign(new Error("down"), { code: "NETWORK_FAILED" });
      if (hooks.moveBeforeWrite) {
        account.balance = (account.balance ?? 0) + hooks.moveBeforeWrite;
        hooks.moveBeforeWrite = 0;
        return;
      }
      // the UNAS keeps the text it was sent, and gives it back as written
      account.balance = Number(formatUnasPoints(next));
      if (hooks.loseWriteAnswer) {
        hooks.loseWriteAnswer = false;
        throw Object.assign(new Error("lost"), { code: "TIMEOUT" });
      }
    },
  };
  return { unas, calls, hooks, account };
}

/** The fake webshop ledger: a balance, the entries by reference (idempotent), hooks to fail. */
function fakeShop(start: number) {
  const ledger = new Map<string, number>();
  const state = { balance: start, failAdjust: 0, loseAdjustAnswer: false };
  const calls: string[] = [];
  const shop = {
    settings: async () => {
      throw new Error("not used");
    },
    balance: async () => {
      await new Promise((tick) => setImmediate(tick));
      calls.push("balance");
      return state.balance;
    },
    adjust: async (input: { points: number; reference: string }) => {
      await new Promise((tick) => setImmediate(tick));
      calls.push(`adjust ${input.points} ${input.reference}`);
      if (state.failAdjust > 0) {
        state.failAdjust -= 1;
        throw new PosLoyaltyShopError("transient", "HTTP 503");
      }
      const created = !ledger.has(input.reference);
      if (created) {
        ledger.set(input.reference, input.points);
        state.balance += input.points;
      }
      if (state.loseAdjustAnswer) {
        state.loseAdjustAnswer = false;
        throw new PosLoyaltyShopError("transient", "HTTP 504");
      }
      return {
        entryId: `e-${input.reference}`,
        balance: state.balance,
        created,
      };
    },
  } as unknown as PosLoyaltyShop;
  return { shop, state, calls, ledger };
}

const ON = {
  LOYALTY_CARD: "on",
  POS_LOYALTY_UNAS: "on",
  POS_LOYALTY_UNAS_WRITE: "on",
  POS_LOYALTY_UNAS_APPROVAL: "Balázs 2026-12-02 21:59 UTC, c6607f50",
};

const local = (
  balance = 1000,
  accrued = 300,
  locking = true,
  basis?: number,
  leftOut?: string[],
) => {
  const sale = saleWith({
    local: { state: "DONE", points: accrued, basis, leftOut },
  });
  const reversals = memoryReversals(sale, locking);
  const shop = fakeShop(balance);
  const unas = fakeUnas(0);
  const service = new PosLoyaltyReversalService(
    reversals.repo,
    unasRowsFake("DONE"),
    unas.unas,
    shop.shop,
    {},
  );
  return { service, shop, rows: reversals.rows, unas };
};

const viaUnas = (
  balance: number,
  env: NodeJS.ProcessEnv = ON,
  accrualState = "DONE",
  locking = true,
  leftOut?: string[],
) => {
  const sale = saleWith({
    unas: { state: accrualState, points: 180, leftOut },
  });
  const reversals = memoryReversals(sale, locking);
  const unas = fakeUnas(balance);
  const shop = fakeShop(0);
  const service = new PosLoyaltyReversalService(
    reversals.repo,
    unasRowsFake(accrualState, "vevo@example.test", locking),
    unas.unas,
    shop.shop,
    env,
  );
  return { service, unas, rows: reversals.rows, shop };
};

const one = (lineId: string, quantity = 1) => [{ lineId, quantity }];

describe("planReversal: the points, proportionally", () => {
  const lines = [
    { id: "a", quantity: 1, weight: 100 },
    { id: "b", quantity: 1, weight: 100 },
    { id: "c", quantity: 1, weight: 100 },
  ];

  it("takes the share of the reversed lines, and partial reversals add up to exactly the points accrued", () => {
    const earlier: {
      lines: { lineId: string; quantity: string }[];
      points: number;
    }[] = [];
    const got: number[] = [];
    for (const id of ["a", "b", "c"]) {
      const plan = planReversal({
        lines,
        accruedPoints: 10,
        earlier,
        request: one(id),
      });
      assert.ok(plan.ok);
      got.push(plan.points);
      earlier.push({ lines: plan.lines, points: plan.points });
    }
    // 10 / 3 each would round down to 3+3+3 = 9 if every request rounded on its own
    assert.deepEqual(got, [3, 3, 4]);
  });

  it("gives a line with no weight (a sale item) no points", () => {
    const plan = planReversal({
      lines: [
        { id: "a", quantity: 1, weight: 0 },
        { id: "b", quantity: 1, weight: 100 },
      ],
      accruedPoints: 30,
      earlier: [],
      request: one("a"),
    });
    assert.deepEqual(plan, {
      ok: true,
      points: 0,
      lines: [{ lineId: "a", quantity: "1" }],
    });
  });

  it("refuses more pieces than sold (counting the earlier reversals), an unknown or a repeated line", () => {
    const sold = [{ id: "a", quantity: 2, weight: 100 }];
    assert.equal(
      planReversal({
        lines: sold,
        accruedPoints: 6,
        earlier: [{ lines: [{ lineId: "a", quantity: "1.5" }], points: 4 }],
        request: one("a", 1),
      }).ok,
      false,
    );
    assert.equal(
      planReversal({
        lines: sold,
        accruedPoints: 6,
        earlier: [],
        request: one("x"),
      }).ok,
      false,
    );
    assert.equal(
      planReversal({
        lines: sold,
        accruedPoints: 6,
        earlier: [],
        request: [...one("a"), ...one("a")],
      }).ok,
      false,
    );
  });

  it("never takes more than accrued, whatever the earlier rows say", () => {
    const plan = planReversal({
      lines,
      accruedPoints: 10,
      // an earlier row that took more than its share (9 of 10 for a third): the rest of the sale gets only what is left
      earlier: [{ lines: [{ lineId: "a", quantity: "1" }], points: 9 }],
      request: [...one("b"), ...one("c")],
    });
    assert.ok(plan.ok);
    assert.equal(plan.points, 1);
    const partOnly = planReversal({
      lines,
      accruedPoints: 10,
      earlier: [{ lines: [{ lineId: "a", quantity: "1" }], points: 9 }],
      request: one("b"),
    });
    // two thirds are 6 points, and 9 are already taken: nothing more, and never a negative (a credit)
    assert.ok(partOnly.ok);
    assert.equal(partOnly.points, 0);
  });
});

describe("the webshop road (the ledger)", () => {
  it("debits the share of the reversed pieces once, with its own reference, and the same key gives the same row", async () => {
    const { service, shop } = local();
    const first = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      "u1",
    );
    // l1 one piece of two: 3000 of 10000, of 300 points
    assert.equal(first.state, "DONE");
    assert.equal(first.points, 90);
    const again = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      "u1",
    );
    assert.equal(again.id, first.id);
    assert.deepEqual(
      shop.calls.filter((c) => c.startsWith("adjust")),
      [`adjust -90 pos-storno:${first.id}`],
    );
    assert.equal(shop.state.balance, 910);
  });

  it("a sale item that earned nothing gives back nothing: the points are the other lines'", async () => {
    const { service } = local(1000, 180, true, 6000);
    const ask = (key: string, line: string) =>
      service.request("sale-1", { key, lines: one(line) }, "u1");
    assert.equal((await ask("kulcs-0001", "l2")).points, 0);
    assert.equal((await ask("kulcs-0002", "l1")).points, 90);
  });

  it("the recorded lines decide, not today's prices: a sale that ended or began since changes nothing", async () => {
    // l1 was on sale then and is not now; l2 is on sale now and was not then
    const ask = async (road: ReturnType<typeof local>, line: string) =>
      (
        await road.service.request(
          "sale-1",
          { key: `kulcs-000${line}`, lines: one(line) },
          "u1",
        )
      ).points;
    const shop = local(1000, 120, true, 4000, ["l1"]);
    assert.equal(await ask(shop, "l1"), 0);
    assert.equal(await ask(shop, "l2"), 120);
    const none = local(1000, 300, true, 10000, []);
    assert.equal(await ask(none, "l2"), 120);
    const unas = viaUnas(500, ON, "DONE", true, ["l1"]);
    assert.equal(
      (
        await unas.service.request(
          "sale-1",
          { key: "kulcs-0009", lines: one("l2") },
          null,
        )
      ).points,
      180,
    );
  });

  it("reverses a whole sale in parts to exactly the points accrued, then refuses more", async () => {
    const { service, shop } = local();
    await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    await service.request(
      "sale-1",
      { key: "kulcs-0002", lines: one("l1") },
      null,
    );
    await service.request(
      "sale-1",
      { key: "kulcs-0003", lines: one("l2") },
      null,
    );
    assert.equal(shop.state.balance, 1000 - 300);
    await assert.rejects(
      service.request("sale-1", { key: "kulcs-0004", lines: one("l1") }, null),
      /legfeljebb 0 darab/,
    );
    const summary = await service.summary("sale-1");
    assert.equal(summary.reversedPoints, 300);
    assert.deepEqual(
      summary.lines.map((line) => line.reversedQuantity),
      ["2", "1"],
    );
  });

  it("never goes below zero: less balance stops it, writes nothing, and the lines stay free", async () => {
    const { service, shop } = local(50);
    const row = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.equal(row.state, "SKIPPED");
    assert.equal(row.reason, "INSUFFICIENT_BALANCE");
    assert.equal(shop.calls.filter((c) => c.startsWith("adjust")).length, 0);
    const summary = await service.summary("sale-1");
    assert.equal(summary.lines[0]!.reversedQuantity, "0");
  });

  it("a lost answer is retried with the same reference, and the retry does not re-check the balance its debit lowered", async () => {
    const { service, shop, rows } = local(100);
    shop.state.loseAdjustAnswer = true;
    const first = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.equal(first.state, "PENDING");
    // the debit went through (balance 10 < 90 now): a re-check would stop it as INSUFFICIENT_BALANCE and free the lines
    assert.equal(shop.state.balance, 10);
    assert.equal(await service.retryPending(new Date(Date.now() + 120_000)), 1);
    assert.equal([...rows.values()][0]!.state, "DONE");
    assert.equal(shop.state.balance, 10);
    assert.equal(shop.calls.filter((c) => c === "balance").length, 1);
  });

  it("two reversals of one customer at once: the lock keeps the second from passing the check on the same balance", async () => {
    // balance 100, two debits of 90: only one fits
    const run = async (locking: boolean) => {
      const { service, shop } = local(100, 300, locking);
      const states = await Promise.all([
        service.request(
          "sale-1",
          { key: "kulcs-0001", lines: one("l1") },
          null,
        ),
        service.request(
          "sale-1",
          { key: "kulcs-0002", lines: one("l1") },
          null,
        ),
      ]);
      return {
        states: states.map((s) => s.state).sort(),
        balance: shop.state.balance,
      };
    };
    assert.deepEqual(await run(true), {
      states: ["DONE", "SKIPPED"],
      balance: 10,
    });
    // calibration: without the lock both pass the check, and the balance goes below zero
    assert.deepEqual(await run(false), {
      states: ["DONE", "DONE"],
      balance: -80,
    });
  });
});

describe("the UNAS road (an absolute write)", () => {
  it("reads, writes the balance minus the share, reads back: a sale item gives back nothing", async () => {
    const { service, unas } = viaUnas(500);
    const sale = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l2") },
      null,
    );
    assert.deepEqual(
      [sale.state, sale.points, sale.reason],
      ["DONE", 0, "BELOW_ONE_POINT"],
    );
    assert.deepEqual(unas.calls, []);
    const row = await service.request(
      "sale-1",
      { key: "kulcs-0002", lines: one("l1") },
      null,
    );
    // l1 is the whole basis (6000, 180 points): one piece of two is 90
    assert.deepEqual([row.state, row.points], ["DONE", 90]);
    assert.deepEqual(unas.calls, ["find", "write 410", "find"]);
  });

  it("takes the share off a fractional balance exactly, and the readback is DONE, not DIVERGED (acrobot 65561)", async () => {
    const { service, unas, rows } = viaUnas(119.74);
    const row = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.deepEqual([row.state, row.points], ["DONE", 90]);
    assert.deepEqual(unas.calls, ["find", "write 29.74", "find"]);
    assert.equal(unas.account.balance, 29.74);
    const stored = [...rows.values()][0]!;
    assert.deepEqual(
      [stored.balanceBefore, stored.balanceAfter, stored.balanceRead].map(
        Number,
      ),
      [119.74, 29.74, 29.74],
    );
    // and a fraction short of the share stops before the write
    const short = viaUnas(89.5);
    const stopped = await short.service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.deepEqual(
      [stopped.state, stopped.reason],
      ["SKIPPED", "INSUFFICIENT_BALANCE"],
    );
  });

  it("below zero: stops before the write, and the lines stay free", async () => {
    const { service, unas } = viaUnas(50);
    const row = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.deepEqual(
      [row.state, row.reason],
      ["SKIPPED", "INSUFFICIENT_BALANCE"],
    );
    assert.deepEqual(unas.calls, ["find"]);
  });

  it("writes nothing with the switch off, nor on a dry-run accrual with it on: DRY_RUN, which reserves nothing", async () => {
    const off = viaUnas(500, { ...ON, POS_LOYALTY_UNAS_WRITE: "off" });
    const row = await off.service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.deepEqual([row.state, row.reason], ["DRY_RUN", "WRITE_OFF"]);
    const dry = viaUnas(500, ON, "DRY_RUN");
    const both = await dry.service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1", 2) },
      null,
    );
    assert.deepEqual(
      [both.state, both.reason, both.points],
      ["DRY_RUN", "ACCRUAL_DRY_RUN", 180],
    );
    // a dry run reserves nothing: the same pieces can be asked again
    const again = await dry.service.request(
      "sale-1",
      { key: "kulcs-0002", lines: one("l1", 2) },
      null,
    );
    assert.equal(again.state, "DRY_RUN");
    assert.ok(
      ![...off.unas.calls, ...dry.unas.calls].some((c) =>
        c.startsWith("write"),
      ),
    );
  });

  it("a lost write answer: the retry sees the planned balance and is done without writing again", async () => {
    const { service, unas } = viaUnas(500);
    unas.hooks.loseWriteAnswer = true;
    const first = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.equal(first.state, "PENDING");
    assert.equal(await service.retryPending(new Date(Date.now() + 120_000)), 1);
    assert.deepEqual(
      unas.calls.filter((c) => c.startsWith("write")),
      ["write 410"],
    );
    assert.equal(unas.account.balance, 410);
  });

  it("a balance moved between a failed write and its retry is DIVERGED, not written over", async () => {
    const { service, unas } = viaUnas(500);
    unas.hooks.failWrite = true;
    const first = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.equal(first.state, "PENDING");
    unas.hooks.failWrite = false;
    unas.account.balance = 525; // a webshop order closed meanwhile
    await service.retryPending(new Date(Date.now() + 120_000));
    const [row] = await service.summary("sale-1").then((s) => s.reversals);
    assert.deepEqual([row!.state, row!.reason], ["DIVERGED", "BALANCE_MOVED"]);
    assert.equal(unas.account.balance, 525);
  });

  it("a write that lands as another movement is DIVERGED on the readback, and reserves its pieces", async () => {
    const { service, unas, rows } = viaUnas(500);
    unas.hooks.moveBeforeWrite = 25; // the write lands as someone else's movement
    const first = await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    assert.deepEqual(
      [first.state, first.reason],
      ["DIVERGED", "READBACK_MISMATCH"],
    );
    // DIVERGED reserves the pieces: nobody reverses them again before a human looks
    await assert.rejects(
      service.request(
        "sale-1",
        { key: "kulcs-0002", lines: one("l1", 2) },
        null,
      ),
      /legfeljebb 1 darab/,
    );
    assert.equal([...rows.values()].length, 1);
  });

  it("two reversals of one customer at once: the lock keeps the second from writing over the first", async () => {
    const run = async (locking: boolean) => {
      const { service, unas } = viaUnas(500, ON, "DONE", locking);
      await Promise.all([
        service.request(
          "sale-1",
          { key: "kulcs-0001", lines: one("l1") },
          null,
        ),
        service.request(
          "sale-1",
          { key: "kulcs-0002", lines: one("l1") },
          null,
        ),
      ]);
      return unas.account.balance;
    };
    assert.equal(await run(true), 500 - 180);
    // calibration: without the lock both read 500, both write 410, and 90 points stay with the customer
    assert.equal(await run(false), 410);
  });
});

describe("what cannot be reversed", () => {
  it("a sale without an accrued point, a key of another sale, an unknown sale", async () => {
    const none = new PosLoyaltyReversalService(
      memoryReversals(saleWith({ local: { state: "SKIPPED", points: 0 } }))
        .repo,
      unasRowsFake("DONE"),
      fakeUnas(0).unas,
      fakeShop(0).shop,
      {},
    );
    await assert.rejects(
      none.request("sale-1", { key: "kulcs-0001", lines: one("l1") }, null),
      /nincs visszavonható/,
    );
    assert.equal((await none.summary("sale-1")).mode, null);
    await assert.rejects(none.summary("sale-2"), /nem található/);

    const { service } = local();
    await service.request(
      "sale-1",
      { key: "kulcs-0001", lines: one("l1") },
      null,
    );
    await assert.rejects(
      service.request("sale-2", { key: "kulcs-0001", lines: one("l1") }, null),
      /másik eladáshoz/,
    );
    await assert.rejects(
      service.request("sale-1", { key: "x", lines: one("l1") }, null),
      /Érvénytelen/,
    );
  });
});
