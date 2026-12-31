import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { WebshopOrderLine } from "@acropora/types";

import { withStockFlags } from "./webshop-order-stock.rules.js";

/*
  MI PIROSÍTJA: a készletet meghaladó tétel nincs jelölve; a készlet alatti vagy egyenlő tétel jelölve van; a szállítás alatti vagy lezárt
  rendelésen jelző jön (a kiszállítás levonta a készletet); az ismeretlen készletű (nincs a térképben, nincs cikkszám) tétel hiányt
  állít; a negatív készlet nem rontja el az összevetést.
*/
const line = (over: Partial<WebshopOrderLine>): WebshopOrderLine => ({
  id: "l",
  title: "T",
  variantTitle: null,
  sku: "A",
  quantity: 1,
  unitPrice: 100,
  total: 100,
  ...over,
});

describe("withStockFlags", () => {
  it("flags only the line whose ordered quantity exceeds the stock", () => {
    const out = withStockFlags(
      [
        line({ id: "1", sku: "A", quantity: 2 }),
        line({ id: "2", sku: "B", quantity: 1 }),
        line({ id: "3", sku: "C", quantity: 3 }),
      ],
      "pending_processing",
      new Map([
        ["A", 1],
        ["B", 1],
        ["C", 5],
      ]),
    );
    assert.deepEqual(
      out.map((l) => [l.id, l.stockOnHand, l.exceedsStock]),
      [
        ["1", 1, true],
        ["2", 1, false],
        ["3", 5, false],
      ],
    );
  });

  it("an unknown stock or a missing SKU says nothing", () => {
    const out = withStockFlags(
      [
        line({ id: "1", sku: "X", quantity: 9 }),
        line({ id: "2", sku: null, quantity: 9 }),
      ],
      "confirmed",
      new Map(),
    );
    assert.deepEqual(
      out.map((l) => [l.stockOnHand, l.exceedsStock]),
      [
        [null, false],
        [null, false],
      ],
    );
  });

  it("a negative stock (reserved beyond what is on hand) is exceeded by any quantity", () => {
    const out = withStockFlags(
      [line({ sku: "A", quantity: 1 })],
      "stocking",
      new Map([["A", -2]]),
    );
    assert.equal(out[0]!.exceedsStock, true);
  });

  it("an order already out for delivery, closed or without a status is not compared", () => {
    for (const status of [
      "out_for_delivery",
      "ready_for_pickup",
      "closed",
      "closed_unsuccessfully",
      null,
    ] as const) {
      const out = withStockFlags(
        [line({ sku: "A", quantity: 9 })],
        status,
        new Map([["A", 1]]),
      );
      assert.deepEqual(
        [out[0]!.stockOnHand, out[0]!.exceedsStock],
        [null, false],
        String(status),
      );
    }
  });
});
