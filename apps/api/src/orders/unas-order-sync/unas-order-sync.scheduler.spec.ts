import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConflictException } from "@nestjs/common";

import type { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import {
  unasOrderSyncScheduleConfig,
  UnasOrderSyncScheduler,
} from "./unas-order-sync.scheduler.js";
import type { UnasOrderSyncService } from "./unas-order-sync.service.js";

describe("unasOrderSyncScheduleConfig", () => {
  it("is disabled by default, defaults to a 5-minute interval, and validates bounds", () => {
    assert.deepEqual(unasOrderSyncScheduleConfig({}), {
      enabled: false,
      intervalMs: 0,
      startupDelayMs: 0,
    });
    assert.deepEqual(
      unasOrderSyncScheduleConfig({ UNAS_ORDER_SYNC_ENABLED: "true" }),
      { enabled: true, intervalMs: 300_000, startupDelayMs: 30_000 },
    );
    assert.deepEqual(
      unasOrderSyncScheduleConfig({
        UNAS_ORDER_SYNC_ENABLED: "true",
        UNAS_ORDER_SYNC_INTERVAL_MINUTES: "10",
        UNAS_ORDER_SYNC_STARTUP_DELAY_SECONDS: "5",
      }),
      { enabled: true, intervalMs: 600_000, startupDelayMs: 5000 },
    );
    assert.throws(
      () =>
        unasOrderSyncScheduleConfig({
          UNAS_ORDER_SYNC_ENABLED: "true",
          UNAS_ORDER_SYNC_INTERVAL_MINUTES: "0",
        }),
      /INVALID_UNAS_ORDER_SYNC_INTERVAL_MINUTES/,
    );
  });
});

describe("UnasOrderSyncScheduler.runOnce", () => {
  it("runs with a server-side token and returns APPLIED", async () => {
    let receivedToken = "";
    const scheduler = new UnasOrderSyncScheduler(
      { getToken: async () => "internal-token" } as UnasAuthService,
      {
        runIncremental: async (token: string) => {
          receivedToken = token;
          return {};
        },
      } as unknown as UnasOrderSyncService,
    );

    assert.equal(await scheduler.runOnce(), "APPLIED");
    assert.equal(receivedToken, "internal-token");
  });

  it("treats an already-running sync as a safe skip, not a failure", async () => {
    const scheduler = new UnasOrderSyncScheduler(
      { getToken: async () => "token" } as UnasAuthService,
      {
        runIncremental: async () => {
          throw new ConflictException("UNAS_ORDER_SYNC_ALREADY_RUNNING");
        },
      } as unknown as UnasOrderSyncService,
    );

    assert.equal(await scheduler.runOnce(), "SKIPPED");
  });

  it("looks for missed orders at the first run and then once an hour; a skipped run keeps its turn", async () => {
    const asked: boolean[] = [];
    let outcome: Error | null = null;
    const scheduler = new UnasOrderSyncScheduler(
      { getToken: async () => "token" } as UnasAuthService,
      {
        runIncremental: async (
          _token: string,
          _end: undefined,
          _size: undefined,
          catchUp: boolean,
        ) => {
          asked.push(catchUp);
          if (outcome) throw outcome;
        },
      } as unknown as UnasOrderSyncService,
    );
    const minute = 60_000;
    outcome = new ConflictException("UNAS_ORDER_SYNC_ALREADY_RUNNING");
    await scheduler.runOnce(0);
    outcome = null;
    await scheduler.runOnce(5 * minute);
    await scheduler.runOnce(10 * minute);
    await scheduler.runOnce(64 * minute);
    // a run that fails with the missed orders in it does not fail again five minutes later
    outcome = new Error("an order that cannot be taken in");
    await scheduler.runOnce(65 * minute);
    await scheduler.runOnce(70 * minute);
    assert.deepEqual(asked, [true, true, false, false, true, false]);
  });

  it("reports other failures without leaking error details", async () => {
    const scheduler = new UnasOrderSyncScheduler(
      { getToken: async () => "token" } as UnasAuthService,
      {
        runIncremental: async () => {
          throw new Error("something unexpected happened: <script>");
        },
      } as unknown as UnasOrderSyncService,
    );

    assert.equal(await scheduler.runOnce(), "FAILED");
  });
});
