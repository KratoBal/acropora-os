import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  categorySubtreeIds,
  deleteProblem,
  leftWithoutCategory,
  normalizeInput,
  reorderProblem,
  slugForCreate,
  slugProblem,
  sortOrdersFor,
  wouldCreateCycle,
} from "./store-category-admin-rules.js";

/*
  THE CATEGORY MANAGER'S RULES (card adf9ee85). WHAT TURNS RED: a category moved under itself or under its own descendant passing; a
  move under an unrelated branch refused; a reorder that leaves out a child, names one twice or names a stranger passing; a non-empty
  category deletable; a slug the shop would not take as a handle passing; an empty text kept as an empty string instead of null.
*/
describe("wouldCreateCycle", () => {
  // a → b → c, and x apart
  const parentOf = new Map<string, string | null>([
    ["a", null],
    ["b", "a"],
    ["c", "b"],
    ["x", null],
  ]);
  it("refuses itself and its descendants as a parent, allows the rest", () => {
    assert.deepEqual(
      {
        self: wouldCreateCycle("a", "a", parentOf),
        child: wouldCreateCycle("a", "b", parentOf),
        grandchild: wouldCreateCycle("a", "c", parentOf),
        otherBranch: wouldCreateCycle("b", "x", parentOf),
        root: wouldCreateCycle("c", null, parentOf),
        upTheSameBranch: wouldCreateCycle("c", "a", parentOf),
        brokenTree: wouldCreateCycle(
          "q",
          "y",
          new Map([
            ["y", "z"],
            ["z", "y"],
          ]),
        ),
      },
      {
        self: true,
        child: true,
        grandchild: true,
        otherBranch: false,
        root: false,
        upTheSameBranch: false,
        brokenTree: true,
      },
    );
  });
});

describe("reorderProblem and sortOrdersFor", () => {
  it("every child exactly once; the new values step by ten", () => {
    assert.deepEqual(
      {
        ok: reorderProblem(["b", "a", "c"], ["a", "b", "c"]),
        missing: reorderProblem(["b", "a"], ["a", "b", "c"]),
        twice: reorderProblem(["a", "a", "b", "c"], ["a", "b", "c"]),
        stranger: reorderProblem(["a", "b", "c", "z"], ["a", "b", "c"]),
        empty: reorderProblem([], []),
        orders: sortOrdersFor(["b", "a"]),
      },
      {
        ok: null,
        missing: { kind: "missing", ids: ["c"] },
        twice: { kind: "duplicate", id: "a" },
        stranger: { kind: "not-a-child", id: "z" },
        empty: null,
        orders: [
          { id: "b", sortOrder: 10 },
          { id: "a", sortOrder: 20 },
        ],
      },
    );
  });
});

describe("deleteProblem, slugs and normalisation", () => {
  it("only an empty category goes; a slug is the shop's handle shape; empty texts become null", () => {
    assert.deepEqual(
      {
        empty: deleteProblem({ childCount: 0, productCount: 0 }),
        children: deleteProblem({ childCount: 1, productCount: 0 }),
        products: deleteProblem({ childCount: 0, productCount: 3 }),
        slugOk: slugProblem("led-lampak-2"),
        slugEmpty: slugProblem(""),
        slugUpper: slugProblem("LED-lampak"),
        slugAccent: slugProblem("lámpák"),
        slugDouble: slugProblem("led--lampak"),
        slugEdge: slugProblem("-led"),
        fromName: slugForCreate("LED lámpák & tápok", undefined),
        given: slugForCreate("bármi", "  sajat-slug  "),
        normalized: normalizeInput({
          name: "  Halak  ",
          intro: "   ",
          seoTitle: " Cím ",
          imageUrl: "",
          isActive: false,
        }),
      },
      {
        empty: null,
        children: "has-children",
        products: "has-products",
        slugOk: null,
        slugEmpty: "empty",
        slugUpper: "shape",
        slugAccent: "shape",
        slugDouble: "shape",
        slugEdge: "shape",
        fromName: "led-lampak-es-tapok",
        given: "sajat-slug",
        normalized: {
          name: "Halak",
          intro: null,
          seoTitle: "Cím",
          imageUrl: null,
          isActive: false,
        },
      },
    );
  });
});

/*
  A PURCHASABLE PRODUCT LEFT WITHOUT A VISIBLE CATEGORY (card 94f8e5d0, barracuda #3612). WHAT TURNS RED: a product that stands only in the
  category being switched off passing as unaffected; a product that keeps another effectively active category counted; a product whose only
  other category is flagged inactive, or sits under an inactive PARENT, counted as safe; a switched-off PARENT not reaching a product that
  stands only in a child; a product with no link, or one that had no visible category before, counted.
*/
describe("leftWithoutCategory", () => {
  // root (active) > mid (active) > leaf (active); side (active); dead (flag off); under-dead > kid (both flagged active)
  const tree = new Map([
    ["root", { parentId: null, isActive: true }],
    ["mid", { parentId: "root", isActive: true }],
    ["leaf", { parentId: "mid", isActive: true }],
    ["side", { parentId: null, isActive: true }],
    ["dead", { parentId: null, isActive: false }],
    ["kid", { parentId: "dead", isActive: true }],
  ]);
  const product = (sku: string | null, ...categoryIds: string[]) => ({
    sku,
    name: `P ${sku}`,
    categoryIds,
  });
  const skus = (rows: { sku: string | null }[]) => rows.map((p) => p.sku);
  it("names the products that stand only in the category, and counts an inactive other category as no category", () => {
    const rows = [
      product("ONLY", "side"),
      product("BOTH", "side", "root"),
      product("FLAG", "side", "dead"),
      product("ELSE", "root"),
      product(null, "side"),
    ];
    assert.deepEqual(skus(leftWithoutCategory("side", rows, tree)), [
      "ONLY",
      "FLAG",
      null,
    ]);
  });
  it("a switched-off PARENT reaches a product that stands only in its child", () => {
    const rows = [
      product("CHILD", "leaf"),
      product("SPREAD", "leaf", "side"),
      product("HIGH", "mid"),
    ];
    assert.deepEqual(skus(leftWithoutCategory("root", rows, tree)), [
      "CHILD",
      "HIGH",
    ]);
    assert.deepEqual(skus(leftWithoutCategory("mid", rows, tree)), [
      "CHILD",
      "HIGH",
    ]);
  });
  it("a second category under an already inactive parent protects nothing", () => {
    const rows = [product("UNDER", "side", "kid"), product("WAS", "kid")];
    assert.deepEqual(skus(leftWithoutCategory("side", rows, tree)), ["UNDER"]);
  });
  it("finds nothing for a product with no link, or an unrelated category", () => {
    assert.deepEqual(leftWithoutCategory("side", [product("NONE")], tree), []);
    assert.deepEqual(
      leftWithoutCategory("zzz", [product("X", "side")], tree),
      [],
    );
  });
});

describe("categorySubtreeIds", () => {
  it("is the category and every descendant, and survives a cycle", () => {
    const tree = new Map([
      ["a", { parentId: null, isActive: true }],
      ["b", { parentId: "a", isActive: true }],
      ["c", { parentId: "b", isActive: true }],
      ["x", { parentId: null, isActive: true }],
    ]);
    assert.deepEqual(categorySubtreeIds("a", tree).sort(), ["a", "b", "c"]);
    const loop = new Map([
      ["p", { parentId: "q", isActive: true }],
      ["q", { parentId: "p", isActive: true }],
    ]);
    assert.deepEqual(categorySubtreeIds("p", loop).sort(), ["p", "q"]);
  });
});
