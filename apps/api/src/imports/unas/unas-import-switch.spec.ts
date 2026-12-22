import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";

import { unasCustomerPointsSyncConfig } from "../../customers/unas-customer-sync/unas-customer-points.js";
import { unasCustomerSyncScheduleConfig } from "../../customers/unas-customer-sync/unas-customer-sync.scheduler.js";
import { UnasCustomerSyncService } from "../../customers/unas-customer-sync/unas-customer-sync.service.js";
import { unasStockSyncWorkerConfig } from "../../inventory/unas-stock-sync-outbox.service.js";
import { unasOrderDeletionReconciliationConfig } from "../../orders/unas-order-sync/unas-order-deletion-reconciliation.service.js";
import { unasOrderSyncScheduleConfig } from "../../orders/unas-order-sync/unas-order-sync.scheduler.js";
import { UnasOrderSyncService } from "../../orders/unas-order-sync/unas-order-sync.service.js";
import { UnasOrderSyncController } from "../../orders/unas-order-sync/unas-order-sync.controller.js";
import { UnasCustomerSyncController } from "../../customers/unas-customer-sync/unas-customer-sync.controller.js";
import { UnasProductSyncController } from "./unas-product-sync.controller.js";
import { UnasApplyService } from "./unas-apply.service.js";
import { unasImportHealth } from "./unas-import-health.controller.js";
import { UnasImportService } from "./unas-import.service.js";
import {
  UNAS_IMPORT_OFF_MESSAGE,
  assertUnasImportOn,
  unasImportState,
} from "./unas-import-switch.js";
import { ujraepitesScheduleConfig } from "./unas-kapcsolat-ujraepites.scheduler.js";
import { runKapcsolatUjraepites } from "./unas-kapcsolat-ujraepites.runner.js";
import { unasSyncScheduleConfig } from "./unas-product-sync.scheduler.js";
import { UnasProductSyncService } from "./unas-product-sync.service.js";
import { UnasWebshopSellableReconciler } from "./unas-webshop-sellable-reconcile.js";

/**
 * THE UNAS IMPORT SWITCH (T7, card b7b882ec). WHAT TURNS RED: off does not stop a scheduler whose own flag is on; off stops an
 * OS -> UNAS path (stock push, store points) it must not touch; a manual entry point under off reaches the database or UNAS, or stops
 * silently instead of a 409 with the sentence; unset is not today's behaviour; a typo is taken as on or off instead of failing.
 */
const ALL_ON: NodeJS.ProcessEnv = {
  UNAS_ORDER_SYNC_ENABLED: "true",
  UNAS_ORDER_DELETION_RECONCILIATION_ENABLED: "true",
  UNAS_PRODUCT_SYNC_ENABLED: "true",
  UNAS_CUSTOMER_SYNC_ENABLED: "true",
  UNAS_CUSTOMER_POINTS_SYNC: "on",
  UNAS_RELATION_REBUILD_SCHEDULE_ENABLED: "true",
  UNAS_STOCK_SYNC_WORKER_ENABLED: "true",
  POS_LOYALTY_UNAS: "on",
};

describe("unasImportState", () => {
  it("unset or on is on (today's behaviour), off is off, a typo fails", () => {
    assert.equal(unasImportState({}), "on");
    assert.equal(unasImportState({ UNAS_IMPORT: "" }), "on");
    assert.equal(unasImportState({ UNAS_IMPORT: "on" }), "on");
    assert.equal(unasImportState({ UNAS_IMPORT: " OFF " }), "off");
    assert.throws(
      () => unasImportState({ UNAS_IMPORT: "of" }),
      /INVALID_UNAS_IMPORT/,
    );
    assert.throws(
      () => unasImportState({ UNAS_IMPORT: "false" }),
      /INVALID_UNAS_IMPORT/,
    );
  });

  it("the manual gate: off is a 409 with the sentence, on passes", () => {
    assert.doesNotThrow(() => assertUnasImportOn({ UNAS_IMPORT: "on" }));
    assert.throws(
      () => assertUnasImportOn({ UNAS_IMPORT: "off" }),
      (error: unknown) =>
        error instanceof ConflictException &&
        error.message === UNAS_IMPORT_OFF_MESSAGE,
    );
  });
});

describe("the schedulers read the switch", () => {
  const schedulers = {
    orderSync: (e: NodeJS.ProcessEnv) => unasOrderSyncScheduleConfig(e).enabled,
    orderDeletionReconciliation: (e: NodeJS.ProcessEnv) =>
      unasOrderDeletionReconciliationConfig(e).enabled,
    productSync: (e: NodeJS.ProcessEnv) => unasSyncScheduleConfig(e).enabled,
    customerSync: (e: NodeJS.ProcessEnv) =>
      unasCustomerSyncScheduleConfig(e).enabled,
    customerPoints: (e: NodeJS.ProcessEnv) =>
      unasCustomerPointsSyncConfig(e).enabled,
    relationRebuild: (e: NodeJS.ProcessEnv) =>
      ujraepitesScheduleConfig(e).enabled,
  };

  it("with its own flag on: runs while the switch is unset or on, stops when it is off", () => {
    for (const [name, enabled] of Object.entries(schedulers)) {
      assert.equal(enabled(ALL_ON), true, `${name}, unset`);
      assert.equal(
        enabled({ ...ALL_ON, UNAS_IMPORT: "on" }),
        true,
        `${name}, on`,
      );
      assert.equal(
        enabled({ ...ALL_ON, UNAS_IMPORT: "off" }),
        false,
        `${name}, off`,
      );
    }
  });

  it("the OS -> UNAS paths keep their own flags: off does not stop the stock push", () => {
    const off = { ...ALL_ON, UNAS_IMPORT: "off" };
    assert.equal(unasStockSyncWorkerConfig(off).enabled, true);
    const health = unasImportHealth(off);
    assert.deepEqual(health.osToUnas, unasImportHealth(ALL_ON).osToUnas);
    assert.equal(health.osToUnas.stockPush, true);
  });

  it("the health answer says from when the stock counts stay out of the old shop", () => {
    assert.equal(unasImportHealth(ALL_ON).osToUnas.stockCountsHeldFrom, null);
    assert.equal(
      unasImportHealth({
        ...ALL_ON,
        STOCK_COUNT_NEW_SHOP_ONLY_FROM: "2027-01-02T01:00:00+01:00",
      }).osToUnas.stockCountsHeldFrom,
      "2027-01-02T00:00:00.000Z",
    );
  });

  it("the health answer: the switch and every scheduler's effective state", () => {
    assert.deepEqual(
      unasImportHealth({ ...ALL_ON, UNAS_IMPORT: "off" }).unasToOs,
      {
        orderSync: false,
        orderDeletionReconciliation: false,
        productSync: false,
        customerSync: false,
        customerPoints: false,
        relationRebuild: false,
      },
    );
    const on = unasImportHealth(ALL_ON);
    assert.equal(on.unasImport, "on");
    assert.ok(
      Object.values(on.unasToOs).every(Boolean),
      "control: all on with their flags on",
    );
  });
});

describe("the manual entry points under UNAS_IMPORT=off", () => {
  const saved = process.env.UNAS_IMPORT;
  afterEach(() => {
    if (saved === undefined) delete process.env.UNAS_IMPORT;
    else process.env.UNAS_IMPORT = saved;
  });
  /** Any property read on a dependency is a call that must not happen. */
  const untouchable = (name: string) =>
    new Proxy(
      {},
      {
        get(_target, property) {
          throw new Error(`${name}.${String(property)} was reached`);
        },
      },
    );
  const instance = <T extends object>(
    klass: { prototype: T },
    deps: Record<string, unknown>,
  ): T => Object.assign(Object.create(klass.prototype) as object, deps) as T;
  const conflict = (error: unknown) =>
    error instanceof ConflictException &&
    error.message === UNAS_IMPORT_OFF_MESSAGE;

  it("answer 409 before they reach the database or UNAS", async () => {
    process.env.UNAS_IMPORT = "off";
    const deps = {
      repository: untouchable("repository"),
      client: untouchable("client"),
      api: untouchable("api"),
      parser: untouchable("parser"),
    };
    const orders = instance(UnasOrderSyncService, deps);
    const products = instance(UnasProductSyncService, deps);
    const customers = instance(UnasCustomerSyncService, deps);
    const importer = instance(UnasImportService, deps);
    const apply = instance(UnasApplyService, deps);
    const calls: [string, () => Promise<unknown>][] = [
      ["orders.runIncremental", () => orders.runIncremental("token")],
      ["orders.refreshOrder", () => orders.refreshOrder("token", "order-1")],
      ["products.runIncremental", () => products.runIncremental("token")],
      ["customers.runIncremental", () => customers.runIncremental("token")],
      ["customers.runPointsOnly", () => customers.runPointsOnly("token")],
      ["customers.runTaxBackfill", () => customers.runTaxBackfill("token")],
      [
        "import.stageAndDryRun",
        () =>
          importer.stageAndDryRun({
            buffer: Buffer.from("x"),
          } as Express.Multer.File),
      ],
      ["apply.approve", () => apply.approve("batch-1", {} as never, "user-1")],
      ["apply.apply", () => apply.apply("batch-1", "user-1")],
    ];
    for (const [name, call] of calls)
      await assert.rejects(call(), conflict, name);
  });

  it("the sellable reconcile: the write is gated, the dry run is not", async () => {
    process.env.UNAS_IMPORT = "off";
    const reconciler = new UnasWebshopSellableReconciler();
    assert.throws(() => reconciler.run({ apply: true }), conflict);
  });

  it("the relation rebuild command: exit 1 with the sentence, nothing else", async () => {
    process.env.UNAS_IMPORT = "off";
    const out: string[] = [];
    const code = await runKapcsolatUjraepites([], {
      stdout: (t) => out.push(`OUT ${t}`),
      stderr: (t) => out.push(`ERR ${t}`),
    });
    assert.equal(code, 1);
    assert.deepEqual(out, [`ERR ${UNAS_IMPORT_OFF_MESSAGE}\n`]);
  });

  it("the controllers refuse BEFORE the UNAS login: after the switchover that login may fail and hide the reason", async () => {
    process.env.UNAS_IMPORT = "off";
    const deps = {
      auth: untouchable("auth"),
      sync: untouchable("sync"),
      points: untouchable("points"),
    };
    const orders = instance(UnasOrderSyncController, deps);
    const products = instance(UnasProductSyncController, deps);
    const customers = instance(UnasCustomerSyncController, deps);
    const calls: [string, () => unknown][] = [
      ["orders.run", () => orders.run()],
      ["orders.refresh", () => orders.refresh("order-1")],
      ["products.run", () => products.run({} as never)],
      ["customers.run", () => customers.run()],
      ["customers.runPoints", () => customers.runPoints()],
    ];
    for (const [name, call] of calls)
      await assert.rejects(async () => call(), conflict, name);
  });

  it("control: with the switch on, the same entry point goes past the gate (it reaches its dependency)", async () => {
    process.env.UNAS_IMPORT = "on";
    const orders = instance(UnasOrderSyncService, {
      repository: untouchable("repository"),
    });
    await assert.rejects(
      orders.runIncremental("token"),
      /repository\.getCursor was reached/,
    );
  });
});
