import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { prismaUjraepitesDeps } from "./unas-kapcsolat-ujraepites.runner.js";

/*
  THE WRITE OF THE NIGHTLY RELATION REBUILD, ON THE DATABASE (card 8da3ed1a). The shop projection takes a product as due from its own
  `updatedAt` and that of its relation rows, so these two are what is measured. What turns this red: an unchanged list written again (every
  product due every morning), a changed one left alone, a relation that is gone and moves nothing (the shop keeps showing it).
*/
const gate = integrationDatabaseGate(process.env);
const OLD = new Date("2020-01-01T00:00:00.000Z");

describe(
  "the write of the UNAS relation rebuild",
  { skip: gate.mode === "skip" },
  () => {
    const TAG = `KAPCS-INT-${Date.now() % 1_000_000}`;
    const { ir } = prismaUjraepitesDeps();
    const ids: string[] = [];
    let source = "";
    let a = "";
    let b = "";
    let c = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const name of ["source", "a", "b", "c"])
        ids.push(
          (
            await prisma.product.create({
              data: { name: `${TAG} ${name}`, type: "PHYSICAL" },
              select: { id: true },
            })
          ).id,
        );
      [source, a, b, c] = ids as [string, string, string, string];
    });

    after(async () => {
      await prisma.product.deleteMany({ where: { id: { in: ids } } });
      nincsMaradek([
        {
          nev: "Product (a teszt termékei)",
          darab: await prisma.product.count({ where: { id: { in: ids } } }),
        },
        {
          nev: "ProductRelation (a teszt termékeié)",
          darab: await prisma.productRelation.count({
            where: { sourceProductId: { in: ids } },
          }),
        },
      ]);
    });

    const write = (celProductIdk: string[]) =>
      ir({ sourceProductId: source, fajta: "SIMILAR", celProductIdk });
    const state = async () => {
      const product = await prisma.product.findUniqueOrThrow({
        where: { id: source },
        select: {
          updatedAt: true,
          sourceRelations: {
            where: { relationType: "SIMILAR" },
            orderBy: { sortOrder: "asc" },
            select: { targetProductId: true, source: true, updatedAt: true },
          },
        },
      });
      return {
        productMoved: product.updatedAt > OLD,
        targets: product.sourceRelations.map((row) => row.targetProductId),
        rowsMoved: product.sourceRelations.filter((row) => row.updatedAt > OLD)
          .length,
      };
    };
    const allOld = async () => {
      await prisma.productRelation.updateMany({
        where: { sourceProductId: source },
        data: { updatedAt: OLD },
      });
      await prisma.product.update({
        where: { id: source },
        data: { updatedAt: OLD },
      });
    };

    beforeEach(async () => {
      await prisma.productRelation.deleteMany({
        where: { sourceProductId: source },
      });
      await write([a, b]);
      await allOld();
    });

    it("the same list moves nothing", async () => {
      assert.deepEqual(await write([a, b]), {
        torolt: 0,
        irt: 0,
        valtozatlan: true,
      });
      assert.deepEqual(await state(), {
        productMoved: false,
        targets: [a, b],
        rowsMoved: 0,
      });
    });

    for (const [name, next] of [
      ["one more", () => [a, b, c]],
      ["another one in its place", () => [a, c]],
      ["the other order", () => [b, a]],
      ["the last one gone", () => [a]],
      ["all of them gone", () => []],
    ] as const)
      it(`${name}: the list is the new one and the product is due`, async () => {
        const result = await write(next());
        assert.equal(result.valtozatlan, false);
        assert.equal(result.torolt, 2);
        assert.equal(result.irt, next().length);
        const now = await state();
        assert.deepEqual(now.targets, next());
        assert.equal(now.productMoved, true);
      });

    it("a pair held under another source stays, and does not make the list look changed", async () => {
      await prisma.productRelation.updateMany({
        where: { sourceProductId: source, targetProductId: a },
        data: { source: "MANUAL" },
      });
      await allOld();
      assert.equal((await write([a, b])).valtozatlan, true);
      assert.equal((await state()).rowsMoved, 0);
      assert.equal((await write([])).torolt, 1);
      assert.deepEqual((await state()).targets, [a]);
    });

    it("the other kind of relation is not touched and does not count", async () => {
      await ir({
        sourceProductId: source,
        fajta: "ACCESSORY",
        celProductIdk: [c],
      });
      await allOld();
      assert.equal((await write([a, b])).valtozatlan, true);
      assert.equal((await write([a])).valtozatlan, false);
      const accessory = await prisma.productRelation.findMany({
        where: { sourceProductId: source, relationType: "ACCESSORY" },
        select: { targetProductId: true, updatedAt: true },
      });
      assert.deepEqual(accessory, [{ targetProductId: c, updatedAt: OLD }]);
    });
  },
);
