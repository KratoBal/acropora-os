import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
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
  A PURCHASABLE PRODUCT LEFT WITHOUT AN ACTIVE CATEGORY (card 94f8e5d0). WHAT TURNS RED: a product that stands ONLY in the category being switched
  off passing as unaffected; a product that keeps another ACTIVE category counted as affected; a product whose only other category is already
  inactive counted as safe; a product with no link to the category at all counted.
*/
describe("leftWithoutCategory", () => {
  const link = (storeCategoryId: string, isActive = true) => ({
    storeCategoryId,
    isActive,
  });
  const products = [
    { sku: "ONLY", name: "Only here", links: [link("k")] },
    { sku: "BOTH", name: "Here and elsewhere", links: [link("k"), link("m")] },
    {
      sku: "DEAD",
      name: "Other one already off",
      links: [link("k"), link("n", false)],
    },
    { sku: "ELSE", name: "Not in k", links: [link("m")] },
    { sku: null, name: "No sku, only here", links: [link("k")] },
  ];
  it("names the products that stand only in the category, counting an inactive other category as no category", () => {
    assert.deepEqual(
      leftWithoutCategory("k", products).map((p) => p.sku),
      ["ONLY", "DEAD", null],
    );
  });
  it("finds nothing when every product keeps an active category, or the category holds none", () => {
    assert.deepEqual(
      leftWithoutCategory(
        "k",
        products.filter((p) => p.sku === "BOTH"),
      ),
      [],
    );
    assert.deepEqual(leftWithoutCategory("zzz", products), []);
  });
});
