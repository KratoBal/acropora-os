import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import type { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import {
  unasCustomerPointsSyncConfig,
  unasPointsPlan,
} from "./unas-customer-points.js";
import { UnasCustomerPointsScheduler } from "./unas-customer-points.scheduler.js";
import { UnasCustomerSyncController } from "./unas-customer-sync.controller.js";
import type { UnasCustomerSyncService } from "./unas-customer-sync.service.js";

/*
  THE POINTS-ONLY SYNC (card 5cb844bf; acrobot 65526). WHAT TURNS RED: a write for a UNAS customer with no OS row (it would have to
  create one), for a row merged into a partner, or without a balance (the saved one would be wiped); a balance of 0 taken as none;
  the switch on with a word other than "on", or a bad number taken silently; two runs at once; the hand-started run behind a
  right weaker than customers.manage.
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
