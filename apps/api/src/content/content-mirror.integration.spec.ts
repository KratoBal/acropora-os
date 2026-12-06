import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { MIRROR_VANISHED_REASON } from "./content-mirror.js";
import { ContentMirrorRepository } from "./content-mirror.repository.js";
import { ContentMirrorService } from "./content-mirror.service.js";

/*
  THE FACEBOOK MIRROR ON THE DATABASE (Tartalom menüpont, B alak, S2; task tartalom-b-s2). What turns this red: the migration not giving the
  (channel, external id) pair its unique key (two runs at once would write two rows); the CHECK missing, so a mirrored row could be an
  article or a teaching source (whose body another table carries, and whose edit paths look at channel and state, not origin); a second
  identical run writing again; an OWN row with the same external id rewritten by the mirror; the repository's write reaching an OWN row;
  a vanished scheduled post not discarded on a complete read, discarded on an incomplete one, or discarded without the reason and the log line.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "The Facebook mirror, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `${Date.now() % 100_000_000}`;
    const id = (n: number) => `9${tag}_${n}`;
    const ids = new Set<string>();
    const repository = new ContentMirrorRepository();
    const service = new ContentMirrorService(repository);
    const at = new Date("2031-06-01T10:00:00.000Z");
    const post = (n: number, over: Record<string, unknown> = {}) => {
      ids.add(id(n));
      return {
        channel: "FACEBOOK_POST" as const,
        externalPostId: id(n),
        externalUrl: `https://www.facebook.com/p/${id(n)}`,
        title: `${tag} poszt ${n}`,
        body: `szöveg ${n}`,
        state: "SENT" as const,
        at,
        ...over,
      };
    };
    const rowOf = (n: number) =>
      prisma.contentItem.findFirst({
        where: { channel: "FACEBOOK_POST", externalPostId: id(n) },
        include: { stateEvents: true },
      });

    before(() => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
    });

    after(async () => {
      const rows = await prisma.contentItem.findMany({
        where: { externalPostId: { in: [...ids] } },
        select: { id: true },
      });
      const rowIds = rows.map((row) => row.id);
      await prisma.contentStateEvent.deleteMany({
        where: { contentId: { in: rowIds } },
      });
      await prisma.contentItem.deleteMany({ where: { id: { in: rowIds } } });
      nincsMaradek([
        {
          nev: "ContentItem (mirror test)",
          darab: await prisma.contentItem.count({
            where: { externalPostId: { in: [...ids] } },
          }),
        },
      ]);
    });

    it("creates a mirrored row with its dates and one log line, and a second identical run is unchanged and writes nothing", async () => {
      const items = [
        post(1),
        post(2, {
          state: "SCHEDULED",
          at: new Date("2031-06-20T08:00:00.000Z"),
        }),
      ];
      const first = await service.sync({
        channel: "FACEBOOK_POST",
        items,
        actorUserId: "nobody",
      });
      assert.deepEqual(first.counts, {
        created: 2,
        updated: 0,
        unchanged: 0,
        skipped_own: 0,
        failed: 0,
      });
      const sent = await rowOf(1);
      assert.equal(sent?.origin, "MIRROR");
      assert.equal(sent?.state, "SENT");
      assert.equal(sent?.sentAt?.toISOString(), at.toISOString());
      assert.equal(sent?.scheduledFor, null);
      assert.equal(sent?.stateEvents.length, 1);
      const scheduled = await rowOf(2);
      assert.equal(scheduled?.state, "SCHEDULED");
      assert.equal(scheduled?.sentAt, null);
      assert.equal(
        scheduled?.scheduledFor?.toISOString(),
        "2031-06-20T08:00:00.000Z",
      );
      const stamp = sent!.updatedAt.getTime();
      const second = await service.sync({
        channel: "FACEBOOK_POST",
        items,
        actorUserId: "nobody",
      });
      assert.deepEqual(second.counts, {
        created: 0,
        updated: 0,
        unchanged: 2,
        skipped_own: 0,
        failed: 0,
      });
      assert.equal(
        (await rowOf(1))!.updatedAt.getTime(),
        stamp,
        "an unchanged row is not written",
      );
    });

    it("a changed text is an update, and scheduled turning sent is logged", async () => {
      const result = await service.sync({
        channel: "FACEBOOK_POST",
        items: [
          post(1, { title: `${tag} új cím` }),
          post(2, { state: "SENT", at: new Date("2031-06-20T08:00:05.000Z") }),
        ],
        actorUserId: "nobody",
      });
      assert.deepEqual(result.counts, {
        created: 0,
        updated: 2,
        unchanged: 0,
        skipped_own: 0,
        failed: 0,
      });
      assert.equal((await rowOf(1))?.title, `${tag} új cím`);
      const turned = await rowOf(2);
      assert.equal(turned?.state, "SENT");
      assert.deepEqual(
        turned?.stateEvents.map((event) => event.toState).sort(),
        ["SCHEDULED", "SENT"],
      );
    });

    it("an OWN row with the same external id is skipped and stays as it was, and the repository's write does not reach it", async () => {
      ids.add(id(3));
      const own = await prisma.contentItem.create({
        data: {
          title: `${tag} saját`,
          channel: "FACEBOOK_POST",
          state: "SENT",
          externalPostId: id(3),
        },
        select: { id: true },
      });
      const result = await service.sync({
        channel: "FACEBOOK_POST",
        items: [post(3, { title: `${tag} idegen cím` })],
        actorUserId: "nobody",
      });
      assert.equal(result.results[0]?.outcome, "skipped_own");
      assert.equal((await rowOf(3))?.title, `${tag} saját`);
      assert.equal(
        await repository.update({
          id: own.id,
          data: { title: "x" },
          stateChange: null,
          actorUserId: "nobody",
        }),
        false,
      );
      assert.equal((await rowOf(3))?.title, `${tag} saját`);
    });

    it("the unique key refuses a second row for the same (channel, external id), and many OWN rows without one are fine", async () => {
      await assert.rejects(() =>
        prisma.contentItem.create({
          data: {
            title: "dup",
            channel: "FACEBOOK_POST",
            externalPostId: id(1),
          },
        }),
      );
      const plain = [
        await prisma.contentItem.create({
          data: { title: `${tag} sima 1`, channel: "FACEBOOK_POST" },
          select: { id: true },
        }),
        await prisma.contentItem.create({
          data: { title: `${tag} sima 2`, channel: "FACEBOOK_POST" },
          select: { id: true },
        }),
      ];
      await prisma.contentItem.deleteMany({
        where: { id: { in: plain.map((row) => row.id) } },
      });
    });

    it("the CHECK keeps a mirrored row off the article, teaching source and video script channels, and lets the OWN ones be", async () => {
      for (const channel of [
        "ARTICLE",
        "TEACHING_SOURCE",
        "VIDEO_SCRIPT",
      ] as const)
        await assert.rejects(
          () =>
            prisma.contentItem.create({
              data: {
                title: `${tag} tükör ${channel}`,
                channel,
                origin: "MIRROR",
              },
            }),
          `a mirrored ${channel} row must be refused`,
        );
      const own = await prisma.contentItem.create({
        data: { title: `${tag} saját cikk`, channel: "ARTICLE" },
        select: { id: true },
      });
      await prisma.contentItem.delete({ where: { id: own.id } });
    });

    it("an incomplete read discards nothing, a complete one discards exactly the scheduled mirrors it did not see, with the reason and the log", async () => {
      await service.sync({
        channel: "FACEBOOK_POST",
        items: [
          post(4, {
            state: "SCHEDULED",
            at: new Date("2031-07-01T08:00:00.000Z"),
          }),
          post(5, {
            state: "SCHEDULED",
            at: new Date("2031-07-02T08:00:00.000Z"),
          }),
        ],
        actorUserId: "nobody",
      });
      const incomplete = await service.reconcileScheduled({
        channel: "FACEBOOK_POST",
        complete: false,
        seenIds: [id(4)],
        actorUserId: "nobody",
      });
      assert.deepEqual(incomplete, { complete: false, discarded: 0 });
      assert.equal((await rowOf(5))?.state, "SCHEDULED");
      // every other scheduled mirror of the database is "not seen" too: the seen list carries them, as the exporter's list would
      const others = (
        await repository.scheduledMirrors("FACEBOOK_POST")
      ).flatMap((row) => (row.externalPostId ? [row.externalPostId] : []));
      const seen = others.filter((external) => external !== id(5));
      const complete = await service.reconcileScheduled({
        channel: "FACEBOOK_POST",
        complete: true,
        seenIds: seen,
        actorUserId: "nobody",
      });
      assert.deepEqual(complete, { complete: true, discarded: 1 });
      const gone = await rowOf(5);
      assert.equal(gone?.state, "DISCARDED");
      assert.equal(gone?.discardReason, MIRROR_VANISHED_REASON);
      assert.ok(
        gone?.stateEvents.some((event) => event.toState === "DISCARDED"),
      );
      assert.equal((await rowOf(4))?.state, "SCHEDULED");
    });
  },
);
