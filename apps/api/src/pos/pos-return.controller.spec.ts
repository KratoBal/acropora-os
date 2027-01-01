import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { CreatePosReturnDto } from "./dto/create-pos-return.dto.js";
import { PosReturnController } from "./pos-return.controller.js";

const permissionsFor = (method: (...args: never[]) => unknown) =>
  Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method);

// Balázs, 2026-12-23: who may sell may take back (card 0beddccf)
describe("PosReturnController", () => {
  it("reads with orders.view, records with orders.manage, as a sale", () => {
    const proto = PosReturnController.prototype;
    assert.deepEqual(
      [proto.forSale, proto.list, proto.create].map(permissionsFor),
      [
        [PERMISSIONS.ORDERS_VIEW],
        [PERMISSIONS.ORDERS_VIEW],
        [PERMISSIONS.ORDERS_MANAGE],
      ],
    );
  });

  it("shows the points that did not get back with orders.view, moves them with orders.manage", () => {
    const proto = PosReturnController.prototype;
    assert.deepEqual(
      [proto.loyaltyIssues, proto.retryLoyalty, proto.resolveLoyalty].map(
        permissionsFor,
      ),
      [
        [PERMISSIONS.ORDERS_VIEW],
        [PERMISSIONS.ORDERS_MANAGE],
        [PERMISSIONS.ORDERS_MANAGE],
      ],
    );
  });
});

describe("CreatePosReturnDto", () => {
  const body = (line: object = {}, over: object = {}) => ({
    key: "12345678-abcd",
    refundMethod: "CASH",
    lines: [{ lineId: "l-1", quantity: 1, restock: true, ...line }],
    ...over,
  });
  const valid = async (value: object) =>
    (await validate(plainToInstance(CreatePosReturnDto, value))).length === 0;

  it("takes a whole request, and asks for `restock` on every line", async () => {
    assert.equal(await valid(body()), true);
    assert.equal(
      await valid(body({ restock: false }, { note: "törött" })),
      true,
    );
    // a missing answer must not mean "back to the shelf"
    for (const restock of [undefined, null, "false", 0])
      assert.equal(await valid(body({ restock })), false, String(restock));
  });

  it("takes what the screen showed only as whole, not negative money and points", async () => {
    for (const shown of [
      undefined,
      { money: 0, points: 0 },
      { money: 1000, points: 30 },
    ])
      assert.equal(
        await valid(body({}, { shown })),
        true,
        JSON.stringify(shown),
      );
    for (const shown of [
      {},
      { money: 1000 },
      { points: 30 },
      { money: -1, points: 0 },
      { money: 0, points: -1 },
      { money: 0.5, points: 0 },
      { money: "1000", points: 0 },
      "1000",
    ])
      assert.equal(
        await valid(body({}, { shown })),
        false,
        JSON.stringify(shown),
      );
  });

  it("refuses a bad key, method, quantity, an empty list and a note that does not fit", async () => {
    for (const bad of [
      body({ quantity: 0 }),
      body({ quantity: -1 }),
      body({ quantity: 0.1234567 }),
      body({}, { key: "short" }),
      body({}, { refundMethod: "POINTS" }),
      body({}, { lines: [] }),
      body({}, { note: "x".repeat(501) }),
    ])
      assert.equal(await valid(bad), false, JSON.stringify(bad));
  });
});
