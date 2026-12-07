import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { MediaShareRepository } from "./media-share.repository.js";

/*
  THE SHARE LINKS, ON THE DATABASE (os-mediatar-menu). What turns this red: a link written without its CREATED log row (or the other way
  round); a revoke writing no REVOKED row, or two revokes at once writing two; the library's link id not unique; a list by picture
  returning links that do not name it; the maker's or the revoker's name not coming with the row; a deleted maker taking the link (and its
  log) with it, instead of leaving it with no name.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "Media share links, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `${Date.now() % 100_000_000}`;
    const repo = new MediaShareRepository();
    const ids: string[] = [];
    let maker = "";
    let revoker = "";
    const link = (n: number, assetIds: string[]) => ({
      immichLinkId: `${tag}-link-${n}`,
      immichKey: `key${tag}${n}abcdefgh`,
      assetIds,
      albumId: null as string | null,
      albumName: null as string | null,
      liveAlbumAcknowledged: false,
      expiresAt: new Date("2032-03-01T10:00:00.000Z"),
      allowDownload: false,
      hasPassword: n % 2 === 0,
      description: n === 1 ? `${tag} leírás` : null,
      createdById: maker,
    });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const user = async (name: string) =>
        (
          await prisma.user.create({
            data: {
              email: `${tag}-share-${name}@example.invalid`,
              displayName: `${tag} ${name}`,
              role: "ADMIN",
            },
            select: { id: true },
          })
        ).id;
      maker = await user("maker");
      revoker = await user("revoker");
    });

    after(async () => {
      const links = await prisma.mediaShareLink.findMany({
        where: { immichLinkId: { startsWith: `${tag}-link-` } },
        select: { id: true },
      });
      const linkIds = links.map((l) => l.id);
      await prisma.mediaShareEvent.deleteMany({
        where: { linkId: { in: linkIds } },
      });
      await prisma.mediaShareLink.deleteMany({
        where: { id: { in: linkIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [maker, revoker].filter(Boolean) } },
      });
      nincsMaradek([
        {
          nev: "MediaShareEvent (a teszt linkjeihez)",
          darab: await prisma.mediaShareEvent.count({
            where: { linkId: { in: linkIds } },
          }),
        },
        {
          nev: "MediaShareLink (a teszt linkjei)",
          darab: await prisma.mediaShareLink.count({
            where: { immichLinkId: { startsWith: `${tag}-link-` } },
          }),
        },
        {
          nev: "User (a teszt felhasználói)",
          darab: await prisma.user.count({
            where: { id: { in: [maker, revoker].filter(Boolean) } },
          }),
        },
      ]);
    });

    it("makes a link and its CREATED log row together, with the maker's name and the pictures and expiry copied into the log", async () => {
      const row = await repo.create(link(1, [`${tag}-a`, `${tag}-b`]));
      ids.push(row.id);
      assert.equal(row.createdByName, `${tag} maker`);
      assert.equal(row.revokedAt, null);
      assert.equal(row.hasPassword, false);
      assert.equal(row.description, `${tag} leírás`);
      const events = await prisma.mediaShareEvent.findMany({
        where: { linkId: row.id },
      });
      assert.equal(events.length, 1);
      assert.equal(events[0]!.kind, "CREATED");
      assert.equal(events[0]!.actorId, maker);
      assert.deepEqual(events[0]!.assetIds, [`${tag}-a`, `${tag}-b`]);
      assert.equal(
        events[0]!.expiresAt?.toISOString(),
        "2032-03-01T10:00:00.000Z",
      );
    });

    it("the library's link id is unique: a second row for the same id is refused, and no log row is left behind", async () => {
      const eventsBefore = await prisma.mediaShareEvent.count({
        where: { link: { immichLinkId: `${tag}-link-1` } },
      });
      await assert.rejects(repo.create(link(1, [`${tag}-c`])));
      const eventsAfter = await prisma.mediaShareEvent.count({
        where: { link: { immichLinkId: `${tag}-link-1` } },
      });
      assert.equal(eventsAfter, eventsBefore);
    });

    it("lists by picture (only the links that name it) and all, newest first", async () => {
      const second = await repo.create(link(2, [`${tag}-b`]));
      ids.push(second.id);
      const ofB = await repo.list({ assetId: `${tag}-b` });
      assert.deepEqual(
        ofB.map((r) => r.immichLinkId).filter((l) => l.startsWith(tag)),
        [`${tag}-link-2`, `${tag}-link-1`],
      );
      const ofA = await repo.list({ assetId: `${tag}-a` });
      assert.deepEqual(
        ofA.map((r) => r.immichLinkId),
        [`${tag}-link-1`],
      );
    });

    it("an album link keeps the album and its name (in the log row too), has no pictures, and the kind filter tells the two apart", async () => {
      const row = await repo.create({
        ...link(4, []),
        albumId: `${tag}-album`,
        albumName: `${tag} Bemutató album`,
        liveAlbumAcknowledged: true,
      });
      ids.push(row.id);
      assert.deepEqual(
        [row.albumId, row.albumName, row.assetIds],
        [`${tag}-album`, `${tag} Bemutató album`, []],
      );
      const event = await prisma.mediaShareEvent.findFirstOrThrow({
        where: { linkId: row.id },
      });
      assert.deepEqual(
        [event.albumId, event.albumName, event.assetIds],
        [`${tag}-album`, `${tag} Bemutató album`, []],
      );
      // the acknowledgement is in the link row and in its CREATED log row (and a picture link has none)
      assert.equal(row.liveAlbumAcknowledged, true);
      assert.equal(event.liveAlbumAcknowledged, true);
      assert.equal(
        (
          await prisma.mediaShareEvent.findFirstOrThrow({
            where: { link: { immichLinkId: `${tag}-link-1` }, kind: "CREATED" },
          })
        ).liveAlbumAcknowledged,
        false,
      );
      const albums = (await repo.list({ kind: "ALBUM" })).map(
        (r) => r.immichLinkId,
      );
      assert.ok(albums.includes(`${tag}-link-4`));
      assert.ok(
        !albums.includes(`${tag}-link-1`),
        "a picture link is not an album link",
      );
      const pictures = (await repo.list({ kind: "ASSETS" })).map(
        (r) => r.immichLinkId,
      );
      assert.ok(pictures.includes(`${tag}-link-1`));
      assert.ok(!pictures.includes(`${tag}-link-4`));
      // an album link is not the link of a picture
      assert.deepEqual(
        (await repo.list({ assetId: `${tag}-a` })).map((r) => r.immichLinkId),
        [`${tag}-link-1`],
      );
      await repo.markRevoked(row.id, revoker);
      const revoked = await prisma.mediaShareEvent.findFirstOrThrow({
        where: { linkId: row.id, kind: "REVOKED" },
      });
      assert.equal(revoked.albumName, `${tag} Bemutató album`);
    });

    it("a revoke marks the link and writes ONE REVOKED log row; a second revoke, and two at once, write no more", async () => {
      const [first] = ids;
      const done = await repo.markRevoked(first!, revoker);
      assert.ok(done?.revokedAt);
      assert.equal(done?.revokedByName, `${tag} revoker`);
      await repo.markRevoked(first!, revoker);
      await Promise.all([
        repo.markRevoked(first!, maker),
        repo.markRevoked(first!, maker),
      ]);
      const events = await prisma.mediaShareEvent.findMany({
        where: { linkId: first!, kind: "REVOKED" },
      });
      assert.equal(events.length, 1);
      assert.equal(events[0]!.actorId, revoker);
      assert.deepEqual(events[0]!.assetIds, [`${tag}-a`, `${tag}-b`]);
      const stored = await repo.find(first!);
      assert.equal(
        stored?.revokedByName,
        `${tag} revoker`,
        "the first revoker stays",
      );
    });

    it("a deleted maker leaves the link and its log with no name", async () => {
      const temp = await prisma.user.create({
        data: {
          email: `${tag}-share-temp@example.invalid`,
          displayName: `${tag} temp`,
          role: "ADMIN",
        },
        select: { id: true },
      });
      const row = await repo.create({
        ...link(3, [`${tag}-d`]),
        createdById: temp.id,
      });
      await prisma.user.delete({ where: { id: temp.id } });
      const found = await repo.find(row.id);
      assert.ok(found, "the link is still there");
      assert.equal(found.createdByName, null);
      assert.equal(
        await prisma.mediaShareEvent.count({ where: { linkId: row.id } }),
        1,
      );
    });
  },
);
