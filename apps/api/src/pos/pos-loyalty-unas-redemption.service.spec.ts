import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma, type PosLoyaltyRedemption } from "@acropora/database";

import type { PosLoyaltyRepository } from "./pos-loyalty.repository.js";
import { PosLoyaltyUnasRedemptionService } from "./pos-loyalty-unas-redemption.service.js";
import type {
  UnasPointsAccount,
  UnasPointsPort,
} from "./pos-loyalty-unas.ports.js";
import type { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";

/**
 * THE STORE REDEMPTION FROM THE SHARED UNAS BALANCE (e295215d). WHAT TURNS IT RED: a redemption without its switch, the write or the
 * approval; one the rule refuses, or above the balance, reaching the UNAS; a debit not read back before the sale may start; a lost write
 * answer that takes the points twice or loses them; a retry with the same key that debits again; an undo that writes over a balance
 * someone else moved; a released debit that does not give the points back; the scheduler touching a webshop (Medusa) row.
 */
const ON = {
  LOYALTY_CARD: "on",
  POS_LOYALTY_UNAS: "on",
  POS_LOYALTY_UNAS_WRITE: "on",
  POS_LOYALTY_UNAS_APPROVAL: "Balázs, teszt",
  POS_LOYALTY_UNAS_REDEEM: "on",
};
const EMAIL = "vevo@example.invalid";
const NOW = new Date("2026-12-03T18:00:00Z");

/** The UNAS: one account whose balance a write sets; a write can fail before or after it lands, or land another number. */
function fakeUnas(balance: number | null, accounts = 1) {
  /** another address and its own account (barracuda on #3198: the OS e-mail changed between the debit and the undo) */
  const other = {
    email: "masik@example.invalid",
    externalId: "999",
    balance: 0,
  };
  let late: (() => void) | null = null;
  const state = {
    balance,
    writes: [] as Array<[string, number, string]>,
    reads: 0,
  };
  const plan = {
    /** "late": the write's answer is an error, and the UNAS applies it only when `land()` is called (a delayed write) */
    failWrite: null as null | "before" | "after" | "late",
    landInstead: null as number | null,
    failRead: false,
    moveAfterPlan: null as number | null,
  };
  const port: UnasPointsPort = {
    find: async (email) => {
      state.reads += 1;
      if (plan.failRead)
        throw Object.assign(new Error("down"), { code: "UNAS_DOWN" });
      if (email === other.email)
        return [{ externalId: other.externalId, balance: other.balance }];
      if (email !== EMAIL) return [];
      return Array.from({ length: accounts }, (_, i): UnasPointsAccount => ({
        externalId: `41${i}`,
        balance: state.balance,
      }));
    },
    write: async (externalId, value, approval) => {
      if (plan.failWrite === "before")
        throw Object.assign(new Error("timeout"), { code: "UNAS_TIMEOUT" });
      if (plan.failWrite === "late") {
        late = () => {
          state.writes.push([externalId, value, approval]);
          state.balance = value;
        };
        throw Object.assign(new Error("timeout"), { code: "UNAS_TIMEOUT" });
      }
      state.writes.push([externalId, value, approval]);
      state.balance = plan.landInstead ?? value;
      if (plan.failWrite === "after")
        throw Object.assign(new Error("timeout"), { code: "UNAS_TIMEOUT" });
    },
  };
  const land = () => {
    late?.();
    late = null;
  };
  return { port, state, plan, other, land };
}

/** The redemption rows in memory, with the repository's contract (claim, the atomic undo claim, the unfinished rows by ledger). */
function fakeRows() {
  const rows = new Map<string, PosLoyaltyRedemption>();
  const resolved: Array<{ id: string; userId: string; note: string }> = [];
  let n = 0;
  const base = (over: Partial<PosLoyaltyRedemption>): PosLoyaltyRedemption => ({
    id: `red-${++n}`,
    redeemKey: "x",
    customerId: "cus-1",
    medusaCustomerId: null,
    ledger: "UNAS",
    points: 0,
    valueHuf: new Prisma.Decimal(0),
    pointValueHuf: 1,
    state: "DEBITED",
    salesOrderId: null,
    entryId: null,
    undoEntryId: null,
    attempts: 0,
    lastError: null,
    unasCustomerId: null,
    balanceBefore: null,
    balanceAfter: null,
    balanceRead: null,
    approval: null,
    reason: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  });
  const repo = {
    redemptionByKey: async (key: string) =>
      [...rows.values()].find((r) => r.redeemKey === key) ?? null,
    claimUnasRedemption: async (input: {
      redeemKey: string;
      customerId: string;
      unasCustomerId: string;
      points: number;
      valueHuf: number;
      balanceBefore: number;
      balanceAfter: number;
      approval: string;
    }) => {
      const existing = [...rows.values()].find(
        (r) => r.redeemKey === input.redeemKey,
      );
      if (existing) return { row: existing, created: false };
      const row = base({
        ...input,
        valueHuf: new Prisma.Decimal(input.valueHuf),
        balanceBefore: new Prisma.Decimal(input.balanceBefore),
        balanceAfter: new Prisma.Decimal(input.balanceAfter),
      });
      rows.set(row.id, row);
      return { row, created: true };
    },
    findRedemption: async (id: string) => rows.get(id) ?? null,
    updateRedemption: async (id: string, data: Record<string, unknown>) => {
      const row = rows.get(id)!;
      const next = { ...row } as Record<string, unknown>;
      for (const [k, v] of Object.entries(data))
        next[k] =
          typeof v === "number" && k.startsWith("balance")
            ? new Prisma.Decimal(v)
            : v;
      rows.set(id, next as PosLoyaltyRedemption);
      return next as PosLoyaltyRedemption;
    },
    claimUndo: async (id: string) => {
      const row = rows.get(id);
      if (!row || row.state !== "DEBITED" || row.salesOrderId) return false;
      rows.set(id, { ...row, state: "UNDO_PENDING" });
      return true;
    },
    resolveDivergedRedemption: async (
      id: string,
      userId: string,
      note: string,
    ) => {
      const row = rows.get(id);
      if (!row || row.ledger !== "UNAS" || row.state !== "DIVERGED")
        return null;
      const next = {
        ...row,
        state: "UNDONE" as const,
        reason: "RESOLVED_BY_HAND",
        lastError: null,
      };
      rows.set(id, next);
      resolved.push({ id, userId, note });
      return next;
    },
    unfinishedRedemptions: async (
      before: Date,
      _limit: number,
      ledger: "MEDUSA" | "UNAS" = "MEDUSA",
    ) =>
      [...rows.values()].filter(
        (r) =>
          r.ledger === ledger &&
          ["DEBITED", "UNDO_PENDING"].includes(r.state) &&
          !r.salesOrderId &&
          r.updatedAt <= before,
      ),
  };
  return {
    rows,
    repo: repo as unknown as PosLoyaltyRepository,
    base,
    resolved,
  };
}

function build(
  env: NodeJS.ProcessEnv = ON,
  balance: number | null = 1500,
  accounts = 1,
  email: string | null = EMAIL,
) {
  const unas = fakeUnas(balance, accounts);
  const store = fakeRows();
  /** the OS customer's address now: a test can change it between the debit and the undo */
  const who = { email };
  const customers = {
    customerEmail: async () => who.email,
    withCustomerLock: async <T>(_e: string, run: () => Promise<T>) => run(),
  } as unknown as PosLoyaltyUnasRepository;
  const service = new PosLoyaltyUnasRedemptionService(
    store.repo,
    customers,
    unas.port,
    env,
  );
  return { service, unas, store, who };
}

const request = (
  over: Partial<{
    customerId: string;
    key: string;
    points: number;
    payableGross: number;
  }> = {},
) => ({
  customerId: "cus-1",
  key: "kulcs-unas-0001",
  points: 1000,
  payableGross: 40_000,
  ...over,
});

describe("PosLoyaltyUnasRedemptionService.reserve: the switches and the rule", () => {
  it("refuses without the card, without its own switch, and without the write and the approval, before the UNAS is asked", async () => {
    for (const [env, message] of [
      [{ ...ON, LOYALTY_CARD: "off" }, /törzskártya|kártya/i],
      [{ ...ON, POS_LOYALTY_UNAS_REDEEM: "off" }, /ki van kapcsolva/],
      [
        { ...ON, POS_LOYALTY_UNAS_WRITE: "off" },
        /írás és a jóváhagyás is kell/,
      ],
      [
        { ...ON, POS_LOYALTY_UNAS_APPROVAL: "" },
        /írás és a jóváhagyás is kell/,
      ],
    ] as const) {
      const { service, unas } = build(env);
      await assert.rejects(
        service.reserve(request()),
        (e: unknown) =>
          e instanceof BadRequestException &&
          message.test((e as Error).message),
      );
      assert.equal(unas.state.reads, 0);
    }
  });

  it("the rule (the UNAS webshop's defaults: 30 000 Ft, 100 points, 100 %) refuses before the UNAS is asked", async () => {
    const { service, unas } = build();
    await assert.rejects(
      service.reserve(request({ payableGross: 29_999 })),
      BadRequestException,
    );
    await assert.rejects(
      service.reserve(request({ points: 99 })),
      BadRequestException,
    );
    await assert.rejects(
      service.reserve(request({ points: 40_001, payableGross: 40_000 })),
      BadRequestException,
    );
    await assert.rejects(
      service.reserve(request({ key: "rossz kulcs!" })),
      BadRequestException,
    );
    assert.equal(unas.state.reads, 0);
  });

  it("no e-mail, no account, two accounts, or a balance below the points: refused, nothing written, no row", async () => {
    for (const [args, message] of [
      [[ON, 1500, 1, null], /e-mail-cím kell/],
      [[ON, 1500, 0], /nincs webshop-fiók/],
      [[ON, 1500, 2], /több webshop-fiók/],
      [[ON, null], /nem adta meg/],
      [[ON, 999.5], /egyenlege 999 pont/],
    ] as const) {
      const { service, unas, store } = build(
        ...(args as unknown as Parameters<typeof build>),
      );
      await assert.rejects(
        service.reserve(request()),
        (e: unknown) =>
          e instanceof BadRequestException &&
          message.test((e as Error).message),
      );
      assert.deepEqual(unas.state.writes, []);
      assert.equal(store.rows.size, 0);
    }
  });
});

describe("PosLoyaltyUnasRedemptionService.reserve: the debit", () => {
  it("reads, stores the plan, writes the balance minus the points with the approval, reads it back: then the sale may start", async () => {
    const { service, unas, store } = build(ON, 1500);
    const reserved = await service.reserve(request());
    assert.deepEqual(reserved, { id: "red-1", points: 1000, valueHuf: 1000 });
    assert.deepEqual(unas.state.writes, [["410", 500, "Balázs, teszt"]]);
    const row = store.rows.get("red-1")!;
    assert.deepEqual(
      [
        row.ledger,
        row.state,
        Number(row.balanceBefore),
        Number(row.balanceAfter),
        Number(row.balanceRead),
        row.approval,
        row.unasCustomerId,
      ],
      ["UNAS", "DEBITED", 1500, 500, 500, "Balázs, teszt", "410"],
    );
  });

  it("keeps a fractional balance exact (902.7 - 300 = 602.7)", async () => {
    const { service, unas } = build(ON, 902.7);
    await service.reserve(request({ points: 300 }));
    assert.deepEqual(
      unas.state.writes.map((w) => w[1]),
      [602.7],
    );
  });

  it("the same key again after the debit: the same reservation, no second debit; another customer or points with it: 409", async () => {
    const { service, unas } = build(ON, 1500);
    const first = await service.reserve(request());
    assert.deepEqual(await service.reserve(request()), first);
    assert.equal(unas.state.writes.length, 1);
    await assert.rejects(
      service.reserve(request({ points: 1001 })),
      ConflictException,
    );
    await assert.rejects(
      service.reserve(request({ customerId: "cus-2" })),
      ConflictException,
    );
  });

  it("a write whose answer was lost AFTER it landed: no undo in the same call, the row waits; the scheduler later gives the points back", async () => {
    const { service, unas, store } = build(ON, 1500);
    unas.plan.failWrite = "after";
    await assert.rejects(
      service.reserve(request()),
      ServiceUnavailableException,
    );
    unas.plan.failWrite = null;
    // the debit landed (500); nothing was written back in the failed call: an uncertain write is decided later (barracuda on #3198)
    assert.deepEqual(
      unas.state.writes.map((w) => w[1]),
      [500],
    );
    assert.equal(store.rows.get("red-1")!.state, "UNDO_PENDING");
    assert.equal(
      await service.retryUnfinished(new Date(NOW.getTime() + 5 * 60_000)),
      0,
      "not before the stale time",
    );
    assert.equal(
      await service.retryUnfinished(new Date(NOW.getTime() + 16 * 60_000)),
      1,
    );
    assert.deepEqual(
      unas.state.writes.map((w) => w[1]),
      [500, 1500],
    );
    assert.equal(unas.state.balance, 1500);
    assert.equal(store.rows.get("red-1")!.state, "UNDONE");
  });

  it("a write that never landed: the row waits, and the scheduler finds the old balance and writes nothing", async () => {
    const { service, unas, store } = build(ON, 1500);
    unas.plan.failWrite = "before";
    await assert.rejects(
      service.reserve(request()),
      ServiceUnavailableException,
    );
    assert.equal(store.rows.get("red-1")!.state, "UNDO_PENDING");
    assert.equal(
      await service.retryUnfinished(new Date(NOW.getTime() + 16 * 60_000)),
      1,
    );
    assert.equal(unas.state.balance, 1500);
    assert.deepEqual(unas.state.writes, []);
    assert.equal(store.rows.get("red-1")!.state, "UNDONE");
  });

  it("a write that lands LATE, after its error answer: the points are not lost (barracuda on #3198, point 1)", async () => {
    const { service, unas, store } = build(ON, 1500);
    unas.plan.failWrite = "late";
    await assert.rejects(
      service.reserve(request()),
      ServiceUnavailableException,
    );
    unas.plan.failWrite = null;
    // the delayed write arrives after the call answered: an undo that had decided at once ("nothing landed") would lose these points
    unas.land();
    assert.equal(unas.state.balance, 500);
    assert.equal(store.rows.get("red-1")!.state, "UNDO_PENDING");
    assert.equal(
      await service.retryUnfinished(new Date(NOW.getTime() + 16 * 60_000)),
      1,
    );
    assert.equal(unas.state.balance, 1500, "the points are back");
    assert.equal(store.rows.get("red-1")!.state, "UNDONE");
  });

  it("the OS address changed after the debit and now finds ANOTHER UNAS account: no decision on it, no write, DIVERGED (point 2)", async () => {
    const { service, unas, store, who } = build(ON, 1500);
    const reserved = await service.reserve(request());
    assert.equal(unas.state.balance, 500);
    // the new address's account happens to hold the debit's "before" value
    who.email = unas.other.email;
    unas.other.balance = 1500;
    await service.release(reserved.id);
    assert.deepEqual(
      [store.rows.get(reserved.id)!.state, store.rows.get(reserved.id)!.reason],
      ["DIVERGED", "ACCOUNT_CHANGED"],
    );
    assert.equal(
      unas.state.writes.length,
      1,
      "nothing written back to either account",
    );
    assert.equal(unas.state.balance, 500);
    assert.equal(unas.other.balance, 1500);
  });

  it("a read-back that is not the planned balance: DIVERGED, the sale does not start, nothing more is written", async () => {
    const { service, unas, store } = build(ON, 1500);
    unas.plan.landInstead = 777;
    await assert.rejects(service.reserve(request()), /nem igazolható/);
    assert.deepEqual(
      [store.rows.get("red-1")!.state, store.rows.get("red-1")!.reason],
      ["DIVERGED", "READBACK_MISMATCH"],
    );
    assert.equal(unas.state.writes.length, 1);
  });

  it("a planned, unconfirmed row met again with the balance moved by something else: DIVERGED, no write over it", async () => {
    const { service, unas, store } = build(ON, 1500);
    const planned = store.base({
      redeemKey: "kulcs-unas-0001",
      points: 1000,
      valueHuf: new Prisma.Decimal(1000),
      unasCustomerId: "410",
      balanceBefore: new Prisma.Decimal(1500),
      balanceAfter: new Prisma.Decimal(500),
      approval: "Balázs, teszt",
    });
    store.rows.set(planned.id, planned);
    unas.state.balance = 1600;
    await assert.rejects(service.reserve(request()), /megváltozott/);
    assert.equal(store.rows.get(planned.id)!.state, "DIVERGED");
    assert.deepEqual(unas.state.writes, []);
  });
});

describe("PosLoyaltyUnasRedemptionService.release and the scheduler", () => {
  it("a sale that was not written gives the points back: the old balance is written and read back", async () => {
    const { service, unas, store } = build(ON, 1500);
    const reserved = await service.reserve(request());
    await service.release(reserved.id);
    assert.equal(unas.state.balance, 1500);
    assert.deepEqual(
      unas.state.writes.map((w) => w[1]),
      [500, 1500],
    );
    assert.equal(store.rows.get(reserved.id)!.state, "UNDONE");
  });

  it("a completed sale's redemption is not released; a balance moved meanwhile is not written over (DIVERGED)", async () => {
    const done = build(ON, 1500);
    const r1 = await done.service.reserve(request());
    done.store.rows.set(r1.id, {
      ...done.store.rows.get(r1.id)!,
      state: "COMPLETED",
      salesOrderId: "so-1",
    });
    await done.service.release(r1.id);
    assert.equal(done.unas.state.balance, 500);

    const moved = build(ON, 1500);
    const r2 = await moved.service.reserve(request());
    moved.unas.state.balance = 530; // a webshop order closed meanwhile
    await moved.service.release(r2.id);
    assert.equal(moved.unas.state.balance, 530);
    assert.deepEqual(
      [moved.store.rows.get(r2.id)!.state, moved.store.rows.get(r2.id)!.reason],
      ["DIVERGED", "UNDO_BALANCE_MOVED"],
    );
  });

  it("the scheduler gives back a stale, sale-less debit, and does not touch a webshop (Medusa) row", async () => {
    const { service, unas, store } = build(ON, 1500);
    const reserved = await service.reserve(request());
    const medusa = store.base({
      ledger: "MEDUSA",
      medusaCustomerId: "cus_medusa",
      redeemKey: "medusa-0001",
      points: 100,
    });
    store.rows.set(medusa.id, medusa);
    assert.equal(
      await service.retryUnfinished(new Date(NOW.getTime() + 5 * 60_000)),
      0,
      "not yet stale",
    );
    assert.equal(
      await service.retryUnfinished(new Date(NOW.getTime() + 16 * 60_000)),
      1,
    );
    assert.equal(unas.state.balance, 1500);
    assert.equal(store.rows.get(reserved.id)!.state, "UNDONE");
    assert.equal(store.rows.get(medusa.id)!.state, "DEBITED");
  });
});

describe("PosLoyaltyUnasRedemptionService.resolveDiverged (barracuda on #432: the way a DIVERGED row closes)", () => {
  it("closes a DIVERGED UNAS row as UNDONE with the person and the note, and writes nothing to the UNAS", async () => {
    const { service, unas, store } = build(ON, 1500);
    unas.plan.landInstead = 777;
    await assert.rejects(service.reserve(request()), /nem igazolható/);
    const writes = unas.state.writes.length;
    assert.deepEqual(
      await service.resolveDiverged(
        "red-1",
        "user-9",
        "  A webshopban 1500-ra javitottam kezzel.  ",
      ),
      {
        id: "red-1",
        state: "UNDONE",
        reason: "RESOLVED_BY_HAND",
      },
    );
    assert.deepEqual(store.resolved, [
      {
        id: "red-1",
        userId: "user-9",
        note: "A webshopban 1500-ra javitottam kezzel.",
      },
    ]);
    assert.equal(
      unas.state.writes.length,
      writes,
      "nothing written to the UNAS",
    );
  });

  it("refuses an unknown row, a webshop (Medusa) row (404), and a row that is not DIVERGED (409)", async () => {
    const { service, store } = build(ON, 1500);
    await assert.rejects(
      service.resolveDiverged("nincs", "u", "tiz karakter"),
      NotFoundException,
    );
    // a padded one-letter note is refused before anything is read
    await assert.rejects(
      service.resolveDiverged("nincs", "u", "          x          "),
      BadRequestException,
    );
    const medusa = store.base({
      ledger: "MEDUSA",
      medusaCustomerId: "cus_m",
      state: "DIVERGED",
    });
    store.rows.set(medusa.id, medusa);
    await assert.rejects(
      service.resolveDiverged(medusa.id, "u", "tiz karakter"),
      NotFoundException,
    );
    const reserved = await service.reserve(request());
    await assert.rejects(
      service.resolveDiverged(reserved.id, "u", "tiz karakter"),
      ConflictException,
    );
    assert.equal(store.resolved.length, 0);
  });
});
