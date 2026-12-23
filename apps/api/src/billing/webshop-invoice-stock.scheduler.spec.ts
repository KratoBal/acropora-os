import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type PendingWebshopStock,
  type WebshopInvoiceStockRepository,
} from "./webshop-invoice-stock.repository.js";
import { WebshopInvoiceStockScheduler } from "./webshop-invoice-stock.scheduler.js";
import type { WebshopInvoiceStockService } from "./webshop-invoice-stock.service.js";

const NOW = new Date("2027-01-10T12:00:00Z");
const SINCE = new Date("2027-01-01T00:00:00Z");
const row = (id: string, minutesAgo: number): PendingWebshopStock => ({
  id,
  orderId: `order_${id}`,
  invoiceNumber: id,
  since: new Date(NOW.getTime() - minutesAgo * 60_000),
  missing: "settle",
});

describe("WebshopInvoiceStockScheduler", () => {
  it("books and settles what is missing, restores a storno'd one, and leaves a fresh one to its issue", async () => {
    const calls: string[] = [];
    let asked: unknown;
    const scheduler = new WebshopInvoiceStockScheduler(
      {
        pending: async (input: unknown) => {
          asked = input;
          return [row("a", 10), row("b", 10), row("young", 1)];
        },
        facts: async (id: string) => ({
          id,
          userId: "u",
          storno: id === "b" ? { id: "st", invoiceNumber: "ST" } : null,
        }),
      } as unknown as WebshopInvoiceStockRepository,
      {
        postIssuedInvoice: async (id: string) => calls.push(`book ${id}`),
        postStornoReturn: async (id: string, storno: string) =>
          calls.push(`storno ${id} ${storno}`),
      } as unknown as WebshopInvoiceStockService,
    );

    await scheduler.runOnce(NOW, SINCE);

    assert.deepEqual(calls, ["book a", "storno b st"]);
    assert.deepEqual(asked, {
      since: SINCE,
      after: new Date(NOW.getTime() - 30 * 86_400_000),
      limit: 50,
    });
  });

  it("without a start time it does not run", async () => {
    const scheduler = new WebshopInvoiceStockScheduler(
      {
        pending: async () => assert.fail("asked"),
      } as unknown as WebshopInvoiceStockRepository,
      {} as WebshopInvoiceStockService,
    );
    await scheduler.runOnce(NOW, null);
  });
});
