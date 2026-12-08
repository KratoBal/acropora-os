import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { MISSING_RETRY_MS } from "../mediatar.service.js";
import {
  MediaTagRepository,
  type TagExpressionKeys,
} from "./media-tag.repository.js";

/*
  THE PICTURES THE LIBRARY DID NOT HAVE, ON THE DATABASE (task os-mediatar-eltunt-kepek). What turns this red: a first sighting not
  written, or a second one not counted or moving the first moment; a picture seen missing within the window still counted or still
  on the page; one seen missing before the window still left out; the count and the page disagreeing; a picture shown again not
  cleared; the search leaving out a missing picture when it was not asked to.

  Every search is narrowed to this test's own pictures (`within`), so other rows of a shared database do not count.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "Media assets the library did not have, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const run = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const repo = new MediaTagRepository();
    const asset = (n: string) => `0000${run}-0000-4000-8000-0000000003${n}`;
    const A = asset("0a");
    const B = asset("0b");
    const C = asset("0c");
    const ASSETS = [A, B, C];
    const AKVARIUM: TagExpressionKeys = {
      match: "all",
      terms: [{ kind: "SCENE", keys: ["AKVARIUM"] }],
    };
    const TEN_MINUTES = 10 * 60_000;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const assetId of ASSETS)
        await prisma.mediaAssetTag.create({
          data: { assetId, kind: "SCENE", key: "AKVARIUM", source: "HUMAN" },
        });
    });

    after(async () => {
      await prisma.mediaAssetTag.deleteMany({
        where: { assetId: { in: ASSETS } },
      });
      await prisma.mediaAssetMissing.deleteMany({
        where: { assetId: { in: ASSETS } },
      });
      nincsMaradek([
        {
          nev: "MediaAssetTag (a teszt képei)",
          darab: await prisma.mediaAssetTag.count({
            where: { assetId: { in: ASSETS } },
          }),
        },
        {
          nev: "MediaAssetMissing (a teszt képei)",
          darab: await prisma.mediaAssetMissing.count({
            where: { assetId: { in: ASSETS } },
          }),
        },
      ]);
    });

    const search = async (skip: boolean, size = 50) => {
      const found = await repo.assetIdsMatching(AKVARIUM, 1, size, {
        within: ASSETS,
        ...(skip ? { skipMissingFor: MISSING_RETRY_MS } : {}),
      });
      return { ids: [...found.ids].sort(), total: found.total };
    };
    const seenAgo = (assetId: string, ms: number) =>
      prisma.mediaAssetMissing.update({
        where: { assetId },
        data: { lastSeenAt: new Date(Date.now() - ms) },
      });

    it("a first sighting is one, a second counts on and moves only the latest moment", async () => {
      await repo.recordMissing([B]);
      const first = await prisma.mediaAssetMissing.findUniqueOrThrow({
        where: { assetId: B },
      });
      assert.equal(first.seenCount, 1);
      assert.equal(
        first.firstSeenAt.getTime(),
        first.lastSeenAt.getTime(),
        "the first sighting is both moments",
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
      await repo.recordMissing([B, B]);
      const second = await prisma.mediaAssetMissing.findUniqueOrThrow({
        where: { assetId: B },
      });
      assert.equal(second.seenCount, 2, "one more, an id twice in a call once");
      assert.equal(second.firstSeenAt.getTime(), first.firstSeenAt.getTime());
      assert.ok(second.lastSeenAt > first.lastSeenAt);
    });

    it("a picture seen missing within the window is out of the count and the page alike; without the option it is in", async () => {
      assert.deepEqual(await search(true), {
        ids: [A, C].sort(),
        total: 2,
      });
      assert.deepEqual(await search(false), {
        ids: [A, B, C].sort(),
        total: 3,
      });
      const paged = await repo.assetIdsMatching(AKVARIUM, 2, 1, {
        within: ASSETS,
        skipMissingFor: MISSING_RETRY_MS,
      });
      assert.equal(paged.total, 2);
      assert.equal(paged.ids.length, 1);
      assert.notEqual(paged.ids[0], B, "the second page does not bring it");
    });

    // ten minutes either side: a comparison that took the column in the session's zone (an hour or two off in Budapest) turns it red
    it("the window: ten minutes inside it still left out, ten minutes past it asked again", async () => {
      await seenAgo(B, MISSING_RETRY_MS - TEN_MINUTES);
      assert.equal((await search(true)).total, 2, "ten minutes inside");
      await seenAgo(B, MISSING_RETRY_MS + TEN_MINUTES);
      assert.deepEqual(await search(true), {
        ids: [A, B, C].sort(),
        total: 3,
      });
    });

    it("a picture shown again is cleared, and an id never missing is no trouble", async () => {
      await repo.recordMissing([B]);
      assert.equal((await search(true)).total, 2);
      await repo.clearMissing([B, A]);
      assert.equal(
        await prisma.mediaAssetMissing.count({ where: { assetId: B } }),
        0,
      );
      assert.equal((await search(true)).total, 3);
    });
  },
);
