import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  changeProductFilters,
  changeProductPage,
  createDebouncer,
  DEFAULT_PRODUCT_LIST_STATE,
  deriveProductListViewState,
  parseProductListState,
  serializeProductListState,
} from "./list-state.js";

describe("product list URL state", () => {
  it("parses valid values and safely falls back from invalid values", () => {
    const state = parseProductListState(
      new URLSearchParams(
        "q=maxspect&active=true&categoryId=cat&brandId=brand&page=-4&pageSize=41",
      ),
    );
    assert.deepEqual(state, {
      q: "maxspect",
      active: "active",
      categoryId: "cat",
      brandId: "brand",
      shipping: "",
      husbandry: "",
      shopOnly: false,
      noShopCategory: false,
      page: 1,
      pageSize: 25,
    });
  });

  it("serializes filters while omitting defaults", () => {
    assert.equal(serializeProductListState(DEFAULT_PRODUCT_LIST_STATE), "");
    assert.equal(
      serializeProductListState({
        ...DEFAULT_PRODUCT_LIST_STATE,
        q: "reef",
        active: "archived",
        page: 2,
        pageSize: 50,
      }),
      "q=reef&active=false&page=2&pageSize=50",
    );
  });

  it("a82ed229: the shipping filter goes in the URL as szallitas, an unknown value is dropped", () => {
    assert.equal(
      parseProductListState(new URLSearchParams("szallitas=lockerUnsuitable"))
        .shipping,
      "lockerUnsuitable",
    );
    assert.equal(
      parseProductListState(new URLSearchParams("szallitas=semmi")).shipping,
      "",
    );
    assert.equal(
      serializeProductListState({
        ...DEFAULT_PRODUCT_LIST_STATE,
        shipping: "none",
      }),
      "szallitas=none",
    );
  });

  it("V2.2 S6: the husbandry filter goes in the URL as tartas, an unknown value is dropped, the default is omitted", () => {
    assert.equal(
      parseProductListState(new URLSearchParams("tartas=unverified")).husbandry,
      "unverified",
    );
    assert.equal(
      parseProductListState(new URLSearchParams("tartas=semmi")).husbandry,
      "",
    );
    assert.equal(
      serializeProductListState({
        ...DEFAULT_PRODUCT_LIST_STATE,
        husbandry: "verified",
      }),
      "tartas=verified",
    );
    assert.equal(serializeProductListState(DEFAULT_PRODUCT_LIST_STATE), "");
  });

  it("the shop-only filter goes in the URL as bolti=1, only that exact value counts, the default is omitted", () => {
    assert.equal(
      parseProductListState(new URLSearchParams("bolti=1")).shopOnly,
      true,
    );
    for (const odd of ["bolti=0", "bolti=true", "bolti="])
      assert.equal(
        parseProductListState(new URLSearchParams(odd)).shopOnly,
        false,
        odd,
      );
    assert.equal(
      serializeProductListState({
        ...DEFAULT_PRODUCT_LIST_STATE,
        shopOnly: true,
      }),
      "bolti=1",
    );
    assert.equal(serializeProductListState(DEFAULT_PRODUCT_LIST_STATE), "");
  });

  it("the no-shop-category filter goes in the URL as kategoriaNelkul=1, and only that value counts", () => {
    assert.equal(
      parseProductListState(new URLSearchParams("kategoriaNelkul=1"))
        .noShopCategory,
      true,
    );
    assert.equal(
      parseProductListState(new URLSearchParams("kategoriaNelkul=true"))
        .noShopCategory,
      false,
    );
    assert.equal(
      serializeProductListState({
        ...DEFAULT_PRODUCT_LIST_STATE,
        noShopCategory: true,
      }),
      "kategoriaNelkul=1",
    );
  });

  it("resets the page when filters change and clamps pagination", () => {
    const state = { ...DEFAULT_PRODUCT_LIST_STATE, page: 4 };
    assert.equal(changeProductFilters(state, { brandId: "brand" }).page, 1);
    assert.equal(changeProductPage(state, 8, 5).page, 5);
    assert.equal(changeProductPage(state, 0, 5).page, 1);
  });
});

describe("product list request behavior", () => {
  it("debounces search and only runs the latest scheduled value", () => {
    const callbacks = new Map<number, () => void>();
    let nextId = 0;
    const values: string[] = [];
    const debouncer = createDebouncer(
      (value: string) => values.push(value),
      350,
      ((callback: () => void) => {
        nextId += 1;
        callbacks.set(nextId, callback);
        return nextId;
      }) as unknown as typeof setTimeout,
      ((id: number) => callbacks.delete(id)) as unknown as typeof clearTimeout,
    );

    debouncer.schedule("max");
    debouncer.schedule("maxspect");
    callbacks.forEach((callback) => callback());
    assert.deepEqual(values, ["maxspect"]);
  });

  it("derives loading, empty, populated and API error states", () => {
    assert.equal(
      deriveProductListViewState({
        loading: true,
        error: false,
        itemCount: 0,
        hasFilters: false,
      }),
      "loading",
    );
    assert.equal(
      deriveProductListViewState({
        loading: false,
        error: false,
        itemCount: 0,
        hasFilters: false,
      }),
      "empty",
    );
    assert.equal(
      deriveProductListViewState({
        loading: false,
        error: false,
        itemCount: 0,
        hasFilters: true,
      }),
      "no-results",
    );
    assert.equal(
      deriveProductListViewState({
        loading: false,
        error: false,
        itemCount: 3,
        hasFilters: true,
      }),
      "populated",
    );
    assert.equal(
      deriveProductListViewState({
        loading: false,
        error: true,
        itemCount: 0,
        hasFilters: false,
      }),
      "error",
    );
  });
});
