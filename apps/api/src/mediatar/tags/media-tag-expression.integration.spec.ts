import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import { mediaTaxonWithDescendants } from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import {
  MediaTagRepository,
  type TagExpressionKeys,
} from "./media-tag.repository.js";

/*
  A TAG EXPRESSION AND THE ORDER, ON THE DATABASE (card 5fe0bd74). What turns this red: ALL finding a picture with only one of the
  terms, or missing one whose single tag falls under two terms; ANY missing a picture of one term; a turned-down AI tag counting; a
  genus term not finding its species; the album list not narrowing; the date or the name order wrong, a picture without facts not
  last, or a tie not broken by the id; the count not the whole set; the facts not saved or not overwritten.

  Every search is narrowed to this test's own pictures (`within`), so other rows of a shared database do not count.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "Media tag expressions, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const run = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const repo = new MediaTagRepository();
    const asset = (n: string) => `0000${run}-0000-4000-8000-0000000002${n}`;
    const A = asset("0a"); // ACROPORA_TENUIS (a person's) + scene AKVARIUM
    const B = asset("0b"); // ACROPORA_TENUIS by the AI, turned down + scene AKVARIUM
    const C = asset("0c"); // scene AKVARIUM only
    const D = asset("0d"); // MONTIPORA (the AI's, standing)
    const E = asset("0e"); // ACROPORA (the genus itself) + ACROPORA_TENUIS: one picture under two terms
    const ASSETS = [A, B, C, D, E];

    const all = (...terms: [string, string[]][]): TagExpressionKeys => ({
      match: "all",
      terms: terms.map(([kind, keys]) => ({ kind: kind as "TAXON", keys })),
    });
    const any = (...terms: [string, string[]][]): TagExpressionKeys => ({
      ...all(...terms),
      match: "any",
    });
    const acropora = mediaTaxonWithDescendants("ACROPORA");

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const row = (
        assetId: string,
        kind: "TAXON" | "SCENE",
        key: string,
        extra: Record<string, unknown> = {},
      ) =>
        prisma.mediaAssetTag.create({
          data: { assetId, kind, key, source: "HUMAN", ...extra },
        });
      await row(A, "TAXON", "ACROPORA_TENUIS");
      await row(A, "SCENE", "AKVARIUM");
      await row(B, "TAXON", "ACROPORA_TENUIS", {
        source: "AI",
        rejectedAt: new Date(),
      });
      await row(B, "SCENE", "AKVARIUM");
      await row(C, "SCENE", "AKVARIUM");
      await row(D, "TAXON", "MONTIPORA", { source: "AI" });
      await row(E, "TAXON", "ACROPORA");
      await row(E, "TAXON", "ACROPORA_TENUIS");
    });

    after(async () => {
      await prisma.mediaAssetTag.deleteMany({
        where: { assetId: { in: ASSETS } },
      });
      await prisma.mediaAssetFact.deleteMany({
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
          nev: "MediaAssetFact (a teszt képei)",
          darab: await prisma.mediaAssetFact.count({
            where: { assetId: { in: ASSETS } },
          }),
        },
      ]);
    });

    const ids = async (
      expression: TagExpressionKeys,
      sort?: "newest" | "oldest" | "name",
    ) => {
      const found = await repo.assetIdsMatching(
        expression,
        1,
        50,
        { within: ASSETS },
        sort,
      );
      return { ids: found.ids, total: found.total };
    };

    it("ALL: the genus finds its species, a turned-down AI tag does not count, and every term must be on the picture", async () => {
      const found = await ids(
        all(["TAXON", acropora], ["SCENE", ["AKVARIUM"]]),
      );
      assert.deepEqual([...found.ids].sort(), [A]);
      assert.equal(found.total, 1);
    });

    it("ALL: one picture under two terms (the genus and its species asked together) still has both", async () => {
      const found = await ids(
        all(["TAXON", acropora], ["TAXON", ["ACROPORA_TENUIS"]]),
      );
      assert.deepEqual([...found.ids].sort(), [A, E].sort());
    });

    it("ANY: a picture of any term, each once, the total the whole set", async () => {
      const found = await ids(
        any(["TAXON", ["MONTIPORA"]], ["SCENE", ["AKVARIUM"]]),
      );
      assert.deepEqual([...found.ids].sort(), [A, B, C, D].sort());
      assert.equal(found.total, 4);
    });

    it("a term with no keys: ALL finds nothing, ANY ignores it", async () => {
      assert.deepEqual(
        (await ids(all(["TAXON", acropora], ["SCENE", []]))).ids,
        [],
      );
      assert.deepEqual(
        [...(await ids(any(["TAXON", ["MONTIPORA"]], ["SCENE", []]))).ids],
        [D],
      );
    });

    it("the album list narrows the set and the count", async () => {
      const found = await repo.assetIdsMatching(
        any(["SCENE", ["AKVARIUM"]]),
        1,
        50,
        { within: [A, C] },
      );
      assert.deepEqual([...found.ids].sort(), [A, C].sort());
      assert.equal(found.total, 2);
    });

    it("the facts: missing ones are listed, saved, overwritten; the order by date and name puts a picture without facts last", async () => {
      const set = any(["TAXON", ["MONTIPORA"]], ["SCENE", ["AKVARIUM"]]); // A, B, C, D
      assert.deepEqual(
        [
          ...(await repo.assetIdsWithoutFacts(set, 10, { within: ASSETS })),
        ].sort(),
        [A, B, C, D].sort(),
      );
      await repo.saveFacts([
        {
          assetId: A,
          fileName: "IMG_10.JPG",
          takenAt: new Date("2026-03-01T10:00:00Z"),
        },
        {
          assetId: B,
          fileName: "img_9.jpg",
          takenAt: new Date("2026-01-01T10:00:00Z"),
        },
        {
          assetId: C,
          fileName: "Akvarium.jpg",
          takenAt: new Date("2026-02-01T10:00:00Z"),
        },
      ]);
      assert.deepEqual(
        await repo.assetIdsWithoutFacts(set, 10, { within: ASSETS }),
        [D],
      );
      assert.deepEqual((await ids(set, "newest")).ids, [A, C, B, D]);
      assert.deepEqual((await ids(set, "oldest")).ids, [B, C, A, D]);
      // the shared key: case and accents off, numbers by value, so Akvarium, img_9, IMG_10
      assert.deepEqual((await ids(set, "name")).ids, [C, B, A, D]);
      // a later reading overwrites; a picture the library did not have is saved with nothing and still comes last
      await repo.saveFacts([
        {
          assetId: A,
          fileName: "IMG_10.JPG",
          takenAt: new Date("2025-12-01T10:00:00Z"),
        },
        { assetId: D, fileName: null, takenAt: null },
      ]);
      assert.deepEqual(
        await repo.assetIdsWithoutFacts(set, 10, { within: ASSETS }),
        [],
      );
      assert.deepEqual((await ids(set, "oldest")).ids, [A, B, C, D]);
    });

    // card 5fe0bd74, mediatar-teny-frissites: a fact is "last read" at its updatedAt; the ordered search reads the OLD ones again
    it("the stale facts: older than the age asked, oldest first, at most the limit; a touched fact is fresh again; a picture with no facts is not stale (it is missing); the facts of some pictures are read back", async () => {
      const set = any(["TAXON", ["MONTIPORA"]], ["SCENE", ["AKVARIUM"]]); // A, B, C, D
      const DAY = 24 * 60 * 60 * 1000;
      await repo.saveFacts([
        {
          assetId: A,
          fileName: "IMG_10.JPG",
          takenAt: new Date("2026-03-01T10:00:00Z"),
        },
        {
          assetId: B,
          fileName: "img_9.jpg",
          takenAt: new Date("2026-01-01T10:00:00Z"),
        },
        {
          assetId: C,
          fileName: "Akvarium.jpg",
          takenAt: new Date("2026-02-01T10:00:00Z"),
        },
        { assetId: D, fileName: null, takenAt: null },
      ]);
      const ago = (days: number) => new Date(Date.now() - days * DAY);
      // updatedAt is written by hand here: the age is the point of the test
      for (const [assetId, days] of [
        [A, 40],
        [B, 10],
        [C, 60],
        [D, 0],
      ] as const)
        await prisma.mediaAssetFact.update({
          where: { assetId },
          data: { updatedAt: ago(days) },
        });
      const stale = (limit: number, days: number) =>
        repo.assetIdsWithStaleFacts(set, limit, days * DAY, { within: ASSETS });
      assert.deepEqual(
        await stale(10, 30),
        [C, A],
        "older than 30 days, the oldest first",
      );
      assert.deepEqual(await stale(1, 30), [C], "the limit");
      assert.deepEqual(
        await stale(10, 5),
        [C, A, B],
        "a younger age asked finds more",
      );
      assert.deepEqual(
        await stale(10, 90),
        [],
        "nothing is older than 90 days",
      );
      // a picture of the set with no facts at all is not in this list: it is assetIdsWithoutFacts's
      assert.deepEqual(
        await repo.assetIdsWithoutFacts(set, 10, { within: ASSETS }),
        [],
      );
      // touched: fresh again
      await repo.touchFacts([C]);
      assert.deepEqual(await stale(10, 30), [A]);
      // a reading written back is fresh too, and overwrites the name
      await repo.saveFacts([
        {
          assetId: A,
          fileName: "IMG_10_NEW.JPG",
          takenAt: new Date("2026-03-01T10:00:00Z"),
        },
      ]);
      assert.deepEqual(await stale(10, 30), []);
      // the facts read back: the ones that exist, by id
      const held = await repo.factsOf([A, B, E]);
      assert.deepEqual([...held.keys()].sort(), [A, B].sort());
      assert.equal(held.get(A)?.fileName, "IMG_10_NEW.JPG");
      assert.equal(
        held.get(B)?.takenAt?.toISOString(),
        "2026-01-01T10:00:00.000Z",
      );
      assert.equal((await repo.factsOf([])).size, 0);
      await repo.touchFacts([]);
    });

    it("the scope's Set: a hand-made list longer than the album, duplicates and outsiders in it, gives the same set as the plain list", async () => {
      const set = any(["SCENE", ["AKVARIUM"]]); // A, B, C
      const OUTSIDE = asset("1e");
      const plain = await repo.assetIdsMatching(set, 1, 50, {
        within: ASSETS,
        alsoInclude: [D],
      });
      const noisy = await repo.assetIdsMatching(set, 1, 50, {
        within: ASSETS,
        alsoInclude: [
          D,
          D,
          OUTSIDE,
          D,
          ...Array.from({ length: 300 }, (_, i) => `nincs-${i}`),
        ],
      });
      assert.deepEqual(noisy, plain);
      assert.deepEqual([...plain.ids].sort(), [A, B, C, D].sort());
    });

    it("a collection's hand-made lists (b4058c7e): put in joins the set, taken out leaves it, the total is the set's", async () => {
      const OUTSIDE = asset("1f"); // no tag at all: only put in by hand
      const scene = any(["SCENE", ["AKVARIUM"]]); // A, B, C
      const found = await repo.assetIdsMatching(scene, 1, 50, {
        within: [...ASSETS, OUTSIDE],
        alsoInclude: [OUTSIDE, D],
        except: [B],
      });
      assert.deepEqual([...found.ids].sort(), [A, C, D, OUTSIDE].sort());
      assert.equal(found.total, 4);
      // without its own tagging, a picture put in by hand comes last in the default order
      assert.equal(found.ids.at(-1), OUTSIDE);
      // taken out wins over put in; an expression that finds nothing still gives the pictures put in
      const nothing = all(["SCENE", []]);
      const handOnly = await repo.assetIdsMatching(nothing, 1, 50, {
        alsoInclude: [OUTSIDE, A],
        except: [A],
      });
      assert.deepEqual(handOnly.ids, [OUTSIDE]);
      assert.equal(handOnly.total, 1);
    });

    it("paging is stable and the pages together are the set", async () => {
      const set = any(
        ["TAXON", acropora.concat(["MONTIPORA"])],
        ["SCENE", ["AKVARIUM"]],
      );
      const first = await repo.assetIdsMatching(
        set,
        1,
        2,
        { within: ASSETS },
        "name",
      );
      const second = await repo.assetIdsMatching(
        set,
        2,
        2,
        { within: ASSETS },
        "name",
      );
      const third = await repo.assetIdsMatching(
        set,
        3,
        2,
        { within: ASSETS },
        "name",
      );
      assert.equal(first.total, 5);
      assert.deepEqual(
        [...first.ids, ...second.ids, ...third.ids].sort(),
        [...ASSETS].sort(),
      );
    });
  },
);
