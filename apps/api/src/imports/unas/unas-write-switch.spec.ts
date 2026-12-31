import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { unasStockSyncWorkerConfig } from "../../inventory/unas-stock-sync-outbox.service.js";
import { posLoyaltyUnasConfig } from "../../pos/pos-loyalty-unas.rules.js";
import { UnasApiClient, UnasApiError } from "./unas-api.client.js";
import { unasImportHealth } from "./unas-import-health.controller.js";
import { unasWriteBlock } from "./unas-write-switch.js";

/*
  A SERVER THAT MAY NOT WRITE UNAS (card 8dddea07: the test server's key is the live shop's). WHAT TURNS RED: the stub issuer
  or UNAS_WRITE=off letting any write path through (the worker, the client's setStock and setCustomer, the store points), a
  mistyped value read as "on", or production (nothing set) losing a write path it has today.
*/
const WRITER_ON = {
  UNAS_STOCK_SYNC_WORKER_ENABLED: "true",
  LOYALTY_CARD: "on",
  POS_LOYALTY_UNAS: "on",
  POS_LOYALTY_UNAS_WRITE: "on",
  POS_LOYALTY_UNAS_APPROVAL: "teszt",
};

describe("the UNAS write switch", () => {
  it("is open when nothing is set or it says on, closed by off or the test server's stub issuer", () => {
    assert.equal(unasWriteBlock({}), null);
    assert.equal(unasWriteBlock({ UNAS_WRITE: "on" }), null);
    assert.equal(unasWriteBlock({ UNAS_WRITE: " OFF " }), "UNAS_WRITE=off");
    assert.equal(
      unasWriteBlock({ SZAMLAZZ_AGENT_MODE: "stub", UNAS_WRITE: "on" }),
      "SZAMLAZZ_AGENT_MODE=stub",
    );
    assert.throws(() => unasWriteBlock({ UNAS_WRITE: "of" }));
  });

  it("stops the worker and the store points, and says so in the health; unset keeps today's behaviour", () => {
    for (const blocked of [
      { UNAS_WRITE: "off" },
      { SZAMLAZZ_AGENT_MODE: "stub" },
    ]) {
      const env = { ...WRITER_ON, ...blocked };
      assert.equal(unasStockSyncWorkerConfig(env).enabled, false);
      assert.equal(posLoyaltyUnasConfig(env).write, false);
      assert.equal(posLoyaltyUnasConfig(env).writeRequested, false);
      assert.equal(unasImportHealth(env).osToUnas.stockPush, false);
      assert.notEqual(unasImportHealth(env).osToUnas.writeBlockedBy, null);
    }
    assert.equal(unasStockSyncWorkerConfig(WRITER_ON).enabled, true);
    assert.equal(posLoyaltyUnasConfig(WRITER_ON).write, true);
    assert.equal(unasImportHealth(WRITER_ON).osToUnas.writeBlockedBy, null);
  });

  describe("the client, the last gate", () => {
    const before = process.env.UNAS_WRITE;
    afterEach(() => {
      if (before === undefined) delete process.env.UNAS_WRITE;
      else process.env.UNAS_WRITE = before;
    });

    it("sends neither a stock nor a points write, not even a request", async () => {
      process.env.UNAS_WRITE = "off";
      const client = new UnasApiClient();
      let requests = 0;
      Object.assign(client, {
        request: async () => {
          requests++;
          throw new Error("no request may leave");
        },
      });
      const refused = (error: unknown) =>
        error instanceof UnasApiError && error.code === "WRITE_DISABLED";
      await assert.rejects(
        client.setStock("token", { sku: "X", quantity: "1" } as never),
        refused,
      );
      await assert.rejects(
        client.setCustomerPoints("token", {
          externalId: "1",
          balance: 1,
          approval: "teszt",
        }),
        refused,
      );
      assert.equal(requests, 0);
    });
  });
});
