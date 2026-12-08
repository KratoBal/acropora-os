import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import {
  cleanName,
  MediaCollectionRepository,
  nameKeyOf,
} from "./media-collection.repository.js";

/*
  THE COLLECTIONS, ON THE DATABASE (card b4058c7e). What turns this red: two collections differing only by case, spaces or the Hungarian capitals; a name taken between the check
  and the write making a second row; the hand lists not replacing each other (a picture both in and out); a delete leaving the hand rows; the counts not telling put-in from
  taken-out; a collection or a hand row not outliving its maker's account (the maker goes, the collection stays).
*/
const gate = integrationDatabaseGate(process.env);
const EXPRESSION = {
  match: "any" as const,
  terms: [{ kind: "TAXON" as const, key: "SURGEONFISH" }],
};

describe(
  "The collections, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const repo = new MediaCollectionRepository();
    const A = `0000${tag}-0000-4000-8000-0000000000e1`;
    const B = `0000${tag}-0000-4000-8000-0000000000e2`;
    const C = `0000${tag}-0000-4000-8000-0000000000e3`;
    const userIds: string[] = [];
    const ids: string[] = [];
    const name = (n: string) => `${tag} ${n}`;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const n of [1, 2])
        userIds.push(
          (
            await prisma.user.create({
              data: {
                email: `${tag}-collection-${n}@example.invalid`,
                displayName: `${tag} gyujto ${n}`,
                role: "ADMIN",
              },
              select: { id: true },
            })
          ).id,
        );
    });

    after(async () => {
      await prisma.mediaCollection.deleteMany({ where: { id: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      nincsMaradek([
        {
          nev: "MediaCollection (a teszt gyujtemenyei)",
          darab: await prisma.mediaCollection.count({
            where: { nameKey: { startsWith: tag } },
          }),
        },
        {
          nev: "MediaCollectionMember (a teszt kepei)",
          darab: await prisma.mediaCollectionMember.count({
            where: { assetId: { in: [A, B, C] } },
          }),
        },
        {
          nev: "User (a teszt gyujtoi)",
          darab: await prisma.user.count({ where: { id: { in: userIds } } }),
        },
      ]);
    });

    it("the name key is trimmed, one-spaced and lower case with the Hungarian capitals (İ is not Hungarian: Á, É, Ő stay one letter)", () => {
      assert.equal(nameKeyOf("  Doktor   Halak "), "doktor halak");
      assert.equal(nameKeyOf("ÁRVÍZTŰRŐ"), "árvíztűrő");
      assert.equal(nameKeyOf("Őzike"), "őzike");
      // a letter typed whole and the same letter as a base plus a combining accent are ONE key (a pasted name must not make a second collection)
      assert.equal(nameKeyOf("A\u0301rvi\u0301z"), nameKeyOf("Árvíz"));
      assert.equal(cleanName("  A\u0301rvi\u0301z  "), "Árvíz");
    });

    it("a collection is made once per name: case, spaces and the name's own capitals do not make another; the one that lost the race gets null, never a second row", async () => {
      const id = await repo.create({
        name: name("Doktorhalak"),
        description: "minden doktorhal",
        expression: EXPRESSION,
        createdById: userIds[0]!,
      });
      assert.ok(id);
      ids.push(id);
      for (const same of [
        name("doktorhalak"),
        name("DOKTORHALAK"),
        `  ${name("Doktorhalak")}  `,
        name("Doktorhalak").replace(" ", "   "),
      ])
        assert.equal(
          await repo.create({
            name: same,
            description: null,
            expression: EXPRESSION,
            createdById: userIds[0]!,
          }),
          null,
          same,
        );
      assert.equal(await repo.idByName(name("DOKTORHALAK")), id);
      assert.equal(
        await prisma.mediaCollection.count({
          where: { nameKey: { startsWith: tag } },
        }),
        1,
      );
      const row = await repo.find(id);
      assert.deepEqual(
        [
          row?.name,
          row?.description,
          row?.expression,
          row?.createdByName,
          row?.included,
          row?.excluded,
        ],
        [
          name("Doktorhalak"),
          "minden doktorhal",
          EXPRESSION,
          `${tag} gyujto 1`,
          0,
          0,
        ],
      );
    });

    it("a rename to a taken name is 'name_taken', to its own name in another case is allowed, and the expression and description change on their own", async () => {
      const other = (await repo.create({
        name: name("Korallok"),
        description: null,
        expression: EXPRESSION,
        createdById: userIds[1]!,
      }))!;
      ids.push(other);
      assert.equal(
        await repo.update(other, { name: name("DOKTORHALAK") }),
        "name_taken",
      );
      assert.equal(await repo.update(other, { name: name("KORALLOK") }), true);
      assert.equal((await repo.find(other))?.name, name("KORALLOK"));
      const next = {
        match: "all" as const,
        terms: [
          { kind: "TAXON" as const, key: "SURGEONFISH" },
          { kind: "SCENE" as const, key: "CLOSE_UP" },
        ],
      };
      assert.equal(
        await repo.update(other, { expression: next, description: "x" }),
        true,
      );
      const row = await repo.find(other);
      assert.deepEqual(
        [row?.expression, row?.description, row?.name],
        [next, "x", name("KORALLOK")],
      );
      assert.equal(await repo.update("nincs-ilyen", { name: "x" }), false);
    });

    it("the hand lists: a picture is in or out of a collection, never both; setting replaces; clearing goes back to the rule; the counts tell the two apart", async () => {
      const id = ids[0]!;
      await repo.setMember(id, A, "INCLUDE", userIds[0]!);
      await repo.setMember(id, B, "EXCLUDE", userIds[0]!);
      await repo.setMember(id, C, "INCLUDE", userIds[1]!);
      assert.deepEqual(await repo.hand(id), {
        include: [A, C].sort(),
        exclude: [B],
      });
      assert.deepEqual(
        [(await repo.find(id))?.included, (await repo.find(id))?.excluded],
        [2, 1],
      );
      // a picture taken out after it was put in is OUT only
      await repo.setMember(id, A, "EXCLUDE", userIds[1]!);
      assert.deepEqual(await repo.hand(id), {
        include: [C],
        exclude: [A, B].sort(),
      });
      assert.equal(
        await prisma.mediaCollectionMember.count({
          where: { collectionId: id, assetId: A },
        }),
        1,
      );
      const row = await prisma.mediaCollectionMember.findUnique({
        where: { collectionId_assetId: { collectionId: id, assetId: A } },
      });
      assert.equal(
        row?.addedById,
        userIds[1],
        "the last hand is the one on record",
      );
      // the same picture in two collections is two rows
      await repo.setMember(ids[1]!, A, "INCLUDE", userIds[0]!);
      assert.deepEqual(
        (await repo.handRowsOfAsset(A))
          .map((r) => [r.collectionId === id ? "first" : "second", r.mode])
          .sort(),
        [
          ["first", "EXCLUDE"],
          ["second", "INCLUDE"],
        ],
      );
      assert.equal(await repo.clearMember(id, A), true);
      assert.equal(await repo.clearMember(id, A), false);
      assert.deepEqual(await repo.hand(id), { include: [C], exclude: [B] });
    });

    it("the list is by name; a delete takes the hand rows with it and says false the second time; a removed maker leaves the collection and its hand rows", async () => {
      const list = await repo.list();
      const mine = list.filter((r) => r.name.startsWith(tag));
      assert.deepEqual(
        mine.map((r) => r.name),
        [name("Doktorhalak"), name("KORALLOK")],
      );
      assert.deepEqual(
        mine.map((r) => [r.included, r.excluded]),
        [
          [1, 1],
          [1, 0],
        ],
      );
      // the maker goes
      const gone = await prisma.user.create({
        data: {
          email: `${tag}-collection-gone@example.invalid`,
          displayName: `${tag} torolt`,
          role: "ADMIN",
        },
        select: { id: true },
      });
      const own = (await repo.create({
        name: name("Arvaktar"),
        description: null,
        expression: EXPRESSION,
        createdById: gone.id,
      }))!;
      ids.push(own);
      await repo.setMember(own, C, "INCLUDE", gone.id);
      await prisma.user.delete({ where: { id: gone.id } });
      const row = await repo.find(own);
      assert.deepEqual(
        [row?.name, row?.createdByName],
        [name("Arvaktar"), null],
      );
      assert.deepEqual(await repo.hand(own), { include: [C], exclude: [] });
      // the delete
      assert.equal(await repo.remove(own), true);
      assert.equal(await repo.remove(own), false);
      assert.equal(
        await prisma.mediaCollectionMember.count({
          where: { collectionId: own },
        }),
        0,
      );
      assert.equal(await repo.find(own), null);
    });
  },
);
