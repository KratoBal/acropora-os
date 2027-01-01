import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma, type PosLoyaltyUnasAccrual } from "@acropora/database";

import {
  formatUnasPoints,
  parseUnasPoints,
} from "../imports/unas/unas-points-amount.js";
import {
  DRY_RUN_USAGE,
  runPosLoyaltyUnasDryRun,
} from "./pos-loyalty-unas-dry-run.mag.js";
import {
  posLoyaltyUnasConfig,
  unasAccrualBasis,
  unasAccrualPoints,
  unasRetryDecision,
} from "./pos-loyalty-unas.rules.js";
import type {
  UnasPointsAccount,
  UnasPointsPort,
} from "./pos-loyalty-unas.ports.js";
import type { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";
import { PosLoyaltyUnasService } from "./pos-loyalty-unas.service.js";

/*
  THE STORE POINTS ON THE UNAS BALANCE (c6607f50; acrobot 65209, 65216). WHAT TURNS RED:
  - a switch read loosely (the card off, a word other than "on", a write without the approval reference);
  - points earned on a sale item (the UNAS rule: none), or a percent other than the configured one;
  - the write not read right before it, the planned numbers not stored BEFORE the write, the readback not checked;
  - a retry that adds again (the UNAS writes an absolute value: a retry must write the SAME number, or see it is already there);
  - a moved balance written over instead of DIVERGED (and retried on its own);
  - a write when the write switch is off (the test OS key is the LIVE shop's), or no DRY_RUN row showing what it would have done;
  - an unknown balance read as 0, two accounts on one address resolved to one, a missing address or account not skipped;
  - the dry run writing anything, or printing the address;
  - a fractional balance (the UNAS keeps them, 126 live customers, acrobot 65561) not accrued, rounded on the write, or a sum done in
    floating point (2.74 + 27 = 29.740000000000002) stored or compared as it is, so a correct readback turns DIVERGED;
  - the till showing a fraction, or rounding it up;
  - the UNAS's own floating-point remainder (1265.2925 read, 1292.2900000001 read back, acrobot 65616) stopping the accrual or
    turning a correct write DIVERGED.
*/
const ON = {
  LOYALTY_CARD: "on",
  POS_LOYALTY_UNAS: "on",
  POS_LOYALTY_UNAS_WRITE: "on",
  POS_LOYALTY_UNAS_APPROVAL: "Balázs 2026-12-02 21:59 UTC, c6607f50",
};

function memoryRows(
  email: string | null = "vevo@example.test",
  locking = true,
) {
  const rows = new Map<string, PosLoyaltyUnasAccrual>();
  const locks = new Map<string, Promise<void>>();
  let n = 0;
  const repo = {
    ensureRow: async (input: {
      salesOrderId: string;
      customerId: string;
      basisGross: Prisma.Decimal.Value;
      leftOutLineIds: string[];
      percent: number;
      points: number;
    }) => {
      const existing = [...rows.values()].find(
        (r) => r.salesOrderId === input.salesOrderId,
      );
      if (existing) return existing;
      const row: PosLoyaltyUnasAccrual = {
        id: `row-${++n}`,
        salesOrderId: input.salesOrderId,
        customerId: input.customerId,
        basisGross: new Prisma.Decimal(input.basisGross),
        leftOutLineIds: input.leftOutLineIds,
        percent: input.percent,
        points: input.points,
        state: "PENDING",
        reason: null,
        attempts: 0,
        unasCustomerId: null,
        balanceBefore: null,
        balanceAfter: null,
        balanceRead: null,
        approval: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(0),
        doneAt: null,
        reverseBefore: null,
        reverseAfter: null,
        reverseReason: null,
        reversedAt: null,
      };
      rows.set(row.id, row);
      return row;
    },
    find: async (id: string) => rows.get(id) ?? null,
    bySale: async (saleId: string) =>
      [...rows.values()].find((r) => r.salesOrderId === saleId) ?? null,
    update: async (id: string, data: Record<string, unknown>) => {
      const row = rows.get(id)!;
      Object.assign(row, data, { updatedAt: new Date(0) });
      return row;
    },
    pending: async () =>
      [...rows.values()].filter((r) => r.state === "PENDING"),
    diverged: async () => [],
    customerEmail: async () => email,
    customer: async (id: string) => (id === "nincs" ? null : { email }),
    // the variants on sale now (the UNAS rule: no points on them)
    variantsOnSale: async (ids: readonly string[]) =>
      new Set(ids.filter((id) => id.startsWith("akcios-"))),
    // the Postgres lock, in memory: one chain per address at a time (`locking: false` takes it away, for the calibration)
    withCustomerLock: async <T>(key: string, run: () => Promise<T>) => {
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
    },
  } as unknown as PosLoyaltyUnasRepository;
  return { repo, rows };
}

/** A fake UNAS: one account per address with a balance; `write` sets it; hooks to fail or to move the balance in between. */
function fakeUnas(start: Record<string, UnasPointsAccount[]>) {
  const accounts = new Map(Object.entries(start));
  const calls: string[] = [];
  const hooks = {
    failFind: 0,
    failWrite: false,
    loseWriteAnswer: false,
    /** another movement between our read and our write (the webshop's own) */
    moveBeforeWrite: 0,
  };
  const unas: UnasPointsPort = {
    find: async (email) => {
      await new Promise((tick) => setImmediate(tick));
      calls.push(`find ${email}`);
      if (hooks.failFind > 0) {
        hooks.failFind -= 1;
        throw Object.assign(new Error("down"), { code: "TIMEOUT" });
      }
      return (accounts.get(email) ?? []).map((a) => ({ ...a }));
    },
    write: async (externalId, balance, approval) => {
      await new Promise((tick) => setImmediate(tick));
      calls.push(`write ${externalId} ${balance} (${approval})`);
      if (hooks.failWrite)
        throw Object.assign(new Error("down"), { code: "NETWORK_FAILED" });
      for (const list of accounts.values())
        for (const a of list)
          if (a.externalId === externalId) {
            if (hooks.moveBeforeWrite) {
              a.balance = (a.balance ?? 0) + hooks.moveBeforeWrite;
              hooks.moveBeforeWrite = 0;
              return;
            }
            // the UNAS keeps the text it was sent, and gives it back as written
            a.balance = Number(formatUnasPoints(balance));
          }
      if (hooks.loseWriteAnswer) {
        hooks.loseWriteAnswer = false;
        throw Object.assign(new Error("lost"), { code: "TIMEOUT" });
      }
    },
  };
  return { unas, calls, hooks, accounts };
}

const SALE = {
  id: "sale-1",
  orderNumber: "POS-1",
  customerId: "os-1",
  basisGross: "10000",
  leftOutLineIds: [],
};
const ACCOUNT = (balance: number | null): UnasPointsAccount[] => [
  { externalId: "4170", balance },
];

describe("the switches and the rule", () => {
  it("is on only under the card, with the exact word, and writes only with an approval", () => {
    assert.equal(
      posLoyaltyUnasConfig({ POS_LOYALTY_UNAS: "on" }).enabled,
      false,
    );
    assert.equal(
      posLoyaltyUnasConfig({ LOYALTY_CARD: "on", POS_LOYALTY_UNAS: "true" })
        .enabled,
      false,
    );
    assert.deepEqual(posLoyaltyUnasConfig(ON), {
      enabled: true,
      writeRequested: true,
      write: true,
      approval: ON.POS_LOYALTY_UNAS_APPROVAL,
      percent: 3,
      redeemRequested: false,
      redeem: false,
      redemption: {
        pointValueHuf: 1,
        minOrderHuf: 30_000,
        minPoints: 100,
        maxPercent: 100,
      },
    });
    const noApproval = posLoyaltyUnasConfig({
      ...ON,
      POS_LOYALTY_UNAS_APPROVAL: " ",
    });
    assert.equal(noApproval.writeRequested, true);
    assert.equal(noApproval.write, false);
    assert.equal(
      posLoyaltyUnasConfig({ ...ON, POS_LOYALTY_UNAS_WRITE: "off" }).write,
      false,
    );
  });

  it("redeems only with its own exact word AND the write with its approval; the rule's defaults are the UNAS webshop's (e295215d)", () => {
    assert.equal(
      posLoyaltyUnasConfig({ ...ON, POS_LOYALTY_UNAS_REDEEM: "on" }).redeem,
      true,
    );
    assert.equal(
      posLoyaltyUnasConfig({ ...ON, POS_LOYALTY_UNAS_REDEEM: "true" }).redeem,
      false,
    );
    const noWrite = posLoyaltyUnasConfig({
      ...ON,
      POS_LOYALTY_UNAS_REDEEM: "on",
      POS_LOYALTY_UNAS_WRITE: "off",
    });
    assert.deepEqual([noWrite.redeemRequested, noWrite.redeem], [true, false]);
    const noApproval = posLoyaltyUnasConfig({
      ...ON,
      POS_LOYALTY_UNAS_REDEEM: "on",
      POS_LOYALTY_UNAS_APPROVAL: "",
    });
    assert.deepEqual(
      [noApproval.redeemRequested, noApproval.redeem],
      [true, false],
    );
    assert.equal(
      posLoyaltyUnasConfig({
        POS_LOYALTY_UNAS_REDEEM: "on",
        POS_LOYALTY_UNAS_WRITE: "on",
        POS_LOYALTY_UNAS_APPROVAL: "x",
      }).redeem,
      false,
    );
    const set = posLoyaltyUnasConfig({
      ...ON,
      POS_LOYALTY_UNAS_REDEEM_MIN_ORDER_HUF: "10000",
      POS_LOYALTY_UNAS_REDEEM_MIN_POINTS: "50",
      POS_LOYALTY_UNAS_REDEEM_MAX_PERCENT: "40",
    });
    assert.deepEqual(set.redemption, {
      pointValueHuf: 1,
      minOrderHuf: 10_000,
      minPoints: 50,
      maxPercent: 40,
    });
    const bad = posLoyaltyUnasConfig({
      ...ON,
      POS_LOYALTY_UNAS_REDEEM_MIN_ORDER_HUF: "-1",
      POS_LOYALTY_UNAS_REDEEM_MIN_POINTS: "0",
      POS_LOYALTY_UNAS_REDEEM_MAX_PERCENT: "150",
    });
    assert.deepEqual(bad.redemption, {
      pointValueHuf: 1,
      minOrderHuf: 30_000,
      minPoints: 1,
      maxPercent: 100,
    });
  });

  it("takes a whole percent from 1 to 100, else 3", () => {
    for (const [value, percent] of [
      ["5", 5],
      ["0", 3],
      ["2.5", 3],
      ["abc", 3],
      ["101", 3],
      [undefined, 3],
    ] as const)
      assert.equal(
        posLoyaltyUnasConfig({ ...ON, POS_LOYALTY_UNAS_PERCENT: value })
          .percent,
        percent,
        String(value),
      );
  });

  it("earns nothing on a sale item, and 3 percent rounded down on the rest", () => {
    const basis = unasAccrualBasis([
      { gross: "10000", onSale: false },
      { gross: "5000", onSale: true },
      { gross: "333", onSale: false },
    ]);
    assert.equal(basis.toString(), "10333");
    assert.equal(unasAccrualPoints(basis, 3), 309);
  });

  it("decides a retry by the stored numbers", () => {
    assert.equal(unasRetryDecision(400, 100, 400), "done");
    assert.equal(unasRetryDecision(100, 100, 400), "write");
    assert.equal(unasRetryDecision(150, 100, 400), "diverged");
    // to the hundredth: the stored 29.74 and a floating-point 2.74 + 27 are one balance
    assert.equal(unasRetryDecision(29.74, 2.74, 2.74 + 27), "done");
    assert.equal(unasRetryDecision(2.74, 2.74, 2.74 + 27), "write");
    assert.equal(unasRetryDecision(29.75, 2.74, 2.74 + 27), "diverged");
  });
});

describe("PosLoyaltyUnasService.accrueForSale", () => {
  it("reads, stores the plan, writes the sum, reads back: DONE with the numbers and the approval", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    const result = await service.accrueForSale(SALE);
    assert.deepEqual(result, {
      state: "DONE",
      points: 300,
      reason: null,
      balanceBefore: 100,
      balanceAfter: 400,
    });
    assert.deepEqual(fake.calls, [
      "find vevo@example.test",
      `write 4170 400 (${ON.POS_LOYALTY_UNAS_APPROVAL})`,
      "find vevo@example.test",
    ]);
    const row = [...rows.values()][0]!;
    assert.equal(row.balanceRead, 400);
    assert.equal(row.unasCustomerId, "4170");
    assert.equal(row.approval, ON.POS_LOYALTY_UNAS_APPROVAL);
    assert.ok(row.doneAt);
  });

  it("accrues on a fractional balance and writes the exact sum, not a rounded one (acrobot 65561)", async () => {
    for (const [start, basis, before, after, written] of [
      [902.7, "900", 902.7, 929.7, "929.7"],
      // the floating-point sum is 29.740000000000002: stored and compared to the hundredth it is DONE, not DIVERGED
      [2.74, "900", 2.74, 29.74, "29.74"],
    ] as const) {
      const { repo, rows } = memoryRows();
      const fake = fakeUnas({ "vevo@example.test": ACCOUNT(start) });
      const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
      const result = await service.accrueForSale({
        ...SALE,
        basisGross: basis,
        leftOutLineIds: [],
      });
      assert.deepEqual(result, {
        state: "DONE",
        points: 27,
        reason: null,
        balanceBefore: before,
        balanceAfter: after,
      });
      assert.equal(
        fake.calls[1],
        `write 4170 ${after} (${ON.POS_LOYALTY_UNAS_APPROVAL})`,
      );
      assert.equal(fake.accounts.get("vevo@example.test")![0]!.balance, after);
      const row = [...rows.values()][0]!;
      assert.equal(Number(row.balanceRead), after);
      assert.equal(row.state, "DONE");
      assert.equal(formatUnasPoints(after), written);
    }
  });

  it("a balance the UNAS keeps with a floating-point remainder: read to the hundredth, written exactly, its own remainder on the readback is DONE (acrobot 65616)", async () => {
    // the UNAS's raw text, as getCustomer gives it; the port parses it the way the client does
    let raw = "1265.2925";
    const writes: string[] = [];
    const port: UnasPointsPort = {
      find: async () => [
        { externalId: "75150422", balance: parseUnasPoints(raw) ?? null },
      ],
      write: async (_id, balance) => {
        writes.push(formatUnasPoints(balance));
        // the UNAS stores what it was sent with a remainder of its own
        raw = String(Number(formatUnasPoints(balance)) + 1e-10);
      },
    };
    const { repo, rows } = memoryRows();
    const service = new PosLoyaltyUnasService(repo, port, ON);
    const result = await service.accrueForSale({ ...SALE, basisGross: "900" });
    assert.deepEqual(result, {
      state: "DONE",
      points: 27,
      reason: null,
      balanceBefore: 1265.29,
      balanceAfter: 1292.29,
    });
    assert.deepEqual(writes, ["1292.29"]);
    assert.equal(raw, "1292.2900000001");
    assert.equal(Number([...rows.values()][0]!.balanceRead), 1292.29);

    // the negative zero around 0 is a zero balance: the accrual writes the points, not a negative sum
    raw = "-4.54747350886E-13";
    writes.length = 0;
    const second = await new PosLoyaltyUnasService(
      memoryRows().repo,
      port,
      ON,
    ).accrueForSale({ ...SALE, id: "sale-2", basisGross: "900" });
    assert.deepEqual(
      [second?.state, second?.balanceBefore, writes],
      ["DONE", 0, ["27"]],
    );
  });

  it("is off without the switch: no row, no call", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    const off = new PosLoyaltyUnasService(repo, fake.unas, {
      ...ON,
      POS_LOYALTY_UNAS: "off",
    });
    assert.equal(await off.accrueForSale(SALE), undefined);
    assert.equal(rows.size, 0);
    assert.deepEqual(fake.calls, []);
  });

  it("with the write switch off it only reads, and the row shows what it would have written (DRY_RUN)", async () => {
    const { repo } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    for (const [env, reason] of [
      [{ ...ON, POS_LOYALTY_UNAS_WRITE: "off" }, "WRITE_OFF"],
      [{ ...ON, POS_LOYALTY_UNAS_APPROVAL: "" }, "WRITE_NO_APPROVAL"],
    ] as const) {
      const service = new PosLoyaltyUnasService(
        memoryRows().repo,
        fake.unas,
        env,
      );
      assert.deepEqual(await service.accrueForSale(SALE), {
        state: "DRY_RUN",
        points: 300,
        reason,
        balanceBefore: 100,
        balanceAfter: 400,
      });
    }
    assert.equal(fake.calls.filter((c) => c.startsWith("write")).length, 0);
    void repo;
  });

  it("a write whose answer was lost is not added again: the retry sees the planned balance and is DONE without writing", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    fake.hooks.loseWriteAnswer = true;
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    assert.equal((await service.accrueForSale(SALE))?.state, "PENDING");
    assert.equal(await service.retryPending(new Date(Date.now() + 120_000)), 1);
    assert.equal(fake.accounts.get("vevo@example.test")![0]!.balance, 400);
    assert.equal(fake.calls.filter((c) => c.startsWith("write")).length, 1);
    assert.equal([...rows.values()][0]!.state, "DONE");
  });

  it("a failed write is retried with the SAME planned number, not a new sum", async () => {
    const { repo } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    fake.hooks.failWrite = true;
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    assert.equal((await service.accrueForSale(SALE))?.state, "PENDING");
    fake.hooks.failWrite = false;
    await service.retryPending(new Date(Date.now() + 120_000));
    assert.deepEqual(
      fake.calls
        .filter((c) => c.startsWith("write"))
        .map((c) => c.split(" ").slice(0, 3).join(" ")),
      ["write 4170 400", "write 4170 400"],
    );
  });

  it("a balance moved between the read and the write is DIVERGED, with what was found, and not retried", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    fake.hooks.moveBeforeWrite = 50;
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    assert.equal((await service.accrueForSale(SALE))?.state, "DIVERGED");
    const row = [...rows.values()][0]!;
    assert.equal(row.reason, "READBACK_MISMATCH");
    assert.equal(row.balanceRead, 150);
    assert.equal(await service.retryPending(new Date(Date.now() + 120_000)), 0);
    assert.equal(fake.calls.filter((c) => c.startsWith("write")).length, 1);
  });

  it("a retry that finds a third balance writes nothing (DIVERGED)", async () => {
    const { repo } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    fake.hooks.failWrite = true;
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    await service.accrueForSale(SALE);
    fake.hooks.failWrite = false;
    fake.accounts.get("vevo@example.test")![0]!.balance = 120;
    await service.retryPending(new Date(Date.now() + 120_000));
    assert.equal(fake.calls.filter((c) => c.startsWith("write")).length, 1);
  });

  it("skips without an address, without an account, with two accounts, or with an unknown balance; a webshop outage waits", async () => {
    const cases: Array<
      [string | null, Record<string, UnasPointsAccount[]>, string]
    > = [
      [null, {}, "NO_EMAIL"],
      ["vevo@example.test", {}, "NO_UNAS_ACCOUNT"],
      [
        "vevo@example.test",
        {
          "vevo@example.test": [
            { externalId: "1", balance: 5 },
            { externalId: "2", balance: 5 },
          ],
        },
        "UNAS_AMBIGUOUS",
      ],
      [
        "vevo@example.test",
        { "vevo@example.test": ACCOUNT(null) },
        "BALANCE_UNKNOWN",
      ],
    ];
    for (const [email, accounts, reason] of cases) {
      const { repo } = memoryRows(email);
      const fake = fakeUnas(accounts);
      const result = await new PosLoyaltyUnasService(
        repo,
        fake.unas,
        ON,
      ).accrueForSale(SALE);
      assert.deepEqual(
        [result?.state, result?.reason],
        ["SKIPPED", reason],
        reason,
      );
      assert.equal(fake.calls.filter((c) => c.startsWith("write")).length, 0);
    }
    const { repo } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    fake.hooks.failFind = 1;
    assert.equal(
      (await new PosLoyaltyUnasService(repo, fake.unas, ON).accrueForSale(SALE))
        ?.state,
      "PENDING",
    );
  });

  it("the same sale again is the same row: nothing is written twice", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    await service.accrueForSale(SALE);
    assert.equal((await service.accrueForSale(SALE))?.state, "DONE");
    assert.equal(rows.size, 1);
    assert.equal(fake.calls.filter((c) => c.startsWith("write")).length, 1);
  });

  it("the till's balance comes from the UNAS, and is null without a single known account", async () => {
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(250) });
    const service = new PosLoyaltyUnasService(memoryRows().repo, fake.unas, ON);
    assert.equal(await service.balanceFor("vevo@example.test"), 250);
    // a fraction is shown rounded DOWN, as a whole number (acrobot 65561): 902.7 is 902, not 903
    fake.accounts.set("tort@example.test", [
      { externalId: "9", balance: 902.7 },
    ]);
    assert.equal(await service.balanceFor("tort@example.test"), 902);
    assert.equal(await service.balanceFor("nincs@example.test"), null);
    assert.equal(await service.balanceFor(null), null);
    fake.hooks.failFind = 1;
    assert.equal(await service.balanceFor("vevo@example.test"), null);
    assert.equal(
      await new PosLoyaltyUnasService(memoryRows().repo, fake.unas, {
        ...ON,
        POS_LOYALTY_UNAS: "off",
      }).balanceFor("vevo@example.test"),
      null,
    );
  });
});

describe("two chains on the same customer (barracuda, #3164)", () => {
  it("are serialized: two overlapping sales end at B + p1 + p2, each DONE on its own numbers", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    const [first, second] = await Promise.all([
      service.accrueForSale({ ...SALE, id: "sale-1", basisGross: "10000" }),
      service.accrueForSale({ ...SALE, id: "sale-2", basisGross: "20000" }),
    ]);
    assert.equal(first?.state, "DONE");
    assert.equal(second?.state, "DONE");
    assert.equal(
      fake.accounts.get("vevo@example.test")![0]!.balance,
      100 + 300 + 600,
    );
    const byBefore = [...rows.values()]
      .map((r) => [Number(r.balanceBefore), Number(r.balanceAfter)])
      .sort((a, b) => a[0]! - b[0]!);
    assert.deepEqual(byBefore, [
      [100, 400],
      [400, 1000],
    ]);
  });
});

describe("the dry run", () => {
  it("reads one customer and says what it would write, writing nothing whatever the switches say", async () => {
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    const service = new PosLoyaltyUnasService(memoryRows().repo, fake.unas, ON);
    const out: string[] = [];
    const code = await runPosLoyaltyUnasDryRun(
      ["--email", "vevo@example.test", "--gross", "10000"],
      service,
      {
        stdout: (t) => out.push(t),
        stderr: (t) => out.push(t),
      },
    );
    assert.equal(code, 0);
    const printed = JSON.parse(out.join(""));
    assert.deepEqual(
      {
        points: printed.points,
        before: printed.balanceBefore,
        after: printed.balanceAfter,
        id: printed.unasCustomerId,
      },
      { points: 300, before: 100, after: 400, id: "4170" },
    );
    assert.doesNotMatch(out.join(""), /vevo@example\.test/);
    assert.deepEqual(fake.calls, ["find vevo@example.test"]);
  });

  it("over HTTP by customer id: the address stays on the server, nothing is written, the switches are shown", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    const service = new PosLoyaltyUnasService(repo, fake.unas, {
      ...ON,
      POS_LOYALTY_UNAS_WRITE: "off",
    });
    const result = await service.dryRunForCustomer({
      customerId: "os-1",
      basisGross: 10000,
    });
    assert.deepEqual(result, {
      percent: 3,
      points: 300,
      switches: {
        enabled: true,
        write: false,
        approval: ON.POS_LOYALTY_UNAS_APPROVAL,
      },
      unasCustomerId: "4170",
      balanceBefore: 100,
      balanceAfter: 400,
    });
    assert.doesNotMatch(JSON.stringify(result), /vevo@example\.test/);
    assert.deepEqual(fake.calls, ["find vevo@example.test"]);
    assert.equal(rows.size, 0);
  });

  it("over HTTP: an unknown customer is 404, no address is NO_EMAIL without asking the UNAS, a UNAS failure is 503", async () => {
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(100) });
    const service = new PosLoyaltyUnasService(memoryRows().repo, fake.unas, ON);
    await assert.rejects(
      service.dryRunForCustomer({ customerId: "nincs", basisGross: 10000 }),
      /Nincs ilyen vevő/,
    );
    const noAddress = new PosLoyaltyUnasService(
      memoryRows(null).repo,
      fake.unas,
      ON,
    );
    const skipped = await noAddress.dryRunForCustomer({
      customerId: "os-1",
      basisGross: 10000,
    });
    assert.equal("skipped" in skipped ? skipped.skipped : null, "NO_EMAIL");
    assert.deepEqual(fake.calls, []);
    fake.hooks.failFind = 1;
    await assert.rejects(
      service.dryRunForCustomer({ customerId: "os-1", basisGross: 10000 }),
      /A UNAS olvasása nem sikerült: TIMEOUT/,
    );
  });

  it("refuses a missing address or amount", async () => {
    const out: string[] = [];
    const code = await runPosLoyaltyUnasDryRun(
      ["--email", "x"],
      { dryRun: async () => ({}) as never },
      {
        stdout: (t) => out.push(t),
        stderr: (t) => out.push(t),
      },
    );
    assert.equal(code, 2);
    assert.equal(out.join(""), DRY_RUN_USAGE);
  });
});

describe("PosLoyaltyUnasService.accrueForSaleLines", () => {
  it("leaves the sale items out of the basis, and counts a manual line (no variant)", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(0) });
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    const result = await service.accrueForSaleLines({
      id: "sale-9",
      orderNumber: "POS-9",
      customerId: "os-1",
      lines: [
        { id: "sor-1", variantId: "rendes-1", lineGross: "10000" },
        { id: "sor-2", variantId: "akcios-1", lineGross: "50000" },
        { id: "sor-3", variantId: null, lineGross: "1000" },
      ],
    });
    assert.equal(result?.points, 330);
    assert.equal([...rows.values()][0]!.basisGross.toString(), "11000");
    assert.deepEqual([...rows.values()][0]!.leftOutLineIds, ["sor-2"]);
  });

  it("applies the receipt's discount to what is left after the sale items (barracuda: no points on money not paid)", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(0) });
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    const result = await service.accrueForSaleLines({
      id: "sale-10",
      orderNumber: "POS-10",
      customerId: "os-1",
      orderDiscountPercent: "10",
      lines: [
        { id: "sor-4", variantId: "rendes-1", lineGross: "100000" },
        { id: "sor-5", variantId: "akcios-1", lineGross: "50000" },
      ],
    });
    assert.equal([...rows.values()][0]!.basisGross.toString(), "90000");
    assert.equal(result?.points, 2700);
  });

  it("the part paid with points earns none: the basis takes the paid share (e295215d)", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({ "vevo@example.test": ACCOUNT(0) });
    const service = new PosLoyaltyUnasService(repo, fake.unas, ON);
    const result = await service.accrueForSaleLines({
      id: "sale-11",
      orderNumber: "POS-11",
      customerId: "os-1",
      paidShare: "0.75",
      lines: [{ id: "sor-6", variantId: null, lineGross: "40000" }],
    });
    assert.equal([...rows.values()][0]!.basisGross.toString(), "30000");
    assert.equal(result?.points, 900);
  });

  it("is off without the switch", async () => {
    const { repo, rows } = memoryRows();
    const fake = fakeUnas({});
    const off = new PosLoyaltyUnasService(repo, fake.unas, {
      ...ON,
      POS_LOYALTY_UNAS: "off",
    });
    assert.equal(
      await off.accrueForSaleLines({
        id: "s",
        orderNumber: "P",
        customerId: "c",
        lines: [{ id: "sor-7", variantId: null, lineGross: "1000" }],
      }),
      undefined,
    );
    assert.equal(rows.size, 0);
  });
});
