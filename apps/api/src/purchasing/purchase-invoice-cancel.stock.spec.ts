import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  judgeCancelStock,
  negativeStockLogNote,
  negativeStockSentence,
  type NegativeStockItem,
} from "./purchase-invoice-cancel.stock.js";

/*
  WHAT A CANCEL DOES TO ONE PRODUCT'S STOCK (2026-12-10, Luca's half-recorded invoice). What turns this red: a product below what arrived (and held by nobody else) refused for good,
  as it was, instead of asking for the yes; the yes passing stock ANOTHER project holds (it would break their hold); the old foreign-hold sentences changing; a stock that is exactly
  what arrived, or more, asked about; a product with no stock row not read as 0 (the old reading); the sentence not naming the product, the number it has now and the number it would be.
*/
const D = (value: number | string) => new Prisma.Decimal(value);
const input = (over: Partial<Parameters<typeof judgeCancelStock>[0]> = {}) => ({
  name: "Two Little Fishies Sea Veggies Green Seaweed - 30 g",
  sku: "TLF-SVG-30",
  onHand: D(6),
  others: D(0),
  arrived: D(15),
  ...over,
});

describe("judgeCancelStock", () => {
  it("the stock is there and nobody else holds any: ok (the positive control: the old path is unchanged)", () => {
    assert.deepEqual(judgeCancelStock(input({ onHand: D(20) })), {
      kind: "ok",
    });
    // exactly what arrived is enough
    assert.deepEqual(judgeCancelStock(input({ onHand: D(15) })), {
      kind: "ok",
    });
  });

  it("below what arrived and nobody else holds any: negative, with the numbers (Luca's case: 6 on hand, 15 arrived, -9)", () => {
    assert.deepEqual(judgeCancelStock(input()), {
      kind: "negative",
      item: {
        name: "Two Little Fishies Sea Veggies Green Seaweed - 30 g",
        sku: "TLF-SVG-30",
        onHand: "6",
        arrived: "15",
        resulting: "-9",
      },
    });
  });

  it("one short of what arrived is already negative (the boundary)", () => {
    const verdict = judgeCancelStock(input({ onHand: D(14) }));
    assert.equal(verdict.kind, "negative");
    assert.equal(
      verdict.kind === "negative" ? verdict.item.resulting : null,
      "-1",
    );
  });

  it("a product with no stock row is read as 0 on hand, as the old check read it", () => {
    const verdict = judgeCancelStock(input({ onHand: D(0) }));
    assert.equal(verdict.kind, "negative");
    assert.equal(
      verdict.kind === "negative" ? verdict.item.resulting : null,
      "-15",
    );
  });

  it("another project holds part of it and the stock is below what arrived: refused with the old sentence, whatever the yes", () => {
    const verdict = judgeCancelStock(input({ onHand: D(3), others: D(2) }));
    assert.equal(verdict.kind, "refuse");
    assert.match(
      verdict.kind === "refuse" ? verdict.message : "",
      /készlete már kevesebb, mint amennyi ezzel a számlával érkezett \(15\), ezért a számla nem sztornózható\./,
    );
  });

  it("the stock is enough but another project holds part of it: refused with the old foreign-hold sentence", () => {
    const verdict = judgeCancelStock(
      input({ onHand: D(16), others: D(7), arrived: D(15) }),
    );
    assert.equal(verdict.kind, "refuse");
    assert.match(
      verdict.kind === "refuse" ? verdict.message : "",
      /készletéből 7 darabot más foglalás köt le, így csak 9 vehető ki a beérkezett 15 helyett/,
    );
  });
});

describe("the sentence and the log note", () => {
  const item = (n: number): NegativeStockItem => ({
    name: `Termék ${n}`,
    sku: `SKU-${n}`,
    onHand: "6",
    arrived: "15",
    resulting: "-9",
  });

  it("names the product, its code, the number it has now, what arrived and what the stock would be", () => {
    const text = negativeStockSentence([item(1)]);
    assert.match(text, /Termék 1 \(SKU-1\)/);
    assert.match(text, /készlete már kevesebb/);
    assert.match(text, /érkezett \(15\)/);
    assert.match(text, /most 6, a sztornó után -9 lenne/);
    assert.match(text, /megerősítéssel a sztornó így is elvégezhető/);
  });

  it("lists six products and counts the rest", () => {
    const text = negativeStockSentence(
      Array.from({ length: 9 }, (_, i) => item(i + 1)),
    );
    assert.match(text, /Termék 6 \(SKU-6\)/);
    assert.doesNotMatch(text, /Termék 7/);
    assert.match(text, /és még 3 termék/);
  });

  it("the log note carries every code with where it stood and where it went", () => {
    assert.equal(
      negativeStockLogNote([item(1), item(2)]),
      "[negatív készlet megerősítve: SKU-1 6 -> -9, SKU-2 6 -> -9]",
    );
  });
});
