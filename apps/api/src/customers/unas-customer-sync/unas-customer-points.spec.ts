import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConflictException } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import type { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import {
  UNAS_POINTS_REFERENCE_CHUNK,
  unasCustomerPointsSyncConfig,
  unasPointsPlan,
  unasPointsReferenceChunks,
} from "./unas-customer-points.js";
import { UnasCustomerPointsScheduler } from "./unas-customer-points.scheduler.js";
import { UnasCustomerSyncController } from "./unas-customer-sync.controller.js";
import type { UnasCustomerSyncService } from "./unas-customer-sync.service.js";

/*
  THE POINTS-ONLY SYNC (card 5cb844bf; acrobot 65526). WHAT TURNS RED: a write for a UNAS customer with no OS row (it would have to
  create one), for a row merged into a partner, or without a balance (the saved one would be wiped); a balance of 0 taken as none;
  the switch on with a word other than "on", or a bad number taken silently; two runs at once, scheduled or by hand (the hand
  one answers 409); the reference lookup in one `in` list over the Postgres parameter limit, or a customer lost between slices;
  the hand-started run behind a right weaker than customers.manage.
*/

const ref = (
  externalId: string,
  entityId: string,
  metadata: unknown = { hash: "h" },
) => ({
  externalId,
  entityId,
  metadata,
});

describe("the points-only plan", () => {
  it("writes the balance onto linked customers only, 0 included, and counts what it left", () => {
    const { writes, counts } = unasPointsPlan(
      [
        { externalId: "1", pointsBalance: 3520 },
        { externalId: "2", pointsBalance: 0 },
        { externalId: "3", pointsBalance: null },
        { externalId: "4" },
        { externalId: "5", pointsBalance: 10 },
        { externalId: "6", pointsBalance: 99 },
      ],
      [
        ref("1", "c1"),
        ref("2", "c2"),
        ref("3", "c3"),
        ref("4", "c4"),
        ref("6", "c6", { hash: "h", mergedFrom: "partner-row" }),
      ],
    );
    assert.deepEqual(writes, [
      { entityId: "c1", balance: 3520 },
      { entityId: "c2", balance: 0 },
    ]);
    assert.deepEqual(counts, {
      customersSeen: 6,
      written: 2,
      unknownBalance: 2,
      noOsRow: 1,
      merged: 1,
    });
  });
});

describe("the reference lookup in slices (barracuda, #3176)", () => {
  it("cuts the UNAS ids into slices of at most 1000, each id once, none lost", () => {
    const customers = Array.from({ length: 2500 }, (_, index) => ({
      externalId: `u${index}`,
    }));
    const chunks = unasPointsReferenceChunks([
      ...customers,
      { externalId: "u7" },
    ]);
    assert.equal(UNAS_POINTS_REFERENCE_CHUNK, 1000);
    assert.deepEqual(
      chunks.map((chunk) => chunk.length),
      [1000, 1000, 500],
    );
    assert.deepEqual(
      chunks.flat(),
      customers.map((customer) => customer.externalId),
    );
    assert.deepEqual(unasPointsReferenceChunks([]), []);
  });
});

describe("the points-only switch", () => {
  it("is on only with the exact word, every 60 minutes by default, and refuses a bad number by its code", () => {
    assert.equal(unasCustomerPointsSyncConfig({}).enabled, false);
    assert.equal(
      unasCustomerPointsSyncConfig({ UNAS_CUSTOMER_POINTS_SYNC: "true" })
        .enabled,
      false,
    );
    assert.deepEqual(
      unasCustomerPointsSyncConfig({ UNAS_CUSTOMER_POINTS_SYNC: "on" }),
      { enabled: true, intervalMs: 60 * 60_000, startupDelayMs: 90_000 },
    );
    assert.equal(
      unasCustomerPointsSyncConfig({
        UNAS_CUSTOMER_POINTS_SYNC: "on",
        UNAS_CUSTOMER_POINTS_SYNC_INTERVAL_MINUTES: "15",
      }).intervalMs,
      15 * 60_000,
    );
    assert.throws(
      () =>
        unasCustomerPointsSyncConfig({
          UNAS_CUSTOMER_POINTS_SYNC: "on",
          UNAS_CUSTOMER_POINTS_SYNC_INTERVAL_MINUTES: "0",
        }),
      /INVALID_UNAS_CUSTOMER_POINTS_SYNC_INTERVAL_MINUTES/,
    );
  });
});

describe("the points-only scheduler and its hand-started run", () => {
  it("runs one round at a time, and a failure is a FAILED round, not a throw", async () => {
    let release!: () => void;
    let calls = 0;
    const sync = {
      runPointsOnly: async () => {
        calls += 1;
        if (calls === 1) await new Promise<void>((done) => (release = done));
        if (calls === 3) throw new Error("UNAS_API_TIMEOUT");
        return {
          customersSeen: 1,
          written: 1,
          unknownBalance: 0,
          noOsRow: 0,
          merged: 0,
        };
      },
    } as unknown as UnasCustomerSyncService;
    const auth = { getToken: async () => "tok" } as unknown as UnasAuthService;
    const scheduler = new UnasCustomerPointsScheduler(auth, sync);
    const first = scheduler.runOnce();
    await new Promise((tick) => setImmediate(tick));
    assert.equal(await scheduler.runOnce(), "SKIPPED");
    release();
    assert.equal(await first, "APPLIED");
    assert.equal(await scheduler.runOnce(), "APPLIED");
    assert.equal(await scheduler.runOnce(), "FAILED");
  });

  it("the hand-started run shares the scheduler's guard: 409 while a round runs, and a scheduled round skips while it runs", async () => {
    let release!: () => void;
    let calls = 0;
    const counts = {
      customersSeen: 2,
      written: 1,
      unknownBalance: 1,
      noOsRow: 0,
      merged: 0,
    };
    const sync = {
      runPointsOnly: async () => {
        calls += 1;
        if (calls === 1) await new Promise<void>((done) => (release = done));
        if (calls === 3) throw new Error("UNAS_API_TIMEOUT");
        return counts;
      },
    } as unknown as UnasCustomerSyncService;
    const auth = { getToken: async () => "tok" } as unknown as UnasAuthService;
    const scheduler = new UnasCustomerPointsScheduler(auth, sync);
    const scheduled = scheduler.runOnce();
    await new Promise((tick) => setImmediate(tick));
    await assert.rejects(scheduler.runByHand(), (error: unknown) => {
      assert.ok(error instanceof ConflictException);
      assert.match(String(error.message), /UNAS_CUSTOMER_POINTS_SYNC_RUNNING/);
      return true;
    });
    release();
    assert.equal(await scheduled, "APPLIED");
    assert.equal(calls, 1);
    assert.deepEqual(await scheduler.runByHand(), counts);
    // a failure of the hand run is the caller's, and it frees the guard
    await assert.rejects(scheduler.runByHand(), /UNAS_API_TIMEOUT/);
    let releaseHand!: () => void;
    (
      sync as unknown as { runPointsOnly: () => Promise<unknown> }
    ).runPointsOnly = async () => {
      await new Promise<void>((done) => (releaseHand = done));
      return counts;
    };
    const byHand = scheduler.runByHand();
    await new Promise((tick) => setImmediate(tick));
    assert.equal(await scheduler.runOnce(), "SKIPPED");
    releaseHand();
    assert.deepEqual(await byHand, counts);
  });

  it("the hand-started run needs customers.manage", () => {
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        UnasCustomerSyncController.prototype.runPoints,
      ),
      [PERMISSIONS.CUSTOMERS_MANAGE],
    );
  });
});
