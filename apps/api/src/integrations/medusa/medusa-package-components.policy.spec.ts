import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  decidePackageComponents,
  describeMissingPackageComponents,
  MEDUSA_PACKAGE_COMPONENTS_KEY,
  packageComponentsMetadataValue,
  wholeQuantity,
} from "./medusa-package-components.policy.js";

const medusa = new Map([
  ["os-a", "prod_A"],
  ["os-b", "prod_B"],
]);
const row = (id: string, qty: string) => ({
  productId: `os-${id}`,
  sku: `sku-${id}`,
  qty,
});

describe("the package components of the shop's metadata", () => {
  it("keeps the key under the owned unas_ prefix", () => {
    assert.equal(MEDUSA_PACKAGE_COMPONENTS_KEY, "unas_package_components");
  });

  it("decides none for no components, and nothing is written for it", () => {
    const decision = decidePackageComponents([], medusa);
    assert.deepEqual(decision, { kind: "none", entries: [], missing: [] });
    assert.equal(packageComponentsMetadataValue(decision.entries), "");
  });

  it("writes the Medusa ids with their quantity, in the order of the stored rows", () => {
    const decision = decidePackageComponents(
      [row("b", "2"), row("a", "1")],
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
      [row("a", "1"), row("c", "1")],
      medusa,
    );
    assert.equal(decision.kind, "incomplete");
    assert.deepEqual(decision.missing, ["sku-c"]);
    assert.equal(packageComponentsMetadataValue(decision.entries), "prod_A:1");
  });

  it("refuses a quantity that is not a positive whole number instead of guessing", () => {
    const decision = decidePackageComponents(
      [row("a", "0"), row("b", "1.5")],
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

  it("counts two variants of one product once, the first row winning", () => {
    const decision = decidePackageComponents(
      [row("a", "2"), { ...row("a", "5"), sku: "sku-a-2" }],
      medusa,
    );
    assert.equal(packageComponentsMetadataValue(decision.entries), "prod_A:2");
  });

  it("names the count in the missing line", () => {
    assert.ok(describeMissingPackageComponents("p1", 2, 5).includes("2 of 5"));
  });
});
