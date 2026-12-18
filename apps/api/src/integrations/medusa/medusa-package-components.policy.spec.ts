import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildSkuLookup,
  decidePackageComponents,
  describeMissingPackageComponents,
  MEDUSA_PACKAGE_COMPONENTS_KEY,
  packageComponentRows,
  packageComponentsMetadataValue,
  wholeQuantity,
} from "./medusa-package-components.policy.js";

const bySku = new Map([
  ["sku-a", "os-a"],
  ["sku-b", "os-b"],
  ["sku-c", "os-c"],
]);
const medusa = new Map([
  ["os-a", "prod_A"],
  ["os-b", "prod_B"],
]);

describe("the package components of the shop's metadata", () => {
  it("keeps the key under the owned unas_ prefix", () => {
    assert.equal(MEDUSA_PACKAGE_COMPONENTS_KEY, "unas_package_components");
  });

  it("decides none for no components, and nothing is written for it", () => {
    const decision = decidePackageComponents([], bySku, medusa);
    assert.deepEqual(decision, { kind: "none", entries: [], missing: [] });
    assert.equal(packageComponentsMetadataValue(decision.entries), "");
  });

  it("writes the Medusa ids with their quantity, in the order of the UNAS rows", () => {
    const decision = decidePackageComponents(
      [
        { sku: "SKU-B", qty: "2" },
        { sku: "sku-a", qty: "1" },
      ],
      bySku,
      medusa,
    );
    assert.equal(decision.kind, "complete");
    assert.equal(
      packageComponentsMetadataValue(decision.entries),
      "prod_B:2,prod_A:1",
    );
  });

  it("leaves an unprojected component out and counts it", () => {
    const decision = decidePackageComponents(
      [
        { sku: "sku-a", qty: "1" },
        { sku: "sku-c", qty: "1" },
        { sku: "sku-unknown", qty: "1" },
      ],
      bySku,
      medusa,
    );
    assert.equal(decision.kind, "incomplete");
    assert.deepEqual(decision.missing, ["sku-c", "sku-unknown"]);
    assert.equal(packageComponentsMetadataValue(decision.entries), "prod_A:1");
  });

  it("refuses a quantity that is not a positive whole number instead of guessing", () => {
    const decision = decidePackageComponents(
      [
        { sku: "sku-a", qty: "0" },
        { sku: "sku-b", qty: "1.5" },
      ],
      bySku,
      medusa,
    );
    assert.deepEqual(decision.entries, []);
    assert.deepEqual(decision.missing, ["sku-a", "sku-b"]);
    assert.equal(wholeQuantity("3.0"), 3);
    assert.equal(wholeQuantity("2,0"), 2);
    assert.equal(wholeQuantity(""), null);
    assert.equal(wholeQuantity("-1"), null);
    assert.equal(wholeQuantity("10000"), null);
  });

  it("counts a component named twice once, the first row winning", () => {
    const decision = decidePackageComponents(
      [
        { sku: "sku-a", qty: "2" },
        { sku: "SKU-A", qty: "5" },
      ],
      bySku,
      medusa,
    );
    assert.equal(packageComponentsMetadataValue(decision.entries), "prod_A:2");
  });

  it("reads the snapshot's JSON column tolerantly", () => {
    assert.deepEqual(packageComponentRows(null), []);
    assert.deepEqual(packageComponentRows({ sku: "x" }), []);
    assert.deepEqual(
      packageComponentRows([
        { sku: "a", qty: 2 },
        { sku: "b" },
        "x",
        null,
        { sku: " ", qty: "1" },
        { sku: "c", qty: "3" },
      ]),
      [
        { sku: "a", qty: "2" },
        { sku: "c", qty: "3" },
      ],
    );
  });

  it("leaves a SKU out of the lookup when two products differ only in its case, in any row order", () => {
    const rows = [
      { sku: "ABC", productId: "os-1" },
      { sku: "abc", productId: "os-2" },
      { sku: "xyz", productId: "os-3" },
    ];
    for (const order of [rows, [...rows].reverse()]) {
      const lookup = buildSkuLookup(order);
      assert.equal(lookup.has("abc"), false);
      assert.equal(lookup.get("xyz"), "os-3");
      const decision = decidePackageComponents(
        [
          { sku: "ABC", qty: "1" },
          { sku: "xyz", qty: "1" },
        ],
        lookup,
        new Map([["os-3", "prod_3"]]),
      );
      assert.deepEqual(decision.missing, ["ABC"]);
      assert.equal(
        packageComponentsMetadataValue(decision.entries),
        "prod_3:1",
      );
    }
  });

  it("keeps one product's two variants with the same SKU spelling as one lookup entry", () => {
    const lookup = buildSkuLookup([
      { sku: "abc", productId: "os-1" },
      { sku: "ABC", productId: "os-1" },
    ]);
    assert.equal(lookup.get("abc"), "os-1");
  });

  it("names the count in the missing line", () => {
    assert.ok(describeMissingPackageComponents("p1", 2, 5).includes("2 of 5"));
  });
});
