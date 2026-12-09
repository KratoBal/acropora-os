import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import {
  PrismaMediaVideoUploadStore,
  VideoReserveRefused,
  type VideoReserveInput,
} from "./media-video-upload.store.js";

/*
  THE VIDEO UPLOAD'S ROWS, ON THE DATABASE (card 3c51d89f; plan v2/2). What turns this red: a second ACTIVE upload of one person getting in (the
  partial unique index); the "two in all" or the daily bytes lost in a race (three reservations at once, two places, three winners); a state change that
  is not conditional (two `startProcessing` both winning, a FAILED upload that may not be restarted being restarted, one that may not); a row of another
  person being found by id; the sweeper's rules changing a row they must not (a fresh heartbeat, a young UPLOADING row).
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "The video upload rows, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `v${Date.now() % 100_000_000}`;
    const store = new PrismaMediaVideoUploadStore();
    const LIM = { perUser: 1, total: 1000 };
    const NOW = new Date("2026-12-09T10:00:00Z");
    const users = [1, 2, 3, 4].map((n) => `${tag}-user-${n}`);

    const reserve = (userId: string, over: Partial<VideoReserveInput> = {}) =>
      store.reserve({
        userId,
        sizeBytes: 1000,
        chunkBytes: 8 * 1024 * 1024,
        chunkCount: 1,
        extension: "mp4",
        lastModified: null,
        reservedBytes: 3000,
        reservedOn: "2026-12-09",
        now: NOW,
        limits: { perUser: 1, total: 1000, dailyBytes: 1_000_000 },
        freeBytes: 1e12,
        ...over,
      });
    const refusal = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (error) {
        return error instanceof VideoReserveRefused
          ? error.refusal
          : String(error);
      }
      return "none";
    };
    const activeOthers = async () =>
      prisma.mediaVideoUpload.count({
        where: {
          state: { in: ["UPLOADING", "PROCESSING"] },
          userId: { notIn: users },
        },
      });

    before(() => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
    });
    after(async () => {
      await prisma.mediaVideoUpload.deleteMany({
        where: { userId: { in: users } },
      });
      nincsMaradek([
        {
          nev: "MediaVideoUpload (a teszt felhasznaloi)",
          darab: await prisma.mediaVideoUpload.count({
            where: { userId: { in: users } },
          }),
        },
      ]);
    });

    it("a person has ONE active upload: the second reservation is refused, and after it finishes another starts", async () => {
      const first = await reserve(users[0]!);
      assert.equal(await refusal(reserve(users[0]!)), "ALREADY_RUNNING");
      // the partial unique index is the backstop even for a row written around the service
      await assert.rejects(
        prisma.mediaVideoUpload.create({
          data: {
            userId: users[0]!,
            sizeBytes: 1n,
            chunkBytes: 1,
            chunkCount: 1,
            extension: "mp4",
            reservedBytes: 1n,
            reservedOn: "2026-12-09",
          },
        }),
        (error: { code?: string }) => error.code === "P2002",
      );
      assert.equal(await store.abort(users[0]!, first.id, NOW), true);
      const second = await reserve(users[0]!);
      await store.abort(users[0]!, second.id, NOW);
    });

    it("three reservations AT ONCE for two places: exactly two win, the third is BUSY (the advisory lock)", async () => {
      const others = await activeOthers();
      const results = await Promise.all(
        [users[1]!, users[2]!, users[3]!].map((u) =>
          refusal(
            reserve(u, {
              limits: { perUser: 1, total: others + 2, dailyBytes: 1_000_000 },
            }),
          ),
        ),
      );
      assert.deepEqual(
        results.filter((r) => r === "none").length,
        2,
        results.join(),
      );
      assert.deepEqual(
        results.filter((r) => r === "BUSY").length,
        1,
        results.join(),
      );
      for (const u of [users[1]!, users[2]!, users[3]!]) {
        const row = await store.findActiveOf(u);
        if (row) await store.abort(u, row.id, NOW);
      }
    });

    it("the daily bytes count every reservation of the day, an aborted one too, per person and per day", async () => {
      // a day of its own: the earlier tests reserved on 2026-12-09
      const day = "2026-12-20";
      const limits = { perUser: 1, total: 1000, dailyBytes: 2500 };
      const a = await reserve(users[0]!, {
        sizeBytes: 1200,
        limits,
        reservedOn: day,
      });
      await store.abort(users[0]!, a.id, NOW);
      const b = await reserve(users[0]!, {
        sizeBytes: 1200,
        limits,
        reservedOn: day,
      });
      await store.abort(users[0]!, b.id, NOW);
      assert.equal(
        await refusal(
          reserve(users[0]!, { sizeBytes: 200, limits, reservedOn: day }),
        ),
        "DAILY_QUOTA",
      );
      const other = await reserve(users[1]!, {
        sizeBytes: 1200,
        limits,
        reservedOn: day,
      });
      await store.abort(users[1]!, other.id, NOW);
      const nextDay = await reserve(users[0]!, {
        sizeBytes: 1200,
        limits,
        reservedOn: "2026-12-21",
      });
      await store.abort(users[0]!, nextDay.id, NOW);
    });

    it("refuses when the volume has not the room, counting the active reservations", async () => {
      const first = await reserve(users[0]!, {
        reservedBytes: 3000,
        freeBytes: 5000,
      });
      assert.equal(
        await refusal(
          reserve(users[1]!, { reservedBytes: 3000, freeBytes: 5000 }),
        ),
        "NO_SPACE",
      );
      await store.abort(users[0]!, first.id, NOW);
    });

    it("a row is found only by its owner", async () => {
      const row = await reserve(users[0]!);
      assert.equal((await store.findOwned(users[0]!, row.id))?.id, row.id);
      assert.equal(await store.findOwned(users[1]!, row.id), null);
      assert.equal(await store.abort(users[1]!, row.id, NOW), false);
      assert.equal(
        await store.startProcessing(users[1]!, row.id, NOW, LIM),
        false,
      );
      await store.abort(users[0]!, row.id, NOW);
    });

    it("startProcessing is ONE conditional update: two at once, one winner; finish only from PROCESSING", async () => {
      const row = await reserve(users[0]!);
      const results = await Promise.all([
        store.startProcessing(users[0]!, row.id, NOW, LIM),
        store.startProcessing(users[0]!, row.id, NOW, LIM),
      ]);
      assert.deepEqual(results.filter(Boolean).length, 1);
      assert.equal(
        await store.abort(users[0]!, row.id, NOW),
        false,
        "a PROCESSING upload cannot be aborted",
      );
      assert.equal(
        await store.finish(row.id, "FAILED", NOW, { failureCode: "restart" }),
        true,
      );
      assert.equal(
        await store.finish(row.id, "DONE", NOW, { assetId: "x" }),
        false,
        "a finished upload is not finished again",
      );
      // a restartable failure may be started again, and the failure code is cleared
      assert.equal(
        await store.startProcessing(users[0]!, row.id, NOW, LIM),
        true,
      );
      assert.equal(
        (await store.findOwned(users[0]!, row.id))?.failureCode,
        null,
      );
      assert.equal(
        await store.finish(row.id, "FAILED", NOW, {
          failureCode: "not_a_video",
        }),
        true,
      );
      assert.equal(
        await store.startProcessing(users[0]!, row.id, NOW, LIM),
        false,
        "a final failure is not restarted",
      );
      assert.equal(await store.abort(users[0]!, row.id, NOW), true);
    });

    it("a FAILED upload restarts under the same locked checks as a new one: with another active upload of the person it is ALREADY_RUNNING (not the index's P2002), with the places taken BUSY", async () => {
      const a = await reserve(users[0]!);
      await store.startProcessing(users[0]!, a.id, NOW, {
        perUser: 1,
        total: 1000,
      });
      assert.equal(
        await store.finish(a.id, "FAILED", NOW, { failureCode: "restart" }),
        true,
      );
      const b = await reserve(users[0]!);
      assert.equal(
        await refusal(
          store.startProcessing(users[0]!, a.id, NOW, {
            perUser: 1,
            total: 1000,
          }),
        ),
        "ALREADY_RUNNING",
      );
      assert.equal((await store.findOwned(users[0]!, a.id))?.state, "FAILED");
      await store.abort(users[0]!, b.id, NOW);
      const others = await activeOthers();
      assert.equal(
        await refusal(
          store.startProcessing(users[0]!, a.id, NOW, {
            perUser: 1,
            total: others,
          }),
        ),
        "BUSY",
      );
      assert.equal(
        await store.startProcessing(users[0]!, a.id, NOW, {
          perUser: 1,
          total: others + 1,
        }),
        true,
      );
      await store.finish(a.id, "FAILED", NOW, { failureCode: "not_a_video" });
      await store.abort(users[0]!, a.id, NOW);
    });

    it("a FAILED upload holds its disk until the sweeper releases it: a new reservation that would fit only without it is NO_SPACE, and fits after the release", async () => {
      const a = await reserve(users[0]!, { reservedBytes: 3000 });
      await store.startProcessing(users[0]!, a.id, NOW, {
        perUser: 1,
        total: 1000,
      });
      await store.finish(a.id, "FAILED", NOW, { failureCode: "restart" });
      // what the other rows (not this person's) hold on the disk right now: the room is that plus 5000, so ONE more reservation of 3000 fits, two do not
      const others = await prisma.mediaVideoUpload.aggregate({
        where: {
          state: { in: ["UPLOADING", "PROCESSING", "FAILED"] },
          userId: { notIn: [users[0]!] },
        },
        _sum: { reservedBytes: true },
      });
      const tight = {
        reservedBytes: 3000,
        freeBytes: 5000 + Number(others._sum.reservedBytes ?? 0n),
      };
      assert.equal(await refusal(reserve(users[1]!, tight)), "NO_SPACE");
      await store.release([a.id]);
      const b = await reserve(users[1]!, tight);
      await store.abort(users[1]!, b.id, NOW);
      await store.abort(users[0]!, a.id, NOW);
    });

    it("findKeptFailedOf: the person's newest FAILED row whose reservation is not released; not another person's, not an active or a released one", async () => {
      const a = await reserve(users[0]!, { reservedBytes: 3000 });
      await store.startProcessing(users[0]!, a.id, NOW, {
        perUser: 1,
        total: 1000,
      });
      // an active upload: nothing kept yet
      assert.equal(await store.findKeptFailedOf(users[0]!), null);
      await store.finish(a.id, "FAILED", NOW, {
        failureCode: "library_unreachable",
      });
      assert.equal((await store.findKeptFailedOf(users[0]!))?.id, a.id);
      assert.equal(await store.findKeptFailedOf(users[1]!), null);
      // the newest of two: a second FAILED one a minute later wins
      const b = await reserve(users[0]!, { reservedBytes: 3000 });
      await store.startProcessing(users[0]!, b.id, NOW, {
        perUser: 1,
        total: 1000,
      });
      await store.finish(b.id, "FAILED", new Date(NOW.getTime() + 60_000), {
        failureCode: "cleaner_failed",
      });
      assert.equal((await store.findKeptFailedOf(users[0]!))?.id, b.id);
      // the list is the person's kept FAILED rows, the newest first (the service discards all but the first when a new upload starts)
      assert.deepEqual(
        (await store.listKeptFailedOf(users[0]!)).map((r) => r.id),
        [b.id, a.id],
      );
      assert.deepEqual(await store.listKeptFailedOf(users[1]!), []);
      // released by the sweeper: gone from it
      await store.release([a.id, b.id]);
      assert.equal(await store.findKeptFailedOf(users[0]!), null);
      assert.deepEqual(await store.listKeptFailedOf(users[0]!), []);
      await store.abort(users[0]!, a.id, NOW);
      await store.abort(users[0]!, b.id, NOW);
    });

    it("the sweeper's rules: an old UPLOADING row is abandoned, a young one is not; a stale heartbeat fails PROCESSING, a fresh one does not", async () => {
      const old = await reserve(users[0]!);
      const young = await reserve(users[1]!);
      await prisma.mediaVideoUpload.update({
        where: { id: old.id },
        data: { lastActivityAt: new Date(NOW.getTime() - 48 * 3_600_000) },
      });
      const abandoned = await store.abandonUploading(
        new Date(NOW.getTime() - 24 * 3_600_000),
        NOW,
      );
      assert.ok(abandoned.includes(old.id));
      assert.ok(!abandoned.includes(young.id));
      assert.equal(
        (await store.findOwned(users[0]!, old.id))?.state,
        "ABORTED",
      );
      assert.equal(
        (await store.findOwned(users[1]!, young.id))?.state,
        "UPLOADING",
      );
      await store.startProcessing(users[1]!, young.id, NOW, LIM);
      const beforeStale = new Date(NOW.getTime() - 90_000);
      assert.ok(
        !(await store.failStaleProcessing(beforeStale, NOW)).includes(young.id),
        "a fresh heartbeat is left alone",
      );
      await prisma.mediaVideoUpload.update({
        where: { id: young.id },
        data: { heartbeatAt: new Date(NOW.getTime() - 300_000) },
      });
      assert.ok(
        (await store.failStaleProcessing(beforeStale, NOW)).includes(young.id),
      );
      const failed = await store.findOwned(users[1]!, young.id);
      assert.deepEqual(
        [failed?.state, failed?.failureCode],
        ["FAILED", "restart"],
      );
      assert.ok(
        (await store.finishedBefore(new Date(NOW.getTime() + 1000))).includes(
          young.id,
        ),
      );
      assert.equal(
        (
          await store.statesOf([
            young.id,
            "00000000-0000-4000-8000-0000000000aa",
          ])
        ).get(young.id),
        "FAILED",
      );
      await store.abort(users[1]!, young.id, NOW);
    });
  },
);
