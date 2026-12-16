import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@acropora/database";

import {
  classifyLedgerMovements,
  sumOrderBookedOut,
  type LedgerMovement,
} from "./stock-ledger.util.js";

function d(value: string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

describe("classifyLedgerMovements", () => {
  it("sums PURCHASE_RECEIPT positively and SALE negatively for the same variant", () => {
    const movements: LedgerMovement[] = [
      {
        type: "PURCHASE_RECEIPT",
        lines: [{ variantId: "v1", quantity: d("10") }],
      },
      { type: "SALE", lines: [{ variantId: "v1", quantity: d("4") }] },
    ];
    const result = classifyLedgerMovements(movements);
    assert.equal(result.provableNetByVariant.get("v1")?.toString(), "6");
    assert.equal(result.unprovableVariantIds.has("v1"), false);
  });

  it("sums RETURN_IN positively and RETURN_OUT negatively", () => {
    const movements: LedgerMovement[] = [
      { type: "RETURN_IN", lines: [{ variantId: "v1", quantity: d("3") }] },
      { type: "RETURN_OUT", lines: [{ variantId: "v1", quantity: d("1") }] },
    ];
    const result = classifyLedgerMovements(movements);
    assert.equal(result.provableNetByVariant.get("v1")?.toString(), "2");
  });

  it("counts the POS internal use (INTERNAL_USE, card ec51e614) as a provable decrease, not an unknown type", () => {
    const movements: LedgerMovement[] = [
      {
        type: "PURCHASE_RECEIPT",
        lines: [{ variantId: "v1", quantity: d("10") }],
      },
      { type: "INTERNAL_USE", lines: [{ variantId: "v1", quantity: d("3") }] },
    ];
    const result = classifyLedgerMovements(movements);
    assert.equal(result.provableNetByVariant.get("v1")?.toString(), "7");
    assert.equal(result.unprovableVariantIds.has("v1"), false);
  });

  it("marks a variant unprovable when any ADJUSTMENT movement touches it - sign is not recoverable", () => {
    const movements: LedgerMovement[] = [
      {
        type: "PURCHASE_RECEIPT",
        lines: [{ variantId: "v1", quantity: d("10") }],
      },
      { type: "ADJUSTMENT", lines: [{ variantId: "v1", quantity: d("2") }] },
    ];
    const result = classifyLedgerMovements(movements);
    assert.equal(result.unprovableVariantIds.has("v1"), true);
  });

  /*
    A SUPPLIER INVOICE CANCEL WRITTEN AS ADJUSTMENT (task os-beszerzes-sztorno-mozgastipus, murena 60c1aa6b): its sign is known from the
    code that wrote it (always the negated received quantity), so its key makes it provable; any other ADJUSTMENT stays ambiguous.
  */
  it("reads an ADJUSTMENT under the supplier invoice cancel's key as a decrease; another ADJUSTMENT stays unprovable", () => {
    const result = classifyLedgerMovements([
      {
        type: "PURCHASE_RECEIPT",
        lines: [{ variantId: "old", quantity: d("3") }],
      },
      {
        type: "ADJUSTMENT",
        idempotencyKey: "PURCHASE_INVOICE_CANCEL:inv-1",
        lines: [{ variantId: "old", quantity: d("3") }],
      },
      {
        type: "PURCHASE_RECEIPT",
        lines: [{ variantId: "count", quantity: d("3") }],
      },
      {
        type: "ADJUSTMENT",
        idempotencyKey: "INVENTORY_COUNT:c-1",
        lines: [{ variantId: "count", quantity: d("3") }],
      },
      // the prefix must start the key: a key that only contains it is not the cancel's
      {
        type: "ADJUSTMENT",
        idempotencyKey: "X:PURCHASE_INVOICE_CANCEL:inv-2",
        lines: [{ variantId: "inside", quantity: d("1") }],
      },
      { type: "ADJUSTMENT", lines: [{ variantId: "nokey", quantity: d("1") }] },
    ]);
    assert.equal(result.provableNetByVariant.get("old")?.toString(), "0");
    assert.equal(result.unprovableVariantIds.has("old"), false);
    assert.deepEqual([...result.unprovableVariantIds].sort(), [
      "count",
      "inside",
      "nokey",
    ]);
  });

  it("marks a variant unprovable for an unrecognized/future movement type instead of guessing a sign", () => {
    const movements: LedgerMovement[] = [
      { type: "TRANSFER", lines: [{ variantId: "v1", quantity: d("5") }] },
    ];
    const result = classifyLedgerMovements(movements);
    assert.equal(result.unprovableVariantIds.has("v1"), true);
    assert.equal(result.provableNetByVariant.has("v1"), false);
  });

  it("keeps variants independent - one variant's ADJUSTMENT does not taint another's provable sum", () => {
    const movements: LedgerMovement[] = [
      { type: "ADJUSTMENT", lines: [{ variantId: "v1", quantity: d("2") }] },
      { type: "SALE", lines: [{ variantId: "v2", quantity: d("3") }] },
    ];
    const result = classifyLedgerMovements(movements);
    assert.equal(result.unprovableVariantIds.has("v1"), true);
    assert.equal(result.unprovableVariantIds.has("v2"), false);
    assert.equal(result.provableNetByVariant.get("v2")?.toString(), "-3");
  });

  it("returns an empty classification for no movements", () => {
    const result = classifyLedgerMovements([]);
    assert.equal(result.provableNetByVariant.size, 0);
    assert.equal(result.unprovableVariantIds.size, 0);
  });
  it("sums an ADJUSTMENT by its signed quantity, in both directions (stock-take review point 17)", () => {
    const result = classifyLedgerMovements([
      {
        type: "ADJUSTMENT",
        lines: [
          { variantId: "v1", quantity: d("6"), signedQuantity: d("6") },
          { variantId: "v2", quantity: d("1"), signedQuantity: d("-1") },
        ],
      },
      {
        type: "SALE",
        lines: [{ variantId: "v1", quantity: d("2"), signedQuantity: d("-2") }],
      },
    ]);
    assert.equal(result.provableNetByVariant.get("v1")?.toString(), "4");
    assert.equal(result.provableNetByVariant.get("v2")?.toString(), "-1");
    assert.equal(result.unprovableVariantIds.size, 0);
  });

  it("keeps an unsigned (old) ADJUSTMENT line unprovable, even beside a signed one", () => {
    const result = classifyLedgerMovements([
      {
        type: "ADJUSTMENT",
        lines: [{ variantId: "v1", quantity: d("6"), signedQuantity: d("6") }],
      },
      {
        type: "ADJUSTMENT",
        lines: [{ variantId: "v1", quantity: d("1"), signedQuantity: null }],
      },
    ]);
    assert.equal(result.unprovableVariantIds.has("v1"), true);
  });
});

describe("sumOrderBookedOut", () => {
  it("counts SALE positively (taken out) and RETURN_IN negatively (given back)", () => {
    const movements: LedgerMovement[] = [
      { type: "SALE", lines: [{ variantId: "v1", quantity: d("3") }] },
      { type: "RETURN_IN", lines: [{ variantId: "v1", quantity: d("1") }] },
    ];
    const result = sumOrderBookedOut(movements);
    assert.equal(result.get("v1")?.toString(), "2");
  });

  it("aggregates the same variant across multiple movements/lines", () => {
    const movements: LedgerMovement[] = [
      { type: "SALE", lines: [{ variantId: "v1", quantity: d("1") }] },
      { type: "SALE", lines: [{ variantId: "v1", quantity: d("1") }] },
    ];
    const result = sumOrderBookedOut(movements);
    assert.equal(result.get("v1")?.toString(), "2");
  });

  it("ignores a non SALE/RETURN_IN movement type defensively rather than throwing", () => {
    const movements: LedgerMovement[] = [
      { type: "ADJUSTMENT", lines: [{ variantId: "v1", quantity: d("99") }] },
    ];
    const result = sumOrderBookedOut(movements);
    assert.equal(result.has("v1"), false);
  });
});
