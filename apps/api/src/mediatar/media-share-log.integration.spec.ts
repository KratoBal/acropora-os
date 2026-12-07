import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { MediaShareLogRepository } from "./media-share-log.repository.js";
import { MediaShareRepository } from "./media-share.repository.js";

/*
  THE SHARE LINKS' LOG, READ, ON THE DATABASE (mediatar-megosztas-naplo). What turns this red: a filter (link, picture, album, actor, kind,
  period) not narrowing; the newest row not first; a page and the next one overlapping or the total not the whole count; the actor's or the
  revoker's name not coming with the row; the link's secret key read into a row; an actor list with someone who made no row.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "The share log, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const shares = new MediaShareRepository();
    const log = new MediaShareLogRepository();
    const PIC_A = `0000${tag}-0000-4000-8000-0000000000a1`;
    const PIC_B = `0000${tag}-0000-4000-8000-0000000000b1`;
    const ALBUM = `0000${tag}-0000-4000-8000-0000000000c1`;
    const userIds: string[] = [];
    const linkIds: string[] = [];

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const n of [1, 2])
        userIds.push(
          (
            await prisma.user.create({
              data: {
                email: `${tag}-share-log-${n}@example.invalid`,
                displayName: `${tag} megoszto ${n}`,
                role: "ADMIN",
              },
              select: { id: true },
            })
          ).id,
        );
      const base = {
        allowDownload: false,
        hasPassword: false,
        description: null,
        liveAlbumAcknowledged: false,
        albumId: null,
        albumName: null,
      };
      const a = await shares.create({
        ...base,
        immichLinkId: `${tag}-a`,
        immichKey: `${tag}-TITKOS-A`,
        assetIds: [PIC_A],
        expiresAt: new Date(Date.now() + 86_400_000),
        createdById: userIds[0]!,
      });
      const b = await shares.create({
        ...base,
        immichLinkId: `${tag}-b`,
        immichKey: `${tag}-TITKOS-B`,
        assetIds: [PIC_B],
        expiresAt: new Date(Date.now() + 86_400_000),
        createdById: userIds[1]!,
      });
      const c = await shares.create({
        ...base,
        liveAlbumAcknowledged: true,
        albumId: ALBUM,
        albumName: "Bemutato",
        immichLinkId: `${tag}-c`,
        immichKey: `${tag}-TITKOS-C`,
        assetIds: [],
        expiresAt: new Date(Date.now() + 86_400_000),
        createdById: userIds[0]!,
      });
      linkIds.push(a.id, b.id, c.id);
      await shares.markRevoked(a.id, userIds[1]!);
    });

    after(async () => {
      await prisma.mediaShareEvent.deleteMany({
        where: { linkId: { in: linkIds } },
      });
      await prisma.mediaShareLink.deleteMany({
        where: { id: { in: linkIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      nincsMaradek([
        {
          nev: "MediaShareEvent (a teszt linkjei)",
          darab: await prisma.mediaShareEvent.count({
            where: { linkId: { in: linkIds } },
          }),
        },
        {
          nev: "MediaShareLink (a teszt linkjei)",
          darab: await prisma.mediaShareLink.count({
            where: { id: { in: linkIds } },
          }),
        },
        {
          nev: "User (a teszt megosztoi)",
          darab: await prisma.user.count({ where: { id: { in: userIds } } }),
        },
      ]);
    });

    const ours = <T extends { linkId: string }>(rows: T[]) =>
      rows.filter((r) => linkIds.includes(r.linkId));

    it("every filter narrows: the link, the picture, the album, the actor, the kind", async () => {
      const [a, b, c] = linkIds;
      assert.deepEqual(
        ours((await log.page({ linkId: a }, 1, 100)).rows)
          .map((r) => r.kind)
          .sort(),
        ["CREATED", "REVOKED"],
      );
      assert.deepEqual(
        ours((await log.page({ assetId: PIC_B }, 1, 100)).rows).map(
          (r) => r.linkId,
        ),
        [b],
      );
      assert.deepEqual(
        ours((await log.page({ albumId: ALBUM }, 1, 100)).rows).map((r) => [
          r.linkId,
          r.albumName,
          r.liveAlbumAcknowledged,
        ]),
        [[c, "Bemutato", true]],
      );
      const byFirst = ours(
        (await log.page({ actorId: userIds[0] }, 1, 100)).rows,
      );
      assert.deepEqual(byFirst.map((r) => r.linkId).sort(), [a, c].sort());
      const revoked = ours((await log.page({ kind: "REVOKED" }, 1, 100)).rows);
      assert.deepEqual(
        revoked.map((r) => [r.linkId, r.actorName]),
        [[a, `${tag} megoszto 2`]],
      );
    });

    it("newest first; the link's state and the revoker come with the row; the secret key is never in a row", async () => {
      const rows = ours((await log.page({ linkId: linkIds[0] }, 1, 100)).rows);
      assert.equal(rows[0]!.kind, "REVOKED");
      assert.ok(rows[0]!.at.getTime() >= rows[1]!.at.getTime());
      assert.equal(rows[1]!.link.revokedByName, `${tag} megoszto 2`);
      assert.ok(!JSON.stringify(rows).includes("TITKOS"));
    });

    it("a period: from inclusive, to exclusive; the pages do not overlap and the total is the whole count", async () => {
      const all = await log.page({ actorId: userIds[0] }, 1, 100);
      const first = await log.page({ actorId: userIds[0] }, 1, 1);
      const second = await log.page({ actorId: userIds[0] }, 2, 1);
      assert.equal(all.total, 2);
      assert.equal(first.total, 2);
      assert.notEqual(first.rows[0]!.id, second.rows[0]!.id);
      const later = new Date(Date.now() + 60_000);
      assert.equal(
        (await log.page({ actorId: userIds[0], from: later }, 1, 100)).total,
        0,
      );
      assert.equal(
        (await log.page({ actorId: userIds[0], to: later }, 1, 100)).total,
        2,
      );
    });

    it("the actor list holds the people who made a row", async () => {
      const actors = await log.actors();
      for (const id of userIds)
        assert.ok(
          actors.some((a) => a.id === id),
          id,
        );
    });
  },
);
