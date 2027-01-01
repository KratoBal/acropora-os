import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { HttpException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma, type PosLoyaltyRedemption } from "@acropora/database";

import {
  POS_REDEMPTION_STALE_MS,
  PosLoyaltyRedemptionService,
} from "./pos-loyalty-redemption.service.js";
import {
  PosLoyaltyShopError,
  type PosLoyaltyLinker,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";
import type { PosLoyaltyRepository } from "./pos-loyalty.repository.js";

const KEY = "kulcs-0001-aaaa";
const NOW = new Date("2026-12-02T18:00:00Z");

/** A tár a memóriában, ugyanazzal a szerződéssel: egy kulcs egy sor, és a visszaírás kijelölése csak a még le nem zárt sorra sikerül. */
function memoryRows() {
  const rows = new Map<string, PosLoyaltyRedemption>();
  let n = 0;
  const repo = {
    redemptionByKey: async (key: string) =>
      [...rows.values()].find((r) => r.redeemKey === key) ?? null,
    claimRedemption: async (input: {
      redeemKey: string;
      customerId: string;
      medusaCustomerId: string;
      points: number;
      valueHuf: number;
      pointValueHuf: number;
    }) => {
      const existing = [...rows.values()].find(
        (r) => r.redeemKey === input.redeemKey,
      );
      if (existing) return { row: existing, created: false };
      n += 1;
      const row: PosLoyaltyRedemption = {
        id: `red-${n}`,
        redeemKey: input.redeemKey,
        customerId: input.customerId,
        medusaCustomerId: input.medusaCustomerId,
        points: input.points,
        valueHuf: new Prisma.Decimal(input.valueHuf),
        pointValueHuf: input.pointValueHuf,
        state: "DEBITED",
        salesOrderId: null,
        entryId: null,
        undoEntryId: null,
        attempts: 0,
        lastError: null,
        ledger: "MEDUSA",
        unasCustomerId: null,
        balanceBefore: null,
        balanceAfter: null,
        balanceRead: null,
        approval: null,
        reason: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
      rows.set(row.id, row);
      return { row, created: true };
    },
    findRedemption: async (id: string) => rows.get(id) ?? null,
    updateRedemption: async (id: string, data: Record<string, unknown>) => {
      const next = { ...rows.get(id)!, ...data } as PosLoyaltyRedemption;
      rows.set(id, next);
      return next;
    },
    claimUndo: async (id: string) => {
      const row = rows.get(id);
      if (!row || row.state !== "DEBITED" || row.salesOrderId) return false;
      rows.set(id, { ...row, state: "UNDO_PENDING" });
      return true;
    },
    unfinishedRedemptions: async (before: Date, limit: number) =>
      [...rows.values()]
        .filter(
          (r) =>
            (r.state === "DEBITED" || r.state === "UNDO_PENDING") &&
            !r.salesOrderId &&
            r.updatedAt <= before,
        )
        .slice(0, limit),
  } as unknown as PosLoyaltyRepository;
  return { repo, rows };
}

type ShopCall = {
  customerId: string;
  points: number;
  reason: string;
  reference: string;
};

function build(
  options: {
    balance?: number | (() => Promise<number>);
    adjust?: (call: ShopCall) => Promise<void>;
    redemptionEnabled?: boolean;
    /** `LOYALTY_CARD` in the service's environment; default on (the live default is off). */
    card?: string;
    link?: () => Promise<{ medusaCustomerId: string; source: string }>;
  } = {},
) {
  const memory = memoryRows();
  const calls: ShopCall[] = [];
  const shop: PosLoyaltyShop = {
    settings: async () => ({
      accrualEnabled: true,
      percent: 3,
      onSaleItems: false,
      pointValueHuf: 1,
      redemption: {
        enabled: options.redemptionEnabled ?? true,
        minPoints: 100,
        minOrderHuf: 5000,
        maxPercent: 50,
      },
    }),
    adjust: async (call) => {
      if (options.adjust) await options.adjust(call);
      calls.push(call);
      return { entryId: `entry-${calls.length}`, balance: 0, created: true };
    },
    balance: async () =>
      typeof options.balance === "function"
        ? options.balance()
        : (options.balance ?? 3000),
  };
  const linker: PosLoyaltyLinker = {
    // the redemption resolves the link with `medusaCustomerFor`; the lookup's `existingFor` is not this service's path
    existingFor: async () => "cus_1",
    medusaCustomerFor:
      options.link ??
      (async () => ({ medusaCustomerId: "cus_1", source: "linked" })),
  };
  const service = new PosLoyaltyRedemptionService(memory.repo, shop, linker, {
    LOYALTY_CARD: options.card ?? "on",
  });
  return { service, calls, ...memory };
}

const request = {
  customerId: "os-cus-1",
  key: KEY,
  points: 1000,
  payableGross: 10000,
};

const rejects = (promise: Promise<unknown>, status: number) =>
  assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HttpException, "HTTP kivétel kell");
    assert.equal(error.getStatus(), status);
    return true;
  });

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.POS_LOYALTY_REDEMPTION;
  process.env.POS_LOYALTY_REDEMPTION = "on";
});
afterEach(() => {
  if (saved === undefined) delete process.env.POS_LOYALTY_REDEMPTION;
  else process.env.POS_LOYALTY_REDEMPTION = saved;
});

describe("PosLoyaltyRedemptionService.reserve", () => {
  it("debits the points once under the key's reference and keeps a DEBITED row with the entry", async () => {
    const { service, calls, rows } = build();
    const reservation = await service.reserve(request);
    assert.deepEqual(
      { points: reservation.points, valueHuf: reservation.valueHuf },
      { points: 1000, valueHuf: 1000 },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.points, -1000);
    assert.equal(calls[0]!.reference, `pos-redeem:${KEY}`);
    assert.equal(calls[0]!.customerId, "cus_1");
    const row = [...rows.values()][0]!;
    assert.equal(row.state, "DEBITED");
    assert.equal(row.entryId, "entry-1");
  });

  it("the store switch is OFF by default: nothing is debited and no row appears", async () => {
    delete process.env.POS_LOYALTY_REDEMPTION;
    const { service, calls, rows } = build();
    await rejects(service.reserve(request), 400);
    assert.equal(calls.length, 0);
    assert.equal(rows.size, 0);
  });

  it("the card's own switch (LOYALTY_CARD) is the parent: off, nothing is debited and no row appears, although the redemption switch is on", async () => {
    for (const card of ["off", "", "true", "ON"]) {
      const { service, calls, rows } = build({ card });
      await rejects(service.reserve(request), 400);
      assert.equal(calls.length, 0, card);
      assert.equal(rows.size, 0, card);
    }
  });

  it("a switched-off card still gives back what an earlier debit took: the write-back and the scheduler do not depend on it", async () => {
    const on = build({});
    const reservation = await on.service.reserve(request);
    const off = new PosLoyaltyRedemptionService(
      on.repo,
      {
        settings: async () => {
          throw new Error("not read");
        },
        adjust: async (call: ShopCall) => {
          on.calls.push(call);
          return {
            entryId: `entry-${on.calls.length}`,
            balance: 0,
            created: true,
          };
        },
        balance: async () => 0,
      } as unknown as PosLoyaltyShop,
      {
        medusaCustomerFor: async () => ({
          medusaCustomerId: "cus_1",
          source: "linked",
        }),
        existingFor: async () => "cus_1",
      },
      { LOYALTY_CARD: "off" },
    );
    await off.release(reservation.id);
    assert.equal(on.rows.get(reservation.id)!.state, "UNDONE");
    assert.equal(on.calls.at(-1)!.points, 1000);
  });

  it("the webshop's own redemption switch off refuses too", async () => {
    const { service, calls } = build({ redemptionEnabled: false });
    await rejects(service.reserve(request), 400);
    assert.equal(calls.length, 0);
  });

  it("a rule violation (ceiling, minimum order, minimum points) or a malformed key: 400 before any ledger call or row", async () => {
    const { service, calls, rows } = build();
    await rejects(service.reserve({ ...request, points: 5001 }), 400);
    await rejects(
      service.reserve({ ...request, payableGross: 4999, points: 500 }),
      400,
    );
    await rejects(service.reserve({ ...request, points: 99 }), 400);
    await rejects(service.reserve({ ...request, key: "rövid" }), 400);
    assert.equal(calls.length, 0);
    assert.equal(rows.size, 0);
  });

  it("a balance below the points: 400, no row", async () => {
    const { service, calls, rows } = build({ balance: 999 });
    await rejects(service.reserve(request), 400);
    assert.equal(calls.length, 0);
    assert.equal(rows.size, 0);
  });

  it("a customer the webshop cannot link keeps the linker's own HTTP error", async () => {
    const { service, calls } = build({
      link: async () => {
        throw new ServiceUnavailableException("nincs webshop-kapcsolat");
      },
    });
    await rejects(service.reserve(request), 503);
    assert.equal(calls.length, 0);
  });

  it("the same key again after a debit that stayed open reuses it: one ledger call, the same row", async () => {
    const { service, calls } = build();
    const first = await service.reserve(request);
    const again = await service.reserve(request);
    assert.equal(again.id, first.id);
    assert.equal(calls.length, 1, "a debit already in the row is not repeated");
  });

  it("the same request again while the first one runs: its own debit has emptied the balance, and that is no refusal (5f634220)", async () => {
    // the first one has debited before the second looks for the key
    let left = 1000;
    const later = build({ balance: async () => left });
    const first = await later.service.reserve(request);
    left = 0;
    assert.equal((await later.service.reserve(request)).id, first.id);
    assert.equal(later.calls.length, 1);

    // or in between: the second found no key yet, and reads the balance after the first one's debit
    let twin: { id: string } | null = null;
    let reads = 0;
    const meanwhile = build({
      balance: async () => {
        reads += 1;
        if (reads > 1) return 1000;
        twin = await meanwhile.service.reserve(request);
        return 0;
      },
    });
    const second = await meanwhile.service.reserve(request);
    assert.equal(second.id, twin!["id"]);
    assert.equal(meanwhile.calls.length, 1);
  });

  it("a closed key (completed or undone) or the same key with other points is 409, never a second debit", async () => {
    const { service, calls, rows } = build();
    const first = await service.reserve(request);
    await rejects(service.reserve({ ...request, points: 1200 }), 409);
    rows.set(first.id, { ...rows.get(first.id)!, state: "COMPLETED" });
    await rejects(service.reserve(request), 409);
    rows.set(first.id, { ...rows.get(first.id)!, state: "UNDONE" });
    await rejects(service.reserve(request), 409);
    assert.equal(calls.length, 1);
  });

  it("the webshop refusing the debit closes the row as UNDONE and credits nothing back", async () => {
    const { service, calls, rows } = build({
      adjust: async () => {
        throw new PosLoyaltyShopError("conflict", "HTTP 409");
      },
    });
    await rejects(service.reserve(request), 400);
    assert.equal(calls.length, 0);
    assert.equal([...rows.values()][0]!.state, "UNDONE");
  });

  it("an unreachable webshop at the debit: 503, the row goes to UNDO_PENDING, and the round later nets the ledger to zero", async () => {
    let fail = true;
    const { service, calls, rows } = build({
      adjust: async () => {
        if (fail) throw new PosLoyaltyShopError("transient", "HTTP 503");
      },
    });
    await rejects(service.reserve(request), 503);
    const row = [...rows.values()][0]!;
    assert.equal(row.state, "UNDO_PENDING");
    fail = false;
    const later = new Date(NOW.getTime() + POS_REDEMPTION_STALE_MS + 1);
    assert.equal(await service.retryUnfinished(later), 1);
    // az ismeretlen levonást idempotensen biztosítja, aztán visszaírja: a hatás nulla
    assert.deepEqual(
      calls.map((c) => [c.points, c.reference]),
      [
        [-1000, `pos-redeem:${KEY}`],
        [1000, `pos-redeem:${KEY}:undo`],
      ],
    );
    assert.equal(rows.get(row.id)!.state, "UNDONE");
  });
});

describe("PosLoyaltyRedemptionService.release and retryUnfinished", () => {
  it("a failed sale writes the points back under the undo reference and closes the row", async () => {
    const { service, calls, rows } = build();
    const reservation = await service.reserve(request);
    await service.release(reservation.id);
    assert.deepEqual(
      calls.map((c) => [c.points, c.reference]),
      [
        [-1000, `pos-redeem:${KEY}`],
        [1000, `pos-redeem:${KEY}:undo`],
      ],
    );
    const row = rows.get(reservation.id)!;
    assert.equal(row.state, "UNDONE");
    assert.equal(row.undoEntryId, "entry-2");
  });

  it("a row the sale already completed is NOT written back: the failed second attempt cannot take the first sale's points", async () => {
    const { service, calls, rows } = build();
    const reservation = await service.reserve(request);
    rows.set(reservation.id, {
      ...rows.get(reservation.id)!,
      state: "COMPLETED",
      salesOrderId: "sale-1",
    });
    await service.release(reservation.id);
    assert.equal(calls.length, 1, "only the original debit");
    assert.equal(rows.get(reservation.id)!.state, "COMPLETED");
  });

  it("an undo that cannot reach the webshop does not throw, stays UNDO_PENDING, and the scheduler finishes it", async () => {
    let fail = false;
    const { service, calls, rows } = build({
      adjust: async (call) => {
        if (fail && call.points > 0)
          throw new PosLoyaltyShopError("transient", "HTTP 503");
      },
    });
    const reservation = await service.reserve(request);
    fail = true;
    await service.release(reservation.id);
    assert.equal(rows.get(reservation.id)!.state, "UNDO_PENDING");
    fail = false;
    const later = new Date(NOW.getTime() + POS_REDEMPTION_STALE_MS + 1);
    assert.equal(await service.retryUnfinished(later), 1);
    assert.equal(rows.get(reservation.id)!.state, "UNDONE");
    assert.equal(calls.filter((c) => c.points > 0).length, 1);
  });

  it("a stale DEBITED row (a crashed call) is written back; a fresh one is left alone", async () => {
    const { service, calls, rows } = build();
    const reservation = await service.reserve(request);
    const fresh = new Date(NOW.getTime() + 60_000);
    assert.equal(await service.retryUnfinished(fresh), 0);
    assert.equal(rows.get(reservation.id)!.state, "DEBITED");
    const stale = new Date(NOW.getTime() + POS_REDEMPTION_STALE_MS + 1);
    assert.equal(await service.retryUnfinished(stale), 1);
    assert.equal(rows.get(reservation.id)!.state, "UNDONE");
    assert.equal(calls.length, 2);
  });
});
