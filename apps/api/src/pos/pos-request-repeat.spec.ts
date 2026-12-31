import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";
import type { CreatePosSaleInput } from "@acropora/types";

import {
  isSameInternalUse,
  isSameSale,
  type StoredSale,
} from "./pos-request-repeat.js";

/*
  WHAT TURNS IT RED: the same request read as another one (the seller is refused although the sale is there), or another cart read as the
  same (the seller sees success and the second cart is missing).
*/
const D = (value: number | string) => new Prisma.Decimal(value);

// 3 x 333.33 less 7.5 percent is 924.99075: the column keeps 924.9908
const input: CreatePosSaleInput = {
  paymentMethod: "CARD",
  customerId: "customer-1",
  discountPercent: 12.5,
  loyaltyRedeem: { points: 40, key: "redeem-key" },
  lines: [
    { variantId: "v1", quantity: 3, unitGross: 333.33, discountPercent: 7.5 },
    {
      description: " Akvárium ",
      vatRatePercent: 27,
      quantity: 1,
      unitGross: 5,
    },
  ],
};
const products = new Map([
  ["v1", { quantity: 3, unitGross: 333.33, discountPercent: 7.5 }],
]);
const sale: StoredSale = {
  paymentMethod: "CARD",
  customerId: "customer-1",
  discountPercent: D("12.50"),
  loyaltyRedeemedPoints: 40,
  lines: [
    // the database gives the lines in any order
    {
      variantId: null,
      description: "Akvárium",
      quantity: D("1.000000"),
      taxRate: D("27.00"),
      lineGross: D("5.0000"),
      discountPercent: null,
    },
    {
      variantId: "v1",
      description: "Korall",
      quantity: D("3.000000"),
      taxRate: D("27.00"),
      lineGross: D("924.9908"),
      discountPercent: D("7.50"),
    },
  ],
};

describe("isSameSale", () => {
  it("recognises its own request through the columns' rounding, in any line order", () => {
    assert.equal(isSameSale(sale, input, products), true);
  });

  const product = products.get("v1")!;
  const others: [string, Partial<CreatePosSaleInput>, typeof products?][] = [
    ["another payment method", { paymentMethod: "CASH" }],
    ["another customer", { customerId: "customer-2" }],
    ["no customer", { customerId: undefined }],
    ["another discount on the total", { discountPercent: 10 }],
    ["other points", { loyaltyRedeem: { points: 41, key: "redeem-key" } }],
    ["no points", { loyaltyRedeem: undefined }],
    ["another piece", {}, new Map([["v1", { ...product, quantity: 4 }]])],
    ["another price", {}, new Map([["v1", { ...product, unitGross: 333 }]])],
    [
      "another line discount with the same money",
      {},
      new Map([
        ["v1", { quantity: 3, unitGross: 308.33025, discountPercent: 0 }],
      ]),
    ],
    ["another product", {}, new Map([["v2", product]])],
    [
      "one product more",
      {},
      new Map([
        ["v1", product],
        ["v2", product],
      ]),
    ],
    ["the manual line missing", { lines: input.lines.slice(0, 1) }],
    [
      "another manual line",
      {
        lines: [
          input.lines[0]!,
          { ...input.lines[1]!, description: "Akváriumok" },
        ],
      },
    ],
    [
      "another VAT rate on the manual line",
      { lines: [input.lines[0]!, { ...input.lines[1]!, vatRatePercent: 5 }] },
    ],
  ];
  for (const [name, change, asked] of others)
    it(`is another sale: ${name}`, () => {
      assert.equal(
        isSameSale(sale, { ...input, ...change }, asked ?? products),
        false,
      );
    });
});

describe("isSameInternalUse", () => {
  const record = {
    note: "Bemutató akvárium",
    lines: [
      { variantId: "v2", quantity: "0.333333" },
      { variantId: "v1", quantity: "2" },
    ],
  };
  const asked = new Map([
    ["v1", 2],
    ["v2", 1 / 3],
  ]);
  it("recognises its own request", () => {
    assert.equal(
      isSameInternalUse(record, { note: " Bemutató akvárium " }, asked),
      true,
    );
  });
  it("another note, another quantity or one product less is another record", () => {
    assert.equal(isSameInternalUse(record, { note: "Más" }, asked), false);
    const { note } = record;
    assert.equal(
      isSameInternalUse(record, { note }, new Map([...asked, ["v1", 3]])),
      false,
    );
    assert.equal(
      isSameInternalUse(record, { note }, new Map([["v1", 2]])),
      false,
    );
  });
});
