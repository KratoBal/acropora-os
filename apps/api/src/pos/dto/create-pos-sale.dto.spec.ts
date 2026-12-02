import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { CreatePosSaleDto } from "./create-pos-sale.dto.js";

/*
  CASH_DESK (the "Kassza" button) is its own payment method next to CASH (the
  "Pénztárgép" button). What turns this red: the DTO refusing CASH_DESK (the
  button would answer 400), or accepting a value outside the enum.
  Only paymentMethod's own errors are read: the lines are not this spec's
  question.
*/
async function paymentMethodErrors(paymentMethod: unknown) {
  const errors = await validate(
    plainToInstance(CreatePosSaleDto, { paymentMethod, lines: [] }),
  );
  return errors
    .filter((error) => error.property === "paymentMethod")
    .flatMap((error) => Object.keys(error.constraints ?? {}));
}

describe("CreatePosSaleDto paymentMethod", () => {
  it("accepts every POS payment method, CASH_DESK included", async () => {
    for (const method of ["CASH", "CARD", "TRANSFER", "CASH_DESK"]) {
      assert.deepEqual(await paymentMethodErrors(method), [], method);
    }
  });

  it("refuses a value outside the enum", async () => {
    assert.deepEqual(await paymentMethodErrors("KASSZA"), ["isIn"]);
    assert.deepEqual(await paymentMethodErrors("cash_desk"), ["isIn"]);
  });
});

/*
  The points spent at the till (e295215d, 4th slice). What turns this red: a fractional or zero point count passing, a key that could
  carry anything into the ledger reference (the key is part of it), or a plain sale suddenly needing the field.
*/
async function redeemErrors(loyaltyRedeem: unknown) {
  const errors = await validate(
    plainToInstance(CreatePosSaleDto, {
      paymentMethod: "CASH",
      loyaltyRedeem,
      lines: [],
    }),
  );
  const own = errors.find((error) => error.property === "loyaltyRedeem");
  return (own?.children ?? []).flatMap((child) =>
    Object.keys(child.constraints ?? {}).map((c) => `${child.property}:${c}`),
  );
}

describe("CreatePosSaleDto loyaltyRedeem", () => {
  it("accepts whole points and a printable key, and is optional", async () => {
    assert.deepEqual(
      await redeemErrors({ points: 500, key: "kulcs-0001-aaaa" }),
      [],
    );
    assert.deepEqual(await redeemErrors(undefined), []);
  });

  it("refuses zero, fractional or negative points", async () => {
    for (const points of [0, 1.5, -10]) {
      assert.ok(
        (await redeemErrors({ points, key: "kulcs-0001-aaaa" })).some((e) =>
          e.startsWith("points:"),
        ),
        String(points),
      );
    }
  });

  it("refuses a key that is too short or carries characters outside letters, digits and hyphen", async () => {
    for (const key of [
      "rövid",
      "kulcs 0001 aaaa",
      "kulcs:0001:undo",
      "a".repeat(65),
    ]) {
      assert.deepEqual(
        await redeemErrors({ points: 500, key }),
        ["key:matches"],
        key,
      );
    }
  });
});
