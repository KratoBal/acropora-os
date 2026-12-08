import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import {
  MediaTagRepository,
  type TagExpressionKeys,
} from "../tags/media-tag.repository.js";
import { MediaErasedRegistry } from "./media-erased.registry.js";

/*
  AN ERASED PICTURE IN THE TAG TABLE'S SEARCHES (os-mediatar-eltunt-kepek PR 3a). What turns this red: an erased picture counted or on a
  page of a tag search, with or without an album or a collection's hand lists (put in by hand included); an erased picture asked for its
  facts; the registry not reading the table.

  Every search is narrowed to this test's own pictures (`within`), so other rows of a shared database do not count.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "Erased pictures, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const run = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const repo = new MediaTagRepository();
    const asset = (n: string) => `0000${run}-0000-4000-8000-0000000006${n}`;
    const A = asset("0a");
    const B = asset("0b");
    const C = asset("0c");
    const ASSETS = [A, B, C];
    const AKVARIUM: TagExpressionKeys = {
      match: "all",
      terms: [{ kind: "SCENE", keys: ["AKVARIUM"] }],
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const assetId of [A, B])
        await prisma.mediaAssetTag.create({
          data: { assetId, kind: "SCENE", key: "AKVARIUM", source: "HUMAN" },
        });
      await prisma.mediaAssetErased.create({
        data: { assetId: B, reference: `T-${run}`, erasedAt: new Date() },
      });
    });

    after(async () => {
      const where = { assetId: { in: ASSETS } };
      await prisma.mediaAssetTag.deleteMany({ where });
      await prisma.mediaAssetErased.deleteMany({ where });
      nincsMaradek([
        {
          nev: "MediaAssetTag (a teszt képei)",
          darab: await prisma.mediaAssetTag.count({ where }),
        },
        {
          nev: "MediaAssetErased (a teszt képei)",
          darab: await prisma.mediaAssetErased.count({ where }),
        },
      ]);
    });

    it("a tag search leaves the erased picture out of the count and the page, an album's scope too", async () => {
      const found = await repo.assetIdsMatching(AKVARIUM, 1, 50, {
        within: ASSETS,
      });
      assert.deepEqual([found.ids, found.total], [[A], 1]);
    });

    it("a collection's hand lists cannot bring it back: put in by hand, it stays out", async () => {
      const found = await repo.assetIdsMatching(AKVARIUM, 1, 50, {
        within: ASSETS,
        alsoInclude: [B, C],
      });
      assert.deepEqual(
        [[...found.ids].sort(), found.total],
        [[A, C].sort(), 2],
      );
    });

    it("an erased picture is not asked for its facts", async () => {
      const ids = await repo.assetIdsWithoutFacts(AKVARIUM, 50, {
        within: ASSETS,
      });
      assert.deepEqual(ids, [A]);
    });

    it("the registry reads the table", async () => {
      const ids = await new MediaErasedRegistry().ids();
      assert.ok(ids.has(B));
      assert.ok(!ids.has(A));
    });
  },
);
