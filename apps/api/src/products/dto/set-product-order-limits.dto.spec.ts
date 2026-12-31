import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { SetProductOrderLimitsDto } from "./set-product-order-limits.dto.js";

/*
  AZ OS SAJAT RENDELESI KORLATANAK TORZSE (acrobot 77810, barracuda a #3633-on). MI PIROSITJA: egy kihagyott mezo atmegy (a "valtozatlan" egy
  olyan uton, ami a vevo legkisebb vasarlasat donti el); nulla, negativ vagy TORT ertek atmegy (a kirakat csak egesz, >= 1 erteket alkalmaz, minden
  mast csendben 1-re ejt: a mentes sikeres lenne, a boltban nem hatna); a null (a korlat torlese) elbukik.
*/
const errorsOf = async (plain: Record<string, unknown>) =>
  (await validate(plainToInstance(SetProductOrderLimitsDto, plain)))
    .map((e) => e.property)
    .sort();

describe("SetProductOrderLimitsDto", () => {
  it("takes whole numbers from 1, and null for either (the limit cleared)", async () => {
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: 1, orderQuantityStep: 1 }),
      [],
    );
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: 10, orderQuantityStep: 10 }),
      [],
    );
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: null, orderQuantityStep: null }),
      [],
    );
  });

  it("refuses a fraction the shop would drop to 1 (0.25, 2.5), zero, a negative number, a string and a missing field", async () => {
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: 0.25, orderQuantityStep: 2.5 }),
      ["minimumOrderQuantity", "orderQuantityStep"],
    );
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: 0, orderQuantityStep: -1 }),
      ["minimumOrderQuantity", "orderQuantityStep"],
    );
    assert.deepEqual(
      await errorsOf({ minimumOrderQuantity: "1", orderQuantityStep: 1 }),
      ["minimumOrderQuantity"],
    );
    assert.deepEqual(await errorsOf({ minimumOrderQuantity: 1 }), [
      "orderQuantityStep",
    ]);
  });
});
