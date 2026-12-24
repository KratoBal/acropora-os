import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma, type prisma } from "@acropora/database";

import { withWebshopStockLock } from "../../common/webshop-stock-lock.js";
import { gatedTimeoutMs, webshopStockGate } from "./webshop-stock-gate.js";

const stock = {
  osProductId: "p1",
  sku: "a",
  onHand: new Prisma.Decimal(5),
  reserved: new Prisma.Decimal(0),
};

function database(events: string[]) {
  const transaction = {
    $executeRaw: async (_query: TemplateStringsArray, key: string) => {
      events.push(`lock ${key}`);
    },
  };
  return {
    $transaction: async (job: (tx: typeof transaction) => unknown) => {
      const result = await job(transaction);
      events.push("unlock");
      return result;
    },
    productVariant: {
      findFirst: async () => {
        events.push("read");
        return { id: "v1" };
      },
    },
    product: { findMany: async () => [] },
    warehouse: {
      findFirst: async () => ({ id: "w1" }),
      findUnique: async () => ({ id: "w1" }),
      upsert: async () => ({ id: "w1" }),
    },
    stockItem: {
      findFirst: async () => ({
        onHand: new Prisma.Decimal(3),
        reserved: new Prisma.Decimal(1),
      }),
    },
  } as unknown as typeof prisma;
}

describe("webshopStockGate", () => {
  // barracuda on #3650: every call under the lock is bounded, or the lock ends while a write still runs
  it("on, the projector's calls are bounded; off, the client keeps its own limit", () => {
    assert.deepEqual(
      [gatedTimeoutMs({ WEBSHOP_STOCK_SETTLE: "on" }), gatedTimeoutMs({})],
      [15_000, undefined],
    );
  });

  it("on: the product lock holds over a fresh read and the write", async () => {
    const events: string[] = [];
    const gate = webshopStockGate(
      { WEBSHOP_STOCK_SETTLE: "on" },
      database(events),
    );

    await gate(stock, async (current) => {
      events.push(`write ${current.onHand} ${current.reserved}`);
    });

    assert.deepEqual(events, [
      "lock webshop-stock-product:p1",
      "read",
      "write 3 1",
      "unlock",
    ]);
  });

  it("off: the caller's numbers go through untouched", async () => {
    const events: string[] = [];
    await webshopStockGate({}, database(events))(stock, async (current) => {
      events.push(`write ${current.onHand}`);
    });
    assert.deepEqual(events, ["write 5"]);
  });

  it("several products are locked once each, in sorted order", async () => {
    const events: string[] = [];
    await withWebshopStockLock(
      database(events) as never,
      ["p2", "p1", "p2"],
      async () => events.push("job"),
    );
    assert.deepEqual(events, [
      "lock webshop-stock-product:p1",
      "lock webshop-stock-product:p2",
      "job",
      "unlock",
    ]);
  });
});
