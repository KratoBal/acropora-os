import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { SetProductOrderLimitsDto } from "./set-product-order-limits.dto.js";

/*
  AZ OS SAJAT RENDELESI KORLATANAK TORZSE (acrobot 77810). MI PIROSITJA: egy kihagyott mezo atmegy (a "valtozatlan" egy olyan uton, ami a vevo
  legkisebb vasarlasat donti el); a nulla vagy a negativ atmegy; a null (a korlat torlese) elbukik; hat tizedesnel tobb atmegy.
*/
const errorsOf = async (plain: Record<string, unknown>) =>
  (await validate(plainToInstance(SetProductOrderLimitsDto, plain)))
    .map((e) => e.property)
    .sort();

describe("SetProductOrderLimitsDto", () => {
  it("takes two positive numbers, and null for either (the limit cleared)", async () => {
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: 1, orderQuantityStep: 1 }),
      [],
    );
    assert.deepEqual(
      await errorsOf({
        minimumOrderQuantity: 0.25,
        orderQuantityStep: 0.000001,
      }),
      [],
    );
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: null, orderQuantityStep: null }),
      [],
    );
  });

  it("refuses a missing field, zero, a negative number, a string and more than six decimals", async () => {
    assert.deepEqual(await errorsOf({ minimumOrderQuantity: 1 }), [
      "orderQuantityStep",
    ]);
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: 0, orderQuantityStep: -1 }),
      ["minimumOrderQuantity", "orderQuantityStep"],
    );
    assert.deepEqual(
      await errorsOf({
        minimumOrderQuantity: "1",
        orderQuantityStep: 1.0000001,
      }),
      ["minimumOrderQuantity", "orderQuantityStep"],
    );
  });
});
