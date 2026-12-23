import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  resolvePackageStock,
  type PackageComponentFacts,
} from "./package-stock.js";

/*
  WHAT A PACKAGE SALE MOVES (card 1010c2ee). WHAT TURNS IT RED: an Acropora-mastered component refused (that is every
  component after the takeover); a number going to the old shop for one; a partly resolved package moving some components;
  "nothing to move" reported as unresolved, or the other way round.
*/

const component = (
  id: string,
  over: Partial<PackageComponentFacts> = {},
): PackageComponentFacts & { id: string } => ({
  id,
  catalogAuthority: "UNAS",
  isPackageProduct: false,
  ...over,
});
const bySku = (...rows: (PackageComponentFacts & { id: string })[]) =>
  new Map(rows.map((row) => [row.id, row]));
const json = (...skus: string[]) =>
  skus.map((sku) => ({ sku, qty: sku === "a" ? "2" : "0.5" }));
const moved = (stock: ReturnType<typeof resolvePackageStock>) =>
  stock.kind === "resolved"
    ? stock.parts.map((part) => [
        (part.variant as { id?: string }).id,
        part.quantityPerSale.toString(),
        part.syncToUnas,
      ])
    : stock.kind;

describe("resolvePackageStock", () => {
  it("moves every component, and sends a number to the old shop only for the UNAS-mastered ones", () => {
    const stock = resolvePackageStock(
      json("a", "b"),
      bySku(component("a"), component("b", { catalogAuthority: "ACROPORA" })),
    );
    assert.deepEqual(moved(stock), [
      ["a", "2", true],
      ["b", "0.5", false],
    ]);
  });

  it("moves nothing at all when a component is missing or is itself a package, or the package names none", () => {
    for (const [components, rows] of [
      [json("a", "b"), bySku(component("a"))],
      [
        json("a", "b"),
        bySku(component("a"), component("b", { isPackageProduct: true })),
      ],
      [[], bySku(component("a"))],
      [null, bySku()],
    ] as [Prisma.JsonValue, ReturnType<typeof bySku>][])
      assert.deepEqual(resolvePackageStock(components, rows), {
        kind: "unresolved",
      });
  });

  // isPositive() is true for zero: a zero row would divide the shop's package number by zero (barracuda, #3669)
  it("ignores a zero quantity, so a package of only zero rows is unresolved", () => {
    assert.deepEqual(
      resolvePackageStock([{ sku: "a", qty: "0" }], bySku(component("a"))),
      { kind: "unresolved" },
    );
  });

  it("leaves a stock-less component alone without failing the package", () => {
    const rows = bySku(
      component("a", { stockTracked: false }),
      component("b", { type: "SERVICE" }),
      component("c", { stockTracked: true, type: "PHYSICAL" }),
    );
    assert.deepEqual(moved(resolvePackageStock(json("a", "b", "c"), rows)), [
      ["c", "0.5", true],
    ]);
    assert.deepEqual(resolvePackageStock(json("a", "b"), rows), {
      kind: "resolved",
      parts: [],
    });
  });
});
