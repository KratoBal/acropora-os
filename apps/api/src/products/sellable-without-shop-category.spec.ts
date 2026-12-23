import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isSellableWithoutShopCategory,
  type ShopCategoryCandidate,
} from "./sellable-without-shop-category.js";

const tree = new Map([
  ["root", { parentId: null, isActive: true }],
  ["off", { parentId: null, isActive: false }],
  ["under-off", { parentId: "off", isActive: true }],
]);

const product = (
  overrides: Partial<ShopCategoryCandidate> = {},
): ShopCategoryCandidate => ({
  catalogAuthority: "ACROPORA",
  isActive: true,
  webshopSellable: true,
  webshopHiddenByOs: false,
  webshopExcluded: false,
  variants: [{ sku: "SKU-1", isActive: true }],
  storeCategories: [],
  categories: [],
  ...overrides,
});

const flagged = (overrides: Partial<ShopCategoryCandidate> = {}) =>
  isSellableWithoutShopCategory(product(overrides), tree);

const inStore = (...ids: string[]) => ({
  storeCategories: ids.map((storeCategoryId) => ({ storeCategoryId })),
});

describe("the sellable product without a shop category", () => {
  it("is flagged when it has no category on either tree", () => {
    assert.equal(flagged(), true);
    assert.equal(flagged({ catalogAuthority: "UNAS" }), true);
  });

  it("is not flagged with a visible Acropora category", () => {
    assert.equal(flagged(inStore("root")), false);
    assert.equal(flagged(inStore("off", "root")), false);
  });

  it("is flagged when every Acropora category is off, itself or above", () => {
    assert.equal(flagged(inStore("off")), true);
    assert.equal(flagged(inStore("under-off")), true);
    // the projection takes the Acropora tree as soon as one row is there: the UNAS rows do not save it
    assert.equal(
      flagged({ ...inStore("off"), categories: [{ categoryId: "unas-1" }] }),
      true,
    );
  });

  it("is not flagged when it goes out under its UNAS categories", () => {
    assert.equal(flagged({ categories: [{ categoryId: "unas-1" }] }), false);
  });

  it("is not flagged when the projection would not offer it for sale", () => {
    assert.equal(flagged({ isActive: false }), false);
    assert.equal(flagged({ webshopSellable: false }), false);
    assert.equal(flagged({ webshopHiddenByOs: true }), false);
    assert.equal(flagged({ webshopExcluded: true }), false);
    assert.equal(flagged({ catalogAuthority: null }), false);
    assert.equal(
      flagged({ variants: [{ sku: "SKU-1", isActive: false }] }),
      false,
    );
    assert.equal(
      flagged({ variants: [{ sku: "discount-amount", isActive: true }] }),
      false,
    );
  });
});
