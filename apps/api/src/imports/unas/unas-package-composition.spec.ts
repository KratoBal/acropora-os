import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  plannedPackageRows,
  samePackageRows,
  type PackageRowPlan,
} from "./unas-package-composition.js";

const ids = new Map([
  ["A", "v-a"],
  ["B", "v-b"],
]);
const plain = (rows: PackageRowPlan[]) =>
  rows.map((row) => [row.componentVariantId, row.quantity.toString()]);
const row = (
  componentVariantId: string,
  quantity: number,
  position: number,
): PackageRowPlan => ({
  componentVariantId,
  quantity: new Prisma.Decimal(quantity),
  position,
});

describe("the stored composition of a UNAS-mastered package", () => {
  it("follows the mirror's order, and sums a component listed twice", () => {
    const planned = plannedPackageRows(
      [
        { sku: "B", qty: "1" },
        { sku: "A", qty: "2" },
        { sku: "B", qty: "3" },
      ],
      ids,
    );
    assert.deepEqual(plain(planned), [
      ["v-b", "4"],
      ["v-a", "2"],
    ]);
  });

  // a partial list would deduct only part of the package
  it("has no rows at all when one SKU names no variant, or the mirror lists nothing", () => {
    assert.deepEqual(
      plannedPackageRows(
        [
          { sku: "A", qty: "1" },
          { sku: "NINCS", qty: "1" },
        ],
        ids,
      ),
      [],
    );
    assert.deepEqual(plannedPackageRows(null, ids), []);
  });

  it("ignores a zero quantity, so the table is never asked to store one", () => {
    assert.deepEqual(plannedPackageRows([{ sku: "A", qty: "0" }], ids), []);
  });

  it("is unchanged only with the same components, quantities and order", () => {
    const stored = [row("v-a", 2, 7), row("v-b", 1, 3)];
    assert.equal(
      samePackageRows(stored, [row("v-b", 1, 1), row("v-a", 2, 2)]),
      true,
    );
    for (const planned of [
      [row("v-a", 2, 1), row("v-b", 1, 2)],
      [row("v-b", 1, 1), row("v-a", 3, 2)],
      [row("v-b", 1, 1)],
    ])
      assert.equal(samePackageRows(stored, planned), false);
  });
});
