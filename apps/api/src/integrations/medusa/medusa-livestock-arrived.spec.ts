import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type ArrivalReceiptSource,
  latestArrivalReceipts,
  livestockArrivedMetadata,
} from "./medusa-livestock-arrived.js";

/*
  WHEN A LIVE ANIMAL LAST ARRIVED (card e4352fe7, barracuda's four points, 71386). MI PIROSÍT: a sztornózott számla átvétele vagy egy
  javítás friss beérkezésnek látszik; nem a legkésőbbi átvétel napja megy ki; a lekérdezés nem a valódi átvételt kéri (típus,
  állapot, hivatkozás, pozitív mennyiség); a nap UTC-ben, nem Budapesten van (23:30 UTC télen már másnap); nem élő állat is kulcsot kap.
*/

type Line = { productId: string; at: string; invoice: string | null };

const source = (lines: Line[], posted: string[]) => {
  const asked: { where: Record<string, unknown> }[] = [];
  const db: ArrivalReceiptSource = {
    stockMovementLine: {
      findMany: async (args) => {
        asked.push(args as { where: Record<string, unknown> });
        return lines.map((line) => ({
          variant: { productId: line.productId },
          movement: { createdAt: new Date(line.at), referenceId: line.invoice },
        }));
      },
    },
    purchaseInvoice: {
      findMany: async (args) => {
        const where = args.where as { id: { in: string[] }; status: string };
        assert.equal(where.status, "POSTED");
        return where.id.in
          .filter((id) => posted.includes(id))
          .map((id) => ({ id }));
      },
    },
  };
  return { db, asked };
};

describe("latestArrivalReceipts", () => {
  it("asks only for real receipts of a supplier invoice, a positive quantity, the products asked", async () => {
    const { db, asked } = source([], []);
    await latestArrivalReceipts(db, { productIds: ["p1"] });
    assert.deepEqual(asked[0]!.where, {
      quantity: { gt: 0 },
      variant: { productId: { in: ["p1"] } },
      movement: {
        type: "PURCHASE_RECEIPT",
        status: "POSTED",
        referenceType: "PurchaseInvoice",
      },
    });
    const since = new Date("2026-12-05T00:00:00Z");
    await latestArrivalReceipts(db, { since });
    assert.deepEqual(asked[1]!.where, {
      quantity: { gt: 0 },
      movement: {
        type: "PURCHASE_RECEIPT",
        status: "POSTED",
        referenceType: "PurchaseInvoice",
        createdAt: { gt: since },
      },
    });
  });

  it("the latest receipt per product; a cancelled invoice's receipt does not count", async () => {
    const { db } = source(
      [
        { productId: "p1", at: "2026-12-01T09:00:00Z", invoice: "inv_old" },
        { productId: "p1", at: "2026-12-10T09:00:00Z", invoice: "inv_new" },
        {
          productId: "p2",
          at: "2026-12-11T09:00:00Z",
          invoice: "inv_cancelled",
        },
        { productId: "p3", at: "2026-12-11T09:00:00Z", invoice: null },
      ],
      ["inv_old", "inv_new"],
    );
    const latest = await latestArrivalReceipts(db, {
      productIds: ["p1", "p2", "p3"],
    });
    assert.deepEqual(
      [...latest.entries()],
      [["p1", new Date("2026-12-10T09:00:00Z")]],
    );
  });

  it("no products asked: no query", async () => {
    const { db, asked } = source([], []);
    assert.equal((await latestArrivalReceipts(db, { productIds: [] })).size, 0);
    assert.equal(asked.length, 0);
  });
});

describe("livestockArrivedMetadata", () => {
  it("the Budapest day: 23:30 UTC in winter is already the next day", () => {
    assert.equal(
      livestockArrivedMetadata(new Date("2026-12-10T23:30:00Z"), "CORAL"),
      '{"v":1,"arrived_on":"2026-12-11"}',
    );
    assert.equal(
      livestockArrivedMetadata(new Date("2026-12-10T22:59:00Z"), "FISH"),
      '{"v":1,"arrived_on":"2026-12-10"}',
    );
  });

  it("nothing for a product that is not a live animal, or has no receipt", () => {
    assert.equal(
      livestockArrivedMetadata(new Date("2026-12-10T09:00:00Z"), null),
      null,
    );
    assert.equal(livestockArrivedMetadata(null, "CORAL"), null);
    assert.equal(livestockArrivedMetadata(new Date("x"), "CORAL"), null);
  });
});
