import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  ownPrice,
  ownStock,
  type OwnOfferVariant,
} from "./ai-product-search.own-offer.js";

const now = new Date("2027-01-10T12:00:00.000Z");
const dec = (value: string | number) => new Prisma.Decimal(value);

const variant = (
  overrides: Partial<OwnOfferVariant> = {},
): OwnOfferVariant => ({
  sellingGrossPrice: dec("12700"),
  sellingPriceCurrency: "HUF",
  sellingSaleGrossPrice: null,
  sellingSaleStartsAt: null,
  sellingSaleEndsAt: null,
  vatRate: dec("27"),
  stockItems: [],
  inventoryCountLines: [{ id: "line-1" }],
  ...overrides,
});
const stock = (onHand: string | number, reserved: string | number = 0) => ({
  stockItems: [{ onHand: dec(onHand), reserved: dec(reserved) }],
});

/*
  WHAT A CUSTOMER MAY BE TOLD (T7a, card ec5ba51e). WHAT TURNS IT RED: one variant's price said for all; a missing own
  price filled from anywhere; a running own sale left out; "we do not know" said as zero; one variant's shortage hiding
  another one's stock.
*/
describe("ownPrice", () => {
  it("the own price, its net by the variant's VAT, true at the moment of the answer", () => {
    assert.deepEqual(ownPrice([variant(), variant()], now), {
      net: 10000,
      gross: 12700,
      currency: "HUF",
      source: "acropora",
      at: "2027-01-10T12:00:00.000Z",
    });
  });

  it("the running own sale is the price, an ended one is not", () => {
    const sale = (endsAt: string) =>
      variant({
        sellingSaleGrossPrice: dec("6350"),
        sellingSaleStartsAt: new Date("2027-01-01T00:00:00.000Z"),
        sellingSaleEndsAt: new Date(endsAt),
      });
    assert.equal(ownPrice([sale("2027-02-01T00:00:00Z")], now)?.gross, 6350);
    assert.equal(ownPrice([sale("2027-02-01T00:00:00Z")], now)?.net, 5000);
    assert.equal(ownPrice([sale("2027-01-10T12:00:00Z")], now)?.gross, 12700);
  });

  it("null when a variant differs, has no price, is free, or there is none", () => {
    const cases: OwnOfferVariant[][] = [
      [],
      [variant({ sellingGrossPrice: null, sellingPriceCurrency: null })],
      [variant({ sellingGrossPrice: dec(0) })],
      [variant(), variant({ sellingGrossPrice: dec("12900") })],
      [variant(), variant({ sellingPriceCurrency: "EUR" })],
      [
        variant(),
        variant({ sellingGrossPrice: null, sellingPriceCurrency: null }),
      ],
    ];
    for (const variants of cases) assert.equal(ownPrice(variants, now), null);
  });

  it("a missing or differing VAT rate takes only the net away", () => {
    for (const other of [null, dec("5")]) {
      for (const variants of [
        [variant(), variant({ vatRate: other })],
        [variant({ vatRate: other }), variant()],
      ]) {
        const price = ownPrice(variants, now);
        assert.equal(price?.gross, 12700);
        assert.equal(price?.net, null);
      }
    }
    assert.equal(ownPrice([variant({ vatRate: null })], now)?.net, null);
  });
});

describe("ownStock", () => {
  const product = { stockTracked: true, isPackage: false };
  const quantity = (...variants: OwnOfferVariant[]) =>
    ownStock(product, variants, now)?.quantity ?? null;

  it("what the shop may sell: reservations off, fractions down", () => {
    assert.deepEqual(ownStock(product, [variant(stock(7, 2))], now), {
      quantity: 5,
      source: "acropora",
      at: "2027-01-10T12:00:00.000Z",
    });
    assert.equal(quantity(variant(stock("2.7"))), 2);
  });

  it("below zero counts as zero PER VARIANT, not on the sum", () => {
    assert.equal(quantity(variant(stock(-3)), variant(stock(2))), 2);
    assert.equal(quantity(variant(stock(1, 4))), 0);
  });

  it("no stock row is 'we do not know': null alone and beside a zero, but a positive sum stands", () => {
    assert.equal(quantity(), null);
    assert.equal(quantity(variant()), null);
    assert.equal(quantity(variant(), variant(stock(0))), null);
    assert.equal(quantity(variant(), variant(stock(3))), 3);
    assert.equal(quantity(variant(stock(0)), variant(stock(0))), 0);
  });

  it("a zero no stocktake has counted is 'we do not know'; a positive number stands uncounted", () => {
    const uncounted = { inventoryCountLines: [] };
    assert.equal(quantity(variant({ ...stock(0), ...uncounted })), null);
    assert.equal(quantity(variant({ ...stock(-2), ...uncounted })), null);
    assert.equal(
      quantity(variant(stock(0)), variant({ ...stock(0), ...uncounted })),
      null,
    );
    assert.equal(quantity(variant({ ...stock(4), ...uncounted })), 4);
  });

  it("a package and a product without stock tracking have no stock to say", () => {
    const variants = [variant(stock(5))];
    assert.equal(
      ownStock({ ...product, isPackage: true }, variants, now),
      null,
    );
    assert.equal(
      ownStock({ ...product, stockTracked: false }, variants, now),
      null,
    );
  });
});
