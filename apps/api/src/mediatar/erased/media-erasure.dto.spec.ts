import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import {
  MediaErasurePreviewDto,
  MediaErasureRequestDto,
} from "./media-erasure.dto.js";

/*
  THE ERASURE REQUEST'S SHAPE (os-mediatar-eltunt-kepek PR 3b, barracuda 69045). What turns this red: a name passing as the reference
  (a space, an accent, too long); a request with no picture, more than fifty, or an id that is not a library id; a request without the preview's hash (card e3c2977b).
*/
const ID = "00000000-0000-4000-8000-0000000000c1";
const HASH = "a".repeat(64);
const errors = async (body: unknown) =>
  (await validate(plainToInstance(MediaErasureRequestDto, body))).map(
    (e) => e.property,
  );

describe("an erasure request's shape", () => {
  it("a short reference and library ids pass", async () => {
    assert.deepEqual(
      await errors({
        assetIds: [ID],
        reference: "LEVEL-2026/12.08",
        confirmHash: HASH,
      }),
      [],
    );
  });

  it("a reference that could carry a name is refused", async () => {
    for (const reference of [
      "Kovács Béla",
      "Kovacs Bela",
      // a name without accents and spaces passed the earlier pattern (card 20c3dbe9)
      "Kovacs.Janos",
      "kovacs-janos",
      "kovács",
      "x".repeat(41),
      "",
    ])
      assert.deepEqual(
        await errors({ assetIds: [ID], reference, confirmHash: HASH }),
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
        await errors({ assetIds, reference: "T-1", confirmHash: HASH }),
        ["assetIds"],
        JSON.stringify(assetIds).slice(0, 40),
      );
  });
});

describe("the preview's hash on the request (card e3c2977b)", () => {
  it("a request without it, or with something that is not a preview hash, is refused", async () => {
    for (const confirmHash of [
      undefined,
      "",
      "A".repeat(64),
      "a".repeat(63),
      "g".repeat(64),
    ])
      assert.deepEqual(
        await errors({ assetIds: [ID], reference: "T-1", confirmHash }),
        ["confirmHash"],
        String(confirmHash),
      );
  });

  it("the preview takes the ids alone, with the same limits", async () => {
    const preview = async (body: unknown) =>
      (await validate(plainToInstance(MediaErasurePreviewDto, body))).map(
        (e) => e.property,
      );
    assert.deepEqual(await preview({ assetIds: [ID] }), []);
    for (const assetIds of [
      [],
      Array.from({ length: 51 }, () => ID),
      ["not-an-id"],
    ])
      assert.deepEqual(await preview({ assetIds }), ["assetIds"]);
  });
});
