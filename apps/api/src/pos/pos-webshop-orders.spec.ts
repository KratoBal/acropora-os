import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  MedusaVariantLookupResult,
  MedusaVariantRow,
} from "../integrations/medusa/medusa-admin.client.js";
import {
  orderedInShop,
  PosWebshopOrdersService,
  type PosWebshopOrdersPorts,
} from "./pos-webshop-orders.js";

const row = (
  over: Partial<MedusaVariantRow> & { reserved?: (number | undefined)[] } = {},
): MedusaVariantRow => {
  const { reserved = [1], ...rest } = over;
  return {
    id: "variant_1",
    sku: "195-WYSIWYG",
    deleted_at: null,
    inventory_items: [
      {
        inventory: {
          id: "iitem_1",
          location_levels: reserved.map((count, index) => ({
            location_id: `sloc_${index}`,
            stocked_quantity: 1,
            ...(count === undefined ? {} : { reserved_quantity: count }),
          })),
        },
      },
    ],
    ...rest,
  };
};
const found = (
  rows: MedusaVariantRow[],
  truncated = false,
): MedusaVariantLookupResult => ({ rows, truncated });

describe("orderedInShop: the pieces the shop keeps for its orders", () => {
  it("adds the levels of the SKU's own live variant; another SKU and a deleted one do not count", () => {
    assert.equal(
      orderedInShop(
        found([
          row({ reserved: [1, 2] }),
          row({ id: "v2", sku: "other", reserved: [50] }),
          row({ id: "v3", deleted_at: "2026-12-01", reserved: [7] }),
        ]),
        "195-WYSIWYG",
      ),
      3,
    );
  });

  const ask = (...rows: MedusaVariantRow[]) =>
    orderedInShop(found(rows), "195-WYSIWYG");

  it("no live variant with this SKU is not a zero: its order may live on under another one", () => {
    assert.equal(ask(), null);
    assert.equal(ask(row({ sku: "renamed" })), null);
    assert.equal(ask(row({ deleted_at: "2026-12-01" })), null);
    assert.equal(orderedInShop(found([], true), "195-WYSIWYG"), null);
  });

  it("a missing part of the stock chain is not a zero, a truly empty list is", () => {
    assert.equal(ask(row({ reserved: [undefined] })), null);
    assert.equal(ask(row({ inventory_items: undefined })), null);
    assert.equal(ask(row({ inventory_items: [{}] })), null);
    assert.equal(
      ask(row({ inventory_items: [{ inventory: { id: "iitem_1" } }] })),
      null,
    );
    assert.equal(ask(row({ reserved: [] })), 0);
    assert.equal(ask(row({ inventory_items: [] })), 0);
  });
});

describe("PosWebshopOrdersService.ordered", () => {
  const service = (over: Partial<PosWebshopOrdersPorts> = {}) => {
    const asked: string[] = [];
    const ports: PosWebshopOrdersPorts = {
      variant: async () => ({ sku: "195-WYSIWYG", productId: "product-1" }),
      shopProductId: async (id) => `shop-${id}`,
      client: async () => ({
        listProductVariants: async (id) => {
          asked.push(id);
          return found([row()]);
        },
      }),
      ...over,
    };
    return { asked, service: new PosWebshopOrdersService({} as never, ports) };
  };

  it("asks the shop about the linked product and tells the count", async () => {
    const { service: till, asked } = service();
    assert.deepEqual(await till.ordered("variant-1"), {
      state: "READ",
      ordered: 1,
    });
    assert.deepEqual(asked, ["shop-product-1"]);
  });

  it("a product that is not in the shop cannot be ordered there: zero, and no call", async () => {
    const { service: till, asked } = service({
      shopProductId: async () => null,
    });
    assert.deepEqual(await till.ordered("variant-1"), {
      state: "READ",
      ordered: 0,
    });
    assert.deepEqual(asked, []);
  });

  it("no connection, a refusal and an unknown product are UNKNOWN, never an error at the till", async () => {
    const refusals: Partial<PosWebshopOrdersPorts>[] = [
      { client: async () => Promise.reject(new Error("no connection")) },
      {
        client: async () => ({
          listProductVariants: async () => {
            throw new Error("HTTP 500");
          },
        }),
      },
      { variant: async () => null },
    ];
    for (const over of refusals)
      assert.deepEqual(await service(over).service.ordered("variant-1"), {
        state: "UNKNOWN",
        ordered: null,
      });
  });

  it("a shop that hangs is UNKNOWN at the limit, and its late failure stays handled", async () => {
    let fail: (error: Error) => void = () => undefined;
    const { service: till } = service({
      timeoutMs: 20,
      client: () => new Promise((_, reject) => (fail = reject)),
    });
    const started = Date.now();
    assert.deepEqual(await till.ordered("variant-1"), {
      state: "UNKNOWN",
      ordered: null,
    });
    assert.ok(Date.now() - started < 1_000);
    fail(new Error("late"));
    await new Promise((resolve) => setImmediate(resolve));
  });
});
