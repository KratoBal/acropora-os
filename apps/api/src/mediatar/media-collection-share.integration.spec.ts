import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import type { MediaTagExpression } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { ImmichStubClient, stubAssets } from "./immich-stub.client.js";
import { MediaCollectionRepository } from "./media-collection.repository.js";
import { MediaCollectionService } from "./media-collection.service.js";
import { MediaCollectionShareService } from "./media-collection-share.service.js";
import { MediaShareRepository } from "./media-share.repository.js";
import { MediaShareService } from "./media-share.service.js";
import type { MediatarService } from "./mediatar.service.js";
import { MediaTagRepository } from "./tags/media-tag.repository.js";
import { MediaTagService } from "./tags/media-tag.service.js";

/*
  A LINK FROM A COLLECTION, ON THE DATABASE (card 93949ded), through the real engine, the real hand lists and the real share tables, with
  the library's stub. What turns this red: a link that does not carry the collection's members (the rule, plus put in by hand, minus taken
  out by hand); the collection not named on the link row and on BOTH log rows (made, revoked); a deleted collection taking the link or its
  log with it instead of leaving them (the name stays, the id goes); a snapshot that follows the collection afterwards.

  The pictures are the stub library's own (the only ones it has): a tag row of another test on a picture the stub does not have is "lost" for
  the link, so it cannot reach the assertions.
*/
const gate = integrationDatabaseGate(process.env);
const RULE: MediaTagExpression = {
  match: "any",
  terms: [{ kind: "TAXON", key: "GOBY" }],
};

describe(
  "A link made from a collection, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const [A, B, C, D, E] = stubAssets()
      .slice(0, 5)
      .map((a) => a.id) as [string, string, string, string, string];
    const library = new ImmichStubClient();
    const collections = new MediaCollectionRepository();
    const tags = new MediaTagService(new MediaTagRepository(), library, null);
    const shareRepo = new MediaShareRepository();
    const collectionService = new MediaCollectionService(
      collections,
      tags,
      {} as MediatarService,
      library,
      shareRepo,
    );
    const shareService = new MediaShareService(
      shareRepo,
      library,
      "https://fotok.example.hu",
    );
    const service = new MediaCollectionShareService(
      collectionService,
      shareService,
    );
    let user = "";
    const collectionIds: string[] = [];
    const linkIds: string[] = [];

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      user = (
        await prisma.user.create({
          data: {
            email: `${tag}-cshare@example.invalid`,
            displayName: `${tag} megosztó`,
            role: "ADMIN",
          },
          select: { id: true },
        })
      ).id;
      const row = (assetId: string, key: string) =>
        prisma.mediaAssetTag.create({
          data: { assetId, kind: "TAXON", key, source: "HUMAN" },
        });
      await row(A, "GOBY"); // by the rule
      await row(B, "GOBY"); // by the rule, taken out by hand
      await row(C, "CLOWNFISH"); // not by the rule, put in by hand
      await row(D, "GOBY"); // by the rule
      // E: no tag
    });

    after(async () => {
      const links = await prisma.mediaShareLink.findMany({
        where: { OR: [{ id: { in: linkIds } }, { createdById: user }] },
        select: { id: true },
      });
      const ids = links.map((l) => l.id);
      await prisma.mediaShareEvent.deleteMany({
        where: { linkId: { in: ids } },
      });
      await prisma.mediaShareLink.deleteMany({ where: { id: { in: ids } } });
      await prisma.mediaCollection.deleteMany({
        where: { id: { in: collectionIds } },
      });
      await prisma.mediaAssetTag.deleteMany({
        where: {
          assetId: { in: [A, B, C, D, E] },
          kind: "TAXON",
          key: { in: ["GOBY", "CLOWNFISH"] },
          source: "HUMAN",
          createdById: null,
        },
      });
      await prisma.user.deleteMany({ where: { id: user } });
      nincsMaradek([
        {
          nev: "MediaShareLink (a teszt linkjei)",
          darab: await prisma.mediaShareLink.count({
            where: { createdById: user },
          }),
        },
        {
          nev: "MediaCollection (a teszt gyűjteménye)",
          darab: await prisma.mediaCollection.count({
            where: { id: { in: collectionIds } },
          }),
        },
        {
          nev: "User (a teszt felhasználója)",
          darab: await prisma.user.count({ where: { id: user } }),
        },
      ]);
    });

    it("the link carries the collection's members: the rule, plus put in by hand, minus taken out by hand; the collection is named on the row and on the made log row", async () => {
      const made = await collectionService.create(
        { name: `${tag} Gobik`, expression: RULE },
        user,
      );
      collectionIds.push(made.id);
      await collectionService.setMember(made.id, C, "INCLUDE", user);
      await collectionService.setMember(made.id, B, "EXCLUDE", user);
      const view = await service.share(made.id, { expiresInDays: 2 }, user);
      linkIds.push(view.id);
      assert.deepEqual([...view.assetIds].sort(), [A, C, D].sort());
      assert.deepEqual(
        [view.collectionId, view.collectionName, view.albumId],
        [made.id, `${tag} Gobik`, null],
      );
      const row = await prisma.mediaShareLink.findUniqueOrThrow({
        where: { id: view.id },
      });
      assert.deepEqual(
        [row.collectionId, row.collectionName, row.allowDownload],
        [made.id, `${tag} Gobik`, false],
      );
      const events = await prisma.mediaShareEvent.findMany({
        where: { linkId: view.id },
      });
      assert.deepEqual(
        events.map((e) => [e.kind, e.collectionId, e.collectionName]),
        [["CREATED", made.id, `${tag} Gobik`]],
      );
      assert.deepEqual([...events[0]!.assetIds].sort(), [A, C, D].sort());
    });

    it("a picture taken out of a shared collection says how many LIVE links still show it: the link's own pictures only, not an expired, revoked, other or picture link", async () => {
      const id = collectionIds[0]!;
      const liveOf = async (assetId: string) =>
        (await collectionService.ofAsset(assetId)).find(
          (view) => view.collectionId === id,
        )!;
      // before it is taken out: in the collection, on one live link
      assert.deepEqual(
        [(await liveOf(A)).state, (await liveOf(A)).liveLinks],
        ["IN_BY_RULE", 1],
      );
      await collectionService.setMember(id, A, "EXCLUDE", user);
      assert.deepEqual(
        [(await liveOf(A)).state, (await liveOf(A)).liveLinks],
        ["OUT_BY_HAND", 1],
      );
      // a picture that was never on the link: none
      assert.equal((await liveOf(E)).liveLinks, 0);
      // a picture link that names A, and a link of ANOTHER collection that names A, do not count for this collection
      const plain = await shareService.create({ assetIds: [A] }, user);
      linkIds.push(plain.id);
      assert.equal((await liveOf(A)).liveLinks, 1);
      // an expired link does not count
      const link = await prisma.mediaShareLink.findFirstOrThrow({
        where: { collectionId: id },
      });
      await prisma.mediaShareLink.update({
        where: { id: link.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      assert.equal((await liveOf(A)).liveLinks, 0);
      await prisma.mediaShareLink.update({
        where: { id: link.id },
        data: { expiresAt: link.expiresAt },
      });
      assert.equal((await liveOf(A)).liveLinks, 1);
    });

    it("it is a snapshot: a picture put in or taken out afterwards changes the collection and not the link; the revoke is logged with the collection's name", async () => {
      const id = collectionIds[0]!;
      const link = await prisma.mediaShareLink.findFirstOrThrow({
        where: { collectionId: id },
      });
      await collectionService.setMember(id, E, "INCLUDE", user);
      await collectionService.setMember(id, A, "EXCLUDE", user);
      const after = await prisma.mediaShareLink.findUniqueOrThrow({
        where: { id: link.id },
      });
      assert.deepEqual([...after.assetIds].sort(), [A, C, D].sort());
      const now = await collectionService.memberIds(id, 50);
      assert.ok(now.ids.includes(E) && !now.ids.includes(A));
      await shareService.revoke(link.id, user);
      // a revoked link no longer shows the picture: the count goes with it
      assert.equal(
        (await collectionService.ofAsset(A)).find(
          (view) => view.collectionId === id,
        )!.liveLinks,
        0,
      );
      const events = await prisma.mediaShareEvent.findMany({
        where: { linkId: link.id },
        orderBy: { at: "asc" },
      });
      assert.deepEqual(
        events.map((e) => [e.kind, e.collectionName]),
        [
          ["CREATED", `${tag} Gobik`],
          ["REVOKED", `${tag} Gobik`],
        ],
      );
    });

    it("deleting the collection leaves the link and its log: the id goes, the name stays; the delete is not blocked by its links", async () => {
      const id = collectionIds[0]!;
      const link = await prisma.mediaShareLink.findFirstOrThrow({
        where: { collectionId: id },
      });
      await collectionService.remove(id);
      const row = await prisma.mediaShareLink.findUniqueOrThrow({
        where: { id: link.id },
      });
      assert.deepEqual(
        [row.collectionId, row.collectionName],
        [null, `${tag} Gobik`],
      );
      assert.equal(
        await prisma.mediaShareEvent.count({ where: { linkId: link.id } }),
        2,
      );
    });
  },
);
