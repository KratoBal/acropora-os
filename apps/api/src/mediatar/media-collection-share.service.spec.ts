import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException } from "@nestjs/common";
import {
  MEDIA_SHARE_MAX_ASSETS,
  type MediaCollectionShareInput,
  type MediaShareLinkView,
} from "@acropora/types";

import type { MediaCollectionService } from "./media-collection.service.js";
import { MediaCollectionShareService } from "./media-collection-share.service.js";
import type { MediaShareService } from "./media-share.service.js";

/*
  SHARING A COLLECTION (card 93949ded), with fakes. What turns this red: an empty or an over-large collection reaching the share service;
  the member ids asked WITHOUT the +1 that tells "too large" from "exactly 50"; the pictures, the collection's id or its name not handed to
  the one picture-link code; the sender's expiry, password or description lost on the way.
*/
const ids = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  );

function build(
  total: number,
  listed: string[] = ids(Math.min(total, MEDIA_SHARE_MAX_ASSETS + 1)),
) {
  const calls: Array<[string, unknown]> = [];
  const collections = {
    memberIds: async (id: string, limit: number) => {
      calls.push(["memberIds", { id, limit }]);
      return { id, name: "Doktorhalak", ids: listed.slice(0, limit), total };
    },
  } as unknown as MediaCollectionService;
  const shares = {
    createFromCollection: async (...args: unknown[]) => {
      calls.push(["createFromCollection", args]);
      return { id: "s1" } as MediaShareLinkView;
    },
  } as unknown as MediaShareService;
  return {
    calls,
    service: new MediaCollectionShareService(collections, shares),
  };
}
const code = (e: unknown) =>
  (e as BadRequestException).getResponse() as {
    code?: string;
    message?: string;
  };

describe("MediaCollectionShareService", () => {
  it("hands the collection's id, its name, its pictures and the sender's fields to the one picture-link code, asking for one more than the limit", async () => {
    const { service, calls } = build(3);
    const input: MediaCollectionShareInput = {
      expiresInDays: 5,
      password: "titok-szo",
      description: "Doktorhalak a partnernek",
    };
    await service.share("c1", input, "u1");
    assert.deepEqual(calls[0], [
      "memberIds",
      { id: "c1", limit: MEDIA_SHARE_MAX_ASSETS + 1 },
    ]);
    assert.deepEqual(calls[1]![1], [
      { id: "c1", name: "Doktorhalak" },
      ids(3),
      input,
      "u1",
    ]);
  });

  it("exactly 50 pictures is a link; 51 is 400 collection_too_large and says the number, and the share service is not asked", async () => {
    const fifty = build(MEDIA_SHARE_MAX_ASSETS);
    await fifty.service.share("c1", {}, "u1");
    assert.equal(fifty.calls.at(-1)![0], "createFromCollection");
    const over = build(MEDIA_SHARE_MAX_ASSETS + 1);
    await assert.rejects(over.service.share("c1", {}, "u1"), (e) => {
      assert.equal(code(e).code, "collection_too_large");
      assert.match(code(e).message!, /51 pictures/);
      return true;
    });
    assert.ok(!over.calls.some(([n]) => n === "createFromCollection"));
    const huge = build(2000, ids(51));
    await assert.rejects(
      huge.service.share("c1", {}, "u1"),
      (e) => code(e).code === "collection_too_large",
    );
  });

  it("an empty collection is 400 collection_empty and the share service is not asked", async () => {
    const { service, calls } = build(0, []);
    await assert.rejects(
      service.share("c1", {}, "u1"),
      (e) => code(e).code === "collection_empty",
    );
    assert.ok(!calls.some(([n]) => n === "createFromCollection"));
  });
});
