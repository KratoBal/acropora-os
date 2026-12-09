import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { MediaDownloadRepository } from "./media-download.repository.js";

/*
  THE DOWNLOAD LOG, ON THE DATABASE (card 39bb3232). What turns this red: a row not written with its variant, size, bytes, picture and actor; the
  newest row not first; a filter by picture not narrowing; a page and the next overlapping or the total not the whole count; the actor's name
  not coming with the row; a row whose actor account was removed not staying (the log outlives the account).
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "The download log, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const repo = new MediaDownloadRepository();
    const PIC_A = `0000${tag}-0000-4000-8000-0000000000d1`;
    const PIC_B = `0000${tag}-0000-4000-8000-0000000000d2`;
    const PIC_C = `0000${tag}-0000-4000-8000-0000000000d3`;
    const userIds: string[] = [];

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const n of [1, 2])
        userIds.push(
          (
            await prisma.user.create({
              data: {
                email: `${tag}-download-${n}@example.invalid`,
                displayName: `${tag} letolto ${n}`,
                role: "ADMIN",
              },
              select: { id: true },
            })
          ).id,
        );
    });

    after(async () => {
      await prisma.mediaDownloadEvent.deleteMany({
        where: { assetId: { in: [PIC_A, PIC_B, PIC_C] } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      nincsMaradek([
        {
          nev: "MediaDownloadEvent (a teszt kepei)",
          darab: await prisma.mediaDownloadEvent.count({
            where: { assetId: { in: [PIC_A, PIC_B, PIC_C] } },
          }),
        },
        {
          nev: "User (a teszt letoltoi)",
          darab: await prisma.user.count({ where: { id: { in: userIds } } }),
        },
      ]);
    });

    it("a row keeps the picture, the copy, the size 'original', the bytes and the actor; the newest comes first; a picture's filter narrows; two pages do not overlap and the total is the whole count", async () => {
      await repo.record({
        assetId: PIC_A,
        variant: "CLEANED",
        bytes: 1000,
        actorId: userIds[0]!,
      });
      await repo.record({
        assetId: PIC_A,
        variant: "ORIGINAL",
        bytes: 2000,
        actorId: userIds[1]!,
      });
      await repo.record({
        assetId: PIC_B,
        variant: "CLEANED",
        bytes: 3000,
        actorId: userIds[0]!,
      });
      const all = await repo.list({ assetId: undefined, page: 1, size: 200 });
      const mine = all.rows.filter((r) => [PIC_A, PIC_B].includes(r.assetId));
      assert.deepEqual(
        mine.map((r) => [
          r.assetId === PIC_A ? "A" : "B",
          r.variant,
          r.size,
          r.bytes,
        ]),
        [
          ["B", "CLEANED", "original", 3000],
          ["A", "ORIGINAL", "original", 2000],
          ["A", "CLEANED", "original", 1000],
        ],
      );
      assert.deepEqual(
        mine.map((r) => r.actorName),
        [`${tag} letolto 1`, `${tag} letolto 2`, `${tag} letolto 1`],
      );
      assert.ok(all.total >= 3);
      const forA = await repo.list({ assetId: PIC_A, page: 1, size: 200 });
      assert.deepEqual(
        [forA.total, forA.rows.map((r) => r.variant)],
        [2, ["ORIGINAL", "CLEANED"]],
      );
      const first = await repo.list({ assetId: PIC_A, page: 1, size: 1 });
      const second = await repo.list({ assetId: PIC_A, page: 2, size: 1 });
      assert.deepEqual(
        [
          first.total,
          second.total,
          first.rows[0]!.variant,
          second.rows[0]!.variant,
        ],
        [2, 2, "ORIGINAL", "CLEANED"],
      );
      assert.notEqual(first.rows[0]!.id, second.rows[0]!.id);
    });

    it("a video's whole size over 2 GiB (the video upload takes up to 4 GiB) is written and read back exactly: the byte column holds more than 32 bits", async () => {
      // 2 147 483 647 is the 32-bit limit; the stage's 2 GiB and 3,96 GiB test videos (2 162 683 965 and 4 250 560 275 bytes) are the sizes that answered 500 on the playback
      const sizes = [
        2_147_483_647,
        2_162_683_965,
        4_250_560_275,
        4 * 1024 ** 3,
      ];
      for (const [n, bytes] of sizes.entries())
        assert.equal(
          await repo.recordPlayback({
            assetId: PIC_A,
            actorId: userIds[n % 2]!,
            bytes,
            at: new Date(Date.UTC(2026, 11, 9, 12, 0) + n * 2 * 60 * 60_000),
            windowMs: 60 * 60_000,
          }),
          true,
        );
      const rows = (
        await repo.list({ assetId: PIC_A, page: 1, size: 200 })
      ).rows.filter((r) => r.variant === "PLAYBACK");
      assert.deepEqual(
        rows.map((r) => r.bytes).sort((a, b) => a - b),
        [...sizes].sort((a, b) => a - b),
      );
      assert.ok(rows.every((r) => typeof r.bytes === "number"));
    });

    it("a playback start is a PLAYBACK row once per person and video in the window: a second start inside it writes none, another person or after the window writes (task os-mediatar-video-lejatszas)", async () => {
      const at = new Date(Date.UTC(2026, 11, 9, 12, 0));
      const hour = 60 * 60_000;
      const start = (actorId: string, when: Date) =>
        repo.recordPlayback({
          assetId: PIC_C,
          actorId,
          bytes: 1000,
          at: when,
          windowMs: hour,
        });
      assert.deepEqual(
        [
          await start(userIds[0]!, at),
          await start(userIds[0]!, new Date(at.getTime() + 10 * 60_000)),
          await start(userIds[1]!, new Date(at.getTime() + 10 * 60_000)),
          await start(userIds[0]!, new Date(at.getTime() + hour + 60_000)),
        ],
        [true, false, true, true],
      );
      const rows = (await repo.list({ assetId: PIC_C, page: 1, size: 200 }))
        .rows;
      assert.deepEqual(rows.map((r) => [r.variant, r.size, r.bytes]).sort(), [
        ["PLAYBACK", "playback", 1000],
        ["PLAYBACK", "playback", 1000],
        ["PLAYBACK", "playback", 1000],
      ]);
    });

    it("a row outlives its actor's account: the name goes, the row and the actor id's nullness stay", async () => {
      const gone = await prisma.user.create({
        data: {
          email: `${tag}-download-gone@example.invalid`,
          displayName: `${tag} torolt`,
          role: "ADMIN",
        },
        select: { id: true },
      });
      await repo.record({
        assetId: PIC_B,
        variant: "ORIGINAL",
        bytes: 4000,
        actorId: gone.id,
      });
      await prisma.user.delete({ where: { id: gone.id } });
      const row = (
        await repo.list({ assetId: PIC_B, page: 1, size: 200 })
      ).rows.find((r) => r.bytes === 4000);
      assert.ok(row, "the row stays");
      assert.deepEqual([row.actorId, row.actorName], [null, null]);
    });
  },
);
