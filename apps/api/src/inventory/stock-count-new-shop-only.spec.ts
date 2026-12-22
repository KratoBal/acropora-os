import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  isStockCountNewShopOnly,
  stockCountNewShopOnlyFrom,
  sumHeldStockCountLines,
} from "./stock-count-new-shop-only.js";

const at = (value: string) => ({ STOCK_COUNT_NEW_SHOP_ONLY_FROM: value });

describe("the counts the old shop does not get", () => {
  it("no setting, no change", () => {
    for (const env of [{}, at(""), at("  ")]) {
      assert.equal(stockCountNewShopOnlyFrom(env), null);
      assert.equal(isStockCountNewShopOnly(new Date(), env), false);
    }
  });

  it("holds the counts closed at the instant or later, whatever offset it is written with", () => {
    for (const value of ["2027-01-02T00:00:00Z", "2027-01-02T01:00:00+01:00"]) {
      const held = (closedAt: string) =>
        isStockCountNewShopOnly(new Date(closedAt), at(value));
      assert.equal(held("2027-01-01T23:59:59.999Z"), false);
      assert.equal(held("2027-01-02T00:00:00.000Z"), true);
      assert.equal(held("2027-01-05T18:00:00Z"), true);
    }
  });

  it("refuses a value that could be read as another instant, instead of sending the count to the old shop", () => {
    for (const value of [
      "on",
      "2027-01-02",
      "2027-01-02T00:00:00",
      "2027-02-30T00:00:00Z",
      "2027-13-02T00:00:00Z",
    ])
      assert.throws(
        () => stockCountNewShopOnlyFrom(at(value)),
        /INVALID_STOCK_COUNT_NEW_SHOP_ONLY_FROM/,
        value,
      );
  });

  it("adds the counts of a variant, and refuses a line without a direction", () => {
    const line = (variantId: string, value: string | null) => ({
      variantId,
      signedQuantity: value === null ? null : new Prisma.Decimal(value),
    });
    const sums = sumHeldStockCountLines([
      line("a", "-3"),
      line("a", "1.5"),
      line("b", "2"),
    ]);
    assert.equal(sums.get("a")?.toString(), "-1.5");
    assert.equal(sums.get("b")?.toString(), "2");
    assert.throws(
      () => sumHeldStockCountLines([line("a", null)]),
      /STOCK_COUNT_LINE_WITHOUT_SIGN/,
    );
  });
});
