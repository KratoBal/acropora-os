import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  resolvePackageStock,
  type PackageComponentVariant,
  type StoredPackageComponent,
} from "./package-stock.js";

/*
  WHAT A PACKAGE SALE MOVES (card 1010c2ee). WHAT TURNS IT RED: an Acropora-mastered component refused (that is every
  component after the takeover); a number going to the old shop for one; a partly resolved package moving some components;
  "nothing to move" reported as unresolved, or the other way round.
*/

type Variant = PackageComponentVariant & { id: string };

const part = (
  id: string,
  quantity: string,
  over: Partial<PackageComponentVariant["product"]> = {},
  isActive = true,
): StoredPackageComponent<Variant> => ({
  quantity: new Prisma.Decimal(quantity),
  componentVariant: {
    id,
    isActive,
    product: { catalogAuthority: "UNAS", isPackage: false, ...over },
  },
});
const moved = (stock: ReturnType<typeof resolvePackageStock<Variant>>) =>
  stock.kind === "resolved"
    ? stock.parts.map((row) => [
        row.variant.id,
        row.quantityPerSale.toString(),
        row.syncToUnas,
      ])
    : stock.kind;

describe("resolvePackageStock", () => {
  it("moves every component, and sends a number to the old shop only for the UNAS-mastered ones", () => {
    const stock = resolvePackageStock([
      part("a", "2"),
      part("b", "0.5", { catalogAuthority: "ACROPORA" }),
    ]);
    assert.deepEqual(moved(stock), [
      ["a", "2", true],
      ["b", "0.5", false],
    ]);
  });

  it("moves nothing at all when a component is inactive or is itself a package, or the package has no rows", () => {
    for (const rows of [
      [part("a", "2"), part("b", "1", {}, false)],
      [part("a", "2"), part("b", "1", { isPackage: true })],
      [],
    ])
      assert.deepEqual(resolvePackageStock(rows), { kind: "unresolved" });
  });

  it("leaves a stock-less component alone without failing the package", () => {
    const stockless = [
      part("a", "2", { stockTracked: false }),
      part("b", "0.5", { type: "SERVICE" }),
    ];
    assert.deepEqual(
      moved(
        resolvePackageStock([
          ...stockless,
          part("c", "0.5", { stockTracked: true, type: "PHYSICAL" }),
        ]),
      ),
      [["c", "0.5", true]],
    );
    assert.deepEqual(resolvePackageStock(stockless), {
      kind: "resolved",
      parts: [],
    });
  });
});
