import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { CreatePosInternalUseDto } from "./create-pos-internal-use.dto.js";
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

/*
  The request's own key (53db2255). What turns this red: a till page from before the key refused, or a key the unique column should not get
  (an empty one would make every such sale the same request).
*/
describe("the request key of a sale and of an internal use", () => {
  const keyErrors = async (
    dto: typeof CreatePosSaleDto | typeof CreatePosInternalUseDto,
    body: object,
  ) =>
    (await validate(plainToInstance(dto as typeof CreatePosSaleDto, body)))
      .filter((error) => error.property === "key")
      .flatMap((error) => Object.keys(error.constraints ?? {}));

  for (const dto of [CreatePosSaleDto, CreatePosInternalUseDto])
    it(`${dto.name}: optional, and only a printable one of 8 to 64 characters`, async () => {
      assert.deepEqual(await keyErrors(dto, {}), []);
      assert.deepEqual(
        await keyErrors(dto, {
          key: "eladas-0f4c1f1e-7d53-4c39-9a5e-0c8e3a1d2b4f",
        }),
        [],
      );
      for (const key of ["", "rövid", "kulcs 0001 aaaa", "a".repeat(65)])
        assert.deepEqual(await keyErrors(dto, { key }), ["matches"], key);
    });
});

// WHAT TURNS THIS RED: a barcode scanned into the quantity is recorded as a sale or an internal use of that many pieces
describe("the quantity of a till line", () => {
  const messages = async (dto: new () => object, quantity: number) =>
    JSON.stringify(
      await validate(
        plainToInstance(dto, {
          paymentMethod: "CASH",
          lines: [{ variantId: "v1", quantity, unitGross: 100 }],
        }),
      ),
    );
  it("is never a barcode", async () => {
    for (const dto of [CreatePosSaleDto, CreatePosInternalUseDto]) {
      assert.match(await messages(dto, 4260119450486), /Nem vonalkód került/);
      assert.doesNotMatch(await messages(dto, 99_999), /Nem vonalkód került/);
    }
  });
});
