import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import {
  mediaTagExpressionMatches,
  type MediaCollectionMemberMode,
  type MediaTagExpression,
  type MediaTagTerm,
} from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import type { ImmichClient } from "./immich.client.js";
import { MediaCollectionRepository } from "./media-collection.repository.js";
import { MediaCollectionService } from "./media-collection.service.js";
import { MediaShareRepository } from "./media-share.repository.js";
import type { MediatarService } from "./mediatar.service.js";
import { MediaTagRepository } from "./tags/media-tag.repository.js";
import { MediaTagService } from "./tags/media-tag.service.js";

/*
  A COLLECTION AND THE ONE ENGINE, ON THE DATABASE (card b4058c7e). The collection's member is `(matches the rule OR put in by hand) MINUS
  taken out by hand`, and the rule is nautilus' SQL engine (`assetIdsMatching`); the open picture's state is worked out here from the
  picture's own tags (`mediaTagExpressionMatches`). The two must be one meaning: what turns this red is any picture the list calls a member and
  the picture's section calls "not in" (or the other way), a hand row not beating the tags in either direction, a turned-down AI tag counted by one
  side, a taxon found by one side with its descendants and by the other without, and a collection's count that is not the set's size.

  Every set is narrowed to this test's own pictures (`within`), so the other rows of a shared database do not count.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "Collections and the tag engine, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const run = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const asset = (n: string) => `0000${run}-0000-4000-8000-0000000004${n}`;
    const A = asset("0a"); // CLOWNFISH (a person's) + CLOSE_UP
    const B = asset("0b"); // CLOWNFISH by the AI, turned down + CLOSE_UP
    const C = asset("0c"); // CLOSE_UP only
    const D = asset("0d"); // GOBY (the AI's, standing)
    const E = asset("0e"); // FISH (the group itself) + GOBY
    const F = asset("0f"); // no tag at all
    const ASSETS = [A, B, C, D, E, F];
    const tagRepo = new MediaTagRepository();
    const tags = new MediaTagService(tagRepo, {} as ImmichClient, null);
    const collections = new MediaCollectionRepository();
    const service = new MediaCollectionService(
      collections,
      tags,
      {} as MediatarService,
      { asset: async () => ({}) } as unknown as ImmichClient,
      new MediaShareRepository(),
    );
    const term = (kind: MediaTagTerm["kind"], key: string): MediaTagTerm => ({
      kind,
      key,
    });
    const EXPRESSIONS: MediaTagExpression[] = [
      { match: "any", terms: [term("TAXON", "GOBY")] },
      {
        match: "all",
        terms: [term("TAXON", "FISH"), term("SCENE", "CLOSE_UP")],
      },
      {
        match: "any",
        terms: [term("TAXON", "FISH"), term("SCENE", "CLOSE_UP")],
      },
      {
        match: "all",
        terms: [term("TAXON", "CLOWNFISH"), term("SCENE", "CLOSE_UP")],
      },
      {
        match: "any",
        terms: [term("TAXON", "GOBY"), term("TAXON", "CLOWNFISH")],
      },
      { match: "all", terms: [term("TAXON", "FISH"), term("TAXON", "GOBY")] },
    ];
    const userIds: string[] = [];
    const collectionIds: string[] = [];
    let counted = new Map<string, MediaTagTerm[]>();

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      userIds.push(
        (
          await prisma.user.create({
            data: {
              email: `${run}-engine@example.invalid`,
              displayName: `${run} motor`,
              role: "ADMIN",
            },
            select: { id: true },
          })
        ).id,
      );
      const row = (
        assetId: string,
        kind: "TAXON" | "SCENE",
        key: string,
        extra: Record<string, unknown> = {},
      ) =>
        prisma.mediaAssetTag.create({
          data: { assetId, kind, key, source: "HUMAN", ...extra },
        });
      await row(A, "TAXON", "CLOWNFISH");
      await row(A, "SCENE", "CLOSE_UP");
      await row(B, "TAXON", "CLOWNFISH", {
        source: "AI",
        rejectedAt: new Date(),
      });
      await row(B, "SCENE", "CLOSE_UP");
      await row(C, "SCENE", "CLOSE_UP");
      await row(D, "TAXON", "GOBY", { source: "AI" });
      await row(E, "TAXON", "FISH");
      await row(E, "TAXON", "GOBY");
      counted = new Map(
        await Promise.all(
          ASSETS.map(async (id) => {
            const views = await tags.forAsset(id);
            return [id, views.filter((t) => !t.rejected)] as const;
          }),
        ),
      );
    });

    after(async () => {
      await prisma.mediaCollection.deleteMany({
        where: { id: { in: collectionIds } },
      });
      await prisma.mediaAssetTag.deleteMany({
        where: { assetId: { in: ASSETS } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      nincsMaradek([
        {
          nev: "MediaAssetTag (a teszt képei)",
          darab: await prisma.mediaAssetTag.count({
            where: { assetId: { in: ASSETS } },
          }),
        },
        {
          nev: "MediaCollectionMember (a teszt képei)",
          darab: await prisma.mediaCollectionMember.count({
            where: { assetId: { in: ASSETS } },
          }),
        },
        {
          nev: "MediaCollection (a teszt gyűjteményei)",
          darab: await prisma.mediaCollection.count({
            where: { id: { in: collectionIds } },
          }),
        },
        {
          nev: "User (a teszt felhasználója)",
          darab: await prisma.user.count({ where: { id: { in: userIds } } }),
        },
      ]);
    });

    /** What the engine says is in the set, among this test's pictures, as an ordered list. */
    async function engineSet(
      expression: MediaTagExpression,
      hand: { include: string[]; exclude: string[] } = {
        include: [],
        exclude: [],
      },
    ): Promise<string[]> {
      const { ids, total } = await tags.assetIdsMatching(expression, {
        page: 1,
        size: 200,
        within: ASSETS,
        alsoInclude: hand.include,
        except: hand.exclude,
      });
      assert.equal(total, ids.length);
      return [...ids].sort();
    }

    it("the SQL engine and the per-picture matcher are one meaning, for every expression and every picture", async () => {
      for (const expression of EXPRESSIONS) {
        const byEngine = await engineSet(expression);
        const byMatcher = ASSETS.filter((id) =>
          mediaTagExpressionMatches(expression, counted.get(id)!),
        ).sort();
        assert.deepEqual(byEngine, byMatcher, JSON.stringify(expression));
      }
      // the cases the table is made of are really in it: a turned-down tag counts for nothing, a parent is met by a child (A is a clownfish: FISH finds it)
      assert.deepEqual(await engineSet(EXPRESSIONS[1]!), [A]);
      assert.deepEqual(await engineSet(EXPRESSIONS[3]!), [A]);
    });

    it("a member is (the rule OR put in by hand) MINUS taken out by hand, in the engine, for every mix of hand rows", async () => {
      const mixes: Array<{ include: string[]; exclude: string[] }> = [
        { include: [], exclude: [] },
        { include: [F], exclude: [] },
        { include: [], exclude: [D] },
        { include: [C, F], exclude: [A, D] },
        // a picture both put in and taken out is the caller's mistake; the repository never makes one, and the engine takes out
        { include: [F], exclude: [F] },
      ];
      for (const expression of EXPRESSIONS)
        for (const hand of mixes) {
          const expected = ASSETS.filter(
            (id) =>
              (mediaTagExpressionMatches(expression, counted.get(id)!) ||
                hand.include.includes(id)) &&
              !hand.exclude.includes(id),
          ).sort();
          assert.deepEqual(
            await engineSet(expression, hand),
            expected,
            `${JSON.stringify(expression)} ${JSON.stringify(hand)}`,
          );
        }
    });

    it("the picture's state agrees with the list: member in the list = IN_BY_RULE or IN_BY_HAND, for every picture, through the real service and the real hand rows", async () => {
      for (const [index, expression] of EXPRESSIONS.entries()) {
        const made = await service.create(
          { name: `${run} motor ${index}`, expression },
          userIds[0]!,
        );
        collectionIds.push(made.id);
        const hands: Array<[string, MediaCollectionMemberMode]> = [
          [F, "INCLUDE"],
          [C, "INCLUDE"],
          [A, "EXCLUDE"],
          [D, "EXCLUDE"],
        ];
        // each step: the list and the sections agree, before any hand row and after every one
        for (let step = 0; step <= hands.length; step += 1) {
          if (step > 0) {
            const [assetId, mode] = hands[step - 1]!;
            await service.setMember(made.id, assetId, mode, userIds[0]!);
          }
          const hand = await collections.hand(made.id);
          const inList = await engineSet(expression, hand);
          const byState: string[] = [];
          for (const id of ASSETS) {
            const mine = (await service.ofAsset(id)).find(
              (v) => v.collectionId === made.id,
            )!;
            if (mine.state === "IN_BY_RULE" || mine.state === "IN_BY_HAND")
              byState.push(id);
            assert.equal(
              mine.matchesRule,
              mediaTagExpressionMatches(expression, counted.get(id)!),
              `${index} ${step} ${id}`,
            );
          }
          assert.deepEqual(byState.sort(), inList, `${index} step ${step}`);
        }
        // and back to the rule, one picture at a time, ends where it began
        for (const [assetId] of hands)
          await service.clearMember(made.id, assetId);
        const clean = await collections.hand(made.id);
        assert.deepEqual(clean, { include: [], exclude: [] });
      }
    });

    it("the count is the set's size: put in and taken out move it by one each, and the rule alone is the engine's total", async () => {
      const goby: MediaTagExpression = EXPRESSIONS[0]!;
      const made = await service.create(
        { name: `${run} szamlalo`, expression: goby },
        userIds[0]!,
      );
      collectionIds.push(made.id);
      const base = made.total;
      // the same count as the engine's own, over the whole table: nothing else counts it
      const whole = await tags.assetIdsMatching(goby, { page: 1, size: 1 });
      assert.equal(base, whole.total);
      await service.setMember(made.id, F, "INCLUDE", userIds[0]!); // F has no tag: +1
      assert.equal((await service.get(made.id)).total, base + 1);
      await service.setMember(made.id, D, "EXCLUDE", userIds[0]!); // D is GOBY: -1
      assert.equal((await service.get(made.id)).total, base);
      await service.setMember(made.id, E, "EXCLUDE", userIds[0]!); // E is GOBY: -1
      const view = await service.get(made.id);
      assert.deepEqual(
        [view.total, view.included, view.excluded],
        [base - 1, 1, 2],
      );
      // a rule change is the same set arithmetic on the new rule
      const changed = await service.update(made.id, {
        expression: EXPRESSIONS[2]!,
      });
      const wholeAny = await tags.assetIdsMatching(EXPRESSIONS[2]!, {
        page: 1,
        size: 1,
        alsoInclude: [F],
        except: [D, E],
      });
      assert.equal(changed.total, wholeAny.total);
    });
  },
);
