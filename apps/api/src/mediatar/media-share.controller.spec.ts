import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { MediaShareController } from "./media-share.controller.js";
import { MediaShareCreateDto, MediaShareListQueryDto } from "./mediatar.dto.js";

const ID = "00000000-0000-4000-8000-000000000001";

describe("MediaShareController: every route needs the narrow right", () => {
  it("list, create and revoke all carry mediatar.view AND mediatar.share (the address is the secret, so even the list), and nothing else is exposed", () => {
    const proto = MediaShareController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routes = Object.getOwnPropertyNames(proto).filter(
      (n) => n !== "constructor",
    );
    assert.deepEqual(routes.sort(), ["create", "list", "revoke"]);
    for (const name of routes)
      assert.deepEqual(
        Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[name] as object),
        [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE],
        name,
      );
  });
});

describe("MediaShareCreateDto: the form is bounded before it reaches the service", () => {
  const props = async (q: Record<string, unknown>) =>
    (await validate(plainToInstance(MediaShareCreateDto, q)))
      .map((e) => e.property)
      .sort();

  it("accepts a normal body, with the expiry as the number a JSON body carries", async () => {
    assert.deepEqual(await props({ assetIds: [ID] }), []);
    assert.deepEqual(
      await props({
        assetIds: [ID],
        expiresInDays: 30,
        password: "abcd",
        allowDownload: false,
        description: "x",
      }),
      [],
    );
  });

  it("an album id instead of pictures is valid; a bad album id is not; the kind of a list is ASSETS or ALBUM", async () => {
    assert.deepEqual(await props({ albumId: ID }), []);
    assert.deepEqual(await props({ albumId: "x" }), ["albumId"]);
    assert.deepEqual(
      await props({ albumId: ID, acknowledgeLiveAlbum: true }),
      [],
    );
    assert.deepEqual(
      await props({ albumId: ID, acknowledgeLiveAlbum: "yes" }),
      ["acknowledgeLiveAlbum"],
    );
    const q = async (v: Record<string, unknown>) =>
      (await validate(plainToInstance(MediaShareListQueryDto, v))).map(
        (e) => e.property,
      );
    assert.deepEqual(await q({ kind: "ALBUM" }), []);
    assert.deepEqual(await q({ kind: "ASSETS", assetId: ID }), []);
    assert.deepEqual(await q({ kind: "OTHER" }), ["kind"]);
  });

  it("refuses no pictures, 51 pictures, a picture id that is not a UUID, an expiry of 0 or 31 or a fraction, a short or long password, a text download switch and a long description", async () => {
    assert.deepEqual(await props({ assetIds: [] }), ["assetIds"]);
    assert.deepEqual(
      await props({ assetIds: Array.from({ length: 51 }, () => ID) }),
      ["assetIds"],
    );
    assert.deepEqual(await props({ assetIds: ["x"] }), ["assetIds"]);
    // neither pictures nor an album passes the DTO (both are optional there): the service refuses it, with its own test
    assert.deepEqual(await props({}), []);
    for (const days of [0, 31, 7.5])
      assert.deepEqual(
        await props({ assetIds: [ID], expiresInDays: days }),
        ["expiresInDays"],
        String(days),
      );
    assert.deepEqual(await props({ assetIds: [ID], password: "abc" }), [
      "password",
    ]);
    assert.deepEqual(
      await props({ assetIds: [ID], password: "x".repeat(101) }),
      ["password"],
    );
    assert.deepEqual(await props({ assetIds: [ID], allowDownload: "yes" }), [
      "allowDownload",
    ]);
    assert.deepEqual(
      await props({ assetIds: [ID], description: "x".repeat(201) }),
      ["description"],
    );
  });

  it("the list query takes a picture id, or none", async () => {
    const q = async (v: Record<string, unknown>) =>
      (await validate(plainToInstance(MediaShareListQueryDto, v))).map(
        (e) => e.property,
      );
    assert.deepEqual(await q({}), []);
    assert.deepEqual(await q({ assetId: ID }), []);
    assert.deepEqual(await q({ assetId: "x" }), ["assetId"]);
  });
});
