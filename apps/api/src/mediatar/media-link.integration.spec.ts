import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { MediaLinkRepository } from "./media-link.repository.js";

/*
  THE MEDIA LINKS, ON THE DATABASE (Mediatar slice 3; task os-mediatar-menu). What turns this red: the same picture on the same product
  becoming two rows (or the second call failing instead of returning the first); a link not listed under its product or its picture; the
  linker's name not coming with the row; a removed link still listed, or removing a gone link not saying so; a product name not found;
  a deleted linker taking the link with it (the link must stay, the name goes).
*/
const gate = integrationDatabaseGate(process.env);

describe("Media links, on the database", { skip: gate.mode === "skip" }, () => {
  const tag = `${Date.now() % 100_000_000}`;
  const repo = new MediaLinkRepository();
  const ASSET_A = `0000${tag.padStart(8, "0")}-0000-4000-8000-00000000000a`;
  const ASSET_B = `0000${tag.padStart(8, "0")}-0000-4000-8000-00000000000b`;
  let actor = "";
  let productId = "";
  let otherProductId = "";

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    actor = (
      await prisma.user.create({
        data: {
          email: `${tag}-media-link-actor@example.invalid`,
          displayName: `${tag} linker`,
          role: "MANAGER",
        },
        select: { id: true },
      })
    ).id;
    productId = (
      await prisma.product.create({
        data: { name: `${tag} Acropora media`, isActive: true },
        select: { id: true },
      })
    ).id;
    otherProductId = (
      await prisma.product.create({
        data: { name: `${tag} Zoanthus media`, isActive: true },
        select: { id: true },
      })
    ).id;
  });

  after(async () => {
    const subjects = [productId, otherProductId].filter(Boolean);
    await prisma.mediaLink.deleteMany({
      where: { subjectId: { in: subjects } },
    });
    await prisma.product.deleteMany({ where: { id: { in: subjects } } });
    await prisma.user.deleteMany({ where: { id: actor } });
    nincsMaradek([
      {
        nev: "MediaLink (a teszt termékeihez)",
        darab: await prisma.mediaLink.count({
          where: { subjectId: { in: subjects } },
        }),
      },
      {
        nev: "Product (a teszt termékei)",
        darab: await prisma.product.count({
          where: { id: { in: subjects } },
        }),
      },
      {
        nev: "User (a teszt kapcsoló)",
        darab: await prisma.user.count({ where: { id: actor } }),
      },
    ]);
  });

  const input = (over: Record<string, unknown> = {}) => ({
    assetId: ASSET_A,
    subjectType: "PRODUCT" as const,
    subjectId: productId,
    note: null as string | null,
    createdById: actor,
    ...over,
  });

  it("finds a product's name, and no name for a product that is not there", async () => {
    assert.equal(await repo.productName(productId), `${tag} Acropora media`);
    assert.equal(await repo.productName("nincs-ilyen"), null);
    const names = await repo.productNames([productId, otherProductId, "x"]);
    assert.equal(names.size, 2);
  });

  it("creates a link with the linker's name, and the same picture on the same product is the first link again, not a second row", async () => {
    const first = await repo.create(input({ note: "fő kép" }));
    assert.equal(first.created, true);
    assert.equal(first.row.createdByName, `${tag} linker`);
    assert.equal(first.row.note, "fő kép");
    const again = await repo.create(input({ note: "más szöveg" }));
    assert.equal(again.created, false);
    assert.equal(again.row.id, first.row.id);
    assert.equal(again.row.note, "fő kép");
    assert.equal(
      await prisma.mediaLink.count({
        where: { assetId: ASSET_A, subjectId: productId },
      }),
      1,
    );
  });

  it("lists by product and by picture, and one picture can sit on two products", async () => {
    await repo.create(input({ assetId: ASSET_B }));
    await repo.create(input({ subjectId: otherProductId }));
    const ofProduct = await repo.listBySubject("PRODUCT", productId);
    assert.deepEqual(ofProduct.map((r) => r.assetId).sort(), [
      ASSET_A,
      ASSET_B,
    ]);
    const ofAsset = await repo.listByAsset(ASSET_A);
    assert.deepEqual(
      ofAsset.map((r) => r.subjectId).sort(),
      [productId, otherProductId].sort(),
    );
  });

  it("removes a link, and a link that is already gone says so", async () => {
    const [row] = await repo.listBySubject("PRODUCT", otherProductId);
    assert.equal(await repo.remove(row!.id), true);
    assert.equal(await repo.remove(row!.id), false);
    assert.equal(
      (await repo.listBySubject("PRODUCT", otherProductId)).length,
      0,
    );
  });

  it("a deleted linker leaves the link, with no name", async () => {
    const temp = await prisma.user.create({
      data: {
        email: `${tag}-media-link-temp@example.invalid`,
        displayName: `${tag} temp`,
        role: "MANAGER",
      },
      select: { id: true },
    });
    const made = await repo.create(
      input({
        assetId: `0000${tag.padStart(8, "0")}-0000-4000-8000-00000000000c`,
        createdById: temp.id,
      }),
    );
    await prisma.user.delete({ where: { id: temp.id } });
    const row = (await repo.listBySubject("PRODUCT", productId)).find(
      (r) => r.id === made.row.id,
    );
    assert.ok(row, "the link is still there");
    assert.equal(row.createdByName, null);
  });
});
