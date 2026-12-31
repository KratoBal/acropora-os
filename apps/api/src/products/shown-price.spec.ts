import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@acropora/database";

import { shownPrice, type ShownPriceVariant } from "./shown-price.js";

const now = new Date("2027-01-10T12:00:00.000Z");
const dec = (value: string) => new Prisma.Decimal(value);

const variant = (
  overrides: Partial<ShownPriceVariant> = {},
): ShownPriceVariant => ({
  sellingGrossPrice: dec("850"),
  sellingPriceCurrency: "HUF",
  sellingSaleGrossPrice: null,
  sellingSaleStartsAt: null,
  sellingSaleEndsAt: null,
  ...overrides,
});

const sale = (startsAt: string, endsAt: string, price = "700") => ({
  sellingSaleGrossPrice: dec(price),
  sellingSaleStartsAt: new Date(startsAt),
  sellingSaleEndsAt: new Date(endsAt),
});

// the frozen mirror: another price, and a sale that was running on the day of the takeover
const mirror = { grossPrice: dec("8.5"), saleGrossPrice: dec("5") };

/*
  WHAT TURNS IT RED: a taken-over product still showing the mirror's price or sale (the T7a defect); a UNAS-mastered
  product showing anything but its mirror; the frozen number passing as ours; an ended or not yet started own sale
  showing; a "sale" that is not lower struck through as a discount.
*/
describe("shownPrice", () => {
  it("taken over: the own price, and nothing of the frozen mirror, not even its sale", () => {
    assert.deepEqual(
      shownPrice({
        catalogAuthority: "ACROPORA",
        mirror,
        variant: variant(),
        now,
      }),
      { grossPrice: "850", saleGrossPrice: null, source: "own" },
    );
  });

  it("taken over: the own sale while it runs, beside the regular price", () => {
    assert.deepEqual(
      shownPrice({
        catalogAuthority: "ACROPORA",
        mirror,
        variant: variant(
          sale("2027-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z"),
        ),
        now,
      }),
      { grossPrice: "850", saleGrossPrice: "700", source: "own" },
    );
  });

  it("taken over: an own sale that ended or has not started does not show", () => {
    for (const window of [
      sale("2026-12-01T00:00:00.000Z", "2027-01-10T12:00:00.000Z"),
      sale("2027-01-10T12:00:00.001Z", "2027-02-01T00:00:00.000Z"),
    ])
      assert.deepEqual(
        shownPrice({
          catalogAuthority: "ACROPORA",
          mirror,
          variant: variant(window),
          now,
        }),
        { grossPrice: "850", saleGrossPrice: null, source: "own" },
      );
  });

  it("a running 'sale' that is not lower is the price the shop charges, not a discount", () => {
    assert.deepEqual(
      shownPrice({
        catalogAuthority: "ACROPORA",
        mirror,
        variant: variant(
          sale("2027-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z", "900"),
        ),
        now,
      }),
      { grossPrice: "900", saleGrossPrice: null, source: "own" },
    );
  });

  it("taken over with no own price: the mirror's number, named as frozen", () => {
    for (const none of [variant({ sellingGrossPrice: null }), undefined])
      assert.deepEqual(
        shownPrice({
          catalogAuthority: "ACROPORA",
          mirror,
          variant: none,
          now,
        }),
        { grossPrice: "8.5", saleGrossPrice: "5", source: "unas_frozen" },
      );
  });

  it("UNAS-mastered, or no authority set: the mirror, whatever stands on the variant", () => {
    for (const catalogAuthority of ["UNAS", null])
      assert.deepEqual(
        shownPrice({
          catalogAuthority,
          mirror,
          variant: variant(
            sale("2027-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z"),
          ),
          now,
        }),
        { grossPrice: "8.5", saleGrossPrice: "5", source: "unas" },
      );
  });

  it("no mirror: a purely local product's own price, or none", () => {
    assert.deepEqual(
      shownPrice({
        catalogAuthority: "ACROPORA",
        mirror: null,
        variant: variant(),
        now,
      }),
      { grossPrice: "850", saleGrossPrice: null, source: "own" },
    );
    assert.deepEqual(
      shownPrice({
        catalogAuthority: "ACROPORA",
        mirror: null,
        variant: undefined,
        now,
      }),
      { grossPrice: null, saleGrossPrice: null, source: "none" },
    );
  });
});
