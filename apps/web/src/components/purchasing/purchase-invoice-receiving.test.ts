import { describe, expect, it } from "vitest";

import {
  scannedCode,
  unitDiffers,
  unlinkedLineCount,
} from "./purchase-invoice-receiving";

describe("receiving rules", () => {
  it.each([
    ["4006381333931", "4006381333931"],
    ["  ABC-1234  ", "ABC-1234"],
    ["4öö6381333931", "4006381333931"],
    ["töltet 500", null],
    ["Reef Salt", null],
    ["só", null],
    ["12345", null],
  ])("reads %s as the code %s", (typed, code) => {
    expect(scannedCode(typed)).toBe(code);
  });

  const line = {
    variantId: "v",
    createLocalProduct: null,
    actualQuantity: 2,
    unit: "db",
    productUnit: "db",
  };

  // What must fail: every German invoice warning because "Stk" is not spelled "db".
  it("takes the names of a piece for the same unit", () => {
    for (const documentUnit of ["Stk", "Stk.", "pcs", "Darab", "DB"])
      expect(unitDiffers({ ...line, documentUnit })).toBe(false);
    expect(unitDiffers({ ...line, documentUnit: "karton" })).toBe(true);
    expect(unitDiffers({ ...line, unit: "csomag" })).toBe(true);
  });

  it("has nothing to compare without a linked product or a known unit", () => {
    const carton = { ...line, documentUnit: "karton" };
    expect(unitDiffers({ ...carton, variantId: null })).toBe(false);
    expect(unitDiffers({ ...carton, createLocalProduct: {} })).toBe(false);
    expect(unitDiffers({ ...carton, productUnit: undefined })).toBe(false);
  });

  // What must fail: a carton passing in silence because the search did not find the linked product.
  it("trusts an unreadable product unit for pieces only", () => {
    const unread = { ...line, productUnit: "" };
    expect(unitDiffers({ ...unread, documentUnit: "karton" })).toBe(true);
    expect(unitDiffers({ ...unread, documentUnit: "Stk" })).toBe(false);
  });

  it("counts the goods lines with no product, not the charges", () => {
    expect(
      unlinkedLineCount([
        { variantId: null, createLocalProduct: null },
        { variantId: null, createLocalProduct: null, isCharge: true },
        { variantId: "v", createLocalProduct: null },
        { variantId: null, createLocalProduct: {} },
      ]),
    ).toBe(1);
  });
});
