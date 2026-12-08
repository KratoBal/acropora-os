import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { MediaErasureRequestDto } from "./media-erasure.dto.js";

/*
  THE ERASURE REQUEST'S SHAPE (os-mediatar-eltunt-kepek PR 3b, barracuda 69045). What turns this red: a name passing as the reference
  (a space, an accent, too long); a request with no picture, more than fifty, or an id that is not a library id.
*/
const ID = "00000000-0000-4000-8000-0000000000c1";
const errors = async (body: unknown) =>
  (await validate(plainToInstance(MediaErasureRequestDto, body))).map(
    (e) => e.property,
  );

describe("an erasure request's shape", () => {
  it("a short reference and library ids pass", async () => {
    assert.deepEqual(
      await errors({ assetIds: [ID], reference: "LEVEL-2026/12.08_a" }),
      [],
    );
  });

  it("a reference that could carry a name is refused", async () => {
    for (const reference of [
      "Kovács Béla",
      "Kovacs Bela",
      "kovács",
      "x".repeat(41),
      "",
    ])
      assert.deepEqual(
        await errors({ assetIds: [ID], reference }),
        ["reference"],
        reference,
      );
  });

  it("no picture, more than fifty, or an id that is not a library id is refused", async () => {
    for (const assetIds of [
      [],
      Array.from({ length: 51 }, () => ID),
      ["not-an-id"],
    ])
      assert.deepEqual(
        await errors({ assetIds, reference: "T-1" }),
        ["assetIds"],
        JSON.stringify(assetIds).slice(0, 40),
      );
  });
});
