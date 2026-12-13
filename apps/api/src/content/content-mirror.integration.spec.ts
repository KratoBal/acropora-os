import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { prismaHomepageSource } from "../integrations/medusa/medusa-homepage-projection.js";
import { ArticleImageRepository } from "./article-image.repository.js";
import { MIRROR_VANISHED_REASON } from "./content-mirror.js";
import { MirrorImageCopier } from "./content-mirror-image.copier.js";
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
    const service = new ContentMirrorService(
      repository,
      new MirrorImageCopier(new ArticleImageRepository()),
    );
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
        skipped_possible_own: 0,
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
        skipped_possible_own: 0,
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
        skipped_possible_own: 0,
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

    it("the twin rule on the database: an own SENT item without an external id on the post's Budapest day blocks the mirror (nothing written), another day or a draft does not", async () => {
      const ownSent = await prisma.contentItem.create({
        data: {
          title: `${tag} saját kiküldött`,
          channel: "FACEBOOK_POST",
          state: "SENT",
          sentAt: new Date("2031-08-10T16:00:00.000Z"),
        },
        select: { id: true },
      });
      const ownDraft = await prisma.contentItem.create({
        data: {
          title: `${tag} saját vázlat`,
          channel: "FACEBOOK_POST",
          state: "DRAFTING",
          plannedFor: new Date("2031-08-12T10:00:00.000Z"),
        },
        select: { id: true },
      });
      const ownOtherDay = await prisma.contentItem.create({
        data: {
          title: `${tag} másik nap`,
          channel: "FACEBOOK_POST",
          state: "SENT",
          sentAt: new Date("2031-08-14T10:00:00.000Z"),
        },
        select: { id: true },
      });
      try {
        const result = await service.sync({
          channel: "FACEBOOK_POST",
          items: [
            post(20, { at: new Date("2031-08-10T09:00:00.000Z") }),
            post(21, { at: new Date("2031-08-12T09:00:00.000Z") }),
            post(22, { at: new Date("2031-08-13T09:00:00.000Z") }),
          ],
          actorUserId: "nobody",
        });
        assert.deepEqual(
          result.results.map((r) => r.outcome),
          ["skipped_possible_own", "created", "created"],
        );
        assert.equal(await rowOf(20), null, "no twin of the own sent post");
        assert.equal(
          (await rowOf(21))?.origin,
          "MIRROR",
          "a draft is not a posted twin candidate",
        );
        assert.equal(
          (await rowOf(22))?.origin,
          "MIRROR",
          "another day is not a twin candidate",
        );
        // and a second run: the same answer (the skipped one stays skipped, the created ones are unchanged)
        const again = await service.sync({
          channel: "FACEBOOK_POST",
          items: [
            post(20, { at: new Date("2031-08-10T09:00:00.000Z") }),
            post(21, { at: new Date("2031-08-12T09:00:00.000Z") }),
            post(22, { at: new Date("2031-08-13T09:00:00.000Z") }),
          ],
          actorUserId: "nobody",
        });
        assert.deepEqual(
          again.results.map((r) => r.outcome),
          ["skipped_possible_own", "unchanged", "unchanged"],
        );
      } finally {
        await prisma.contentItem.deleteMany({
          where: { id: { in: [ownSent.id, ownDraft.id, ownOtherDay.id] } },
        });
      }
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
    /*
      THE POST'S IMAGE ON THE DATABASE (os-friss-a-boltbol). What turns this red: the migration not adding the two columns; the stored image
      id or source key not written, or not replaced by another address; the projection's query (tag, image, age, Facebook link) missing the
      row or taking an untagged one. The copy itself is a stand-in here: the download and the inspection are the unit spec's.
    */
    it("stores the image id and source key, replaces them for another address, and the homepage source reads the tagged post back", async () => {
      const copied: string[] = [];
      const withImages = new ContentMirrorService(repository, {
        copy: async (url: string) => {
          copied.push(url);
          return `img${tag}x${copied.length}`;
        },
      } as unknown as MirrorImageCopier);
      const recent = new Date(Date.now() - 86_400_000);
      const pic = (name: string) =>
        `https://scontent.xx.fbcdn.net/v/${name}_n.jpg?oe=1`;
      const sync = (items: ReturnType<typeof post>[]) =>
        withImages.sync({
          channel: "FACEBOOK_POST",
          items,
          actorUserId: "nobody",
        });
      await sync([
        {
          ...post(40, { body: `${tag} friss #acroporafriss`, at: recent }),
          imageUrl: pic("a"),
        } as never,
        {
          ...post(41, { body: `${tag} címke nélkül`, at: recent }),
          imageUrl: pic("c"),
        } as never,
      ]);
      const first = await rowOf(40);
      await sync([
        {
          ...post(40, { body: `${tag} friss #acroporafriss`, at: recent }),
          imageUrl: pic("b"),
        } as never,
      ]);
      const second = await rowOf(40);
      const untagged = await rowOf(41);
      const env = {
        base: process.env.ARTICLE_IMAGE_PUBLIC_BASE_URL,
        hosts: process.env.RICH_TEXT_IMAGE_HOSTS,
      };
      process.env.ARTICLE_IMAGE_PUBLIC_BASE_URL = "https://api.example.test";
      process.env.RICH_TEXT_IMAGE_HOSTS = "api.example.test";
      let records: Awaited<
        ReturnType<NonNullable<typeof prismaHomepageSource.freshPosts>>
      > = [];
      try {
        records = await prismaHomepageSource.freshPosts!();
      } finally {
        for (const [key, value] of [
          ["ARTICLE_IMAGE_PUBLIC_BASE_URL", env.base],
          ["RICH_TEXT_IMAGE_HOSTS", env.hosts],
        ] as const)
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
      }
      const ours = records.filter(
        (r) => r.url.endsWith(id(40)) || r.url.endsWith(id(41)),
      );
      assert.deepEqual(
        {
          copied: copied.length,
          first: [first?.mirrorImageId, first?.mirrorImageSource],
          second: [second?.mirrorImageId, second?.mirrorImageSource],
          untagged: [untagged?.mirrorImageId ?? null],
          ours: ours.map((r) => [r.url.endsWith(id(40)), r.image_url, r.text]),
        },
        {
          copied: 2,
          first: [`img${tag}x1`, "scontent.xx.fbcdn.net/v/a_n.jpg"],
          second: [`img${tag}x2`, "scontent.xx.fbcdn.net/v/b_n.jpg"],
          untagged: [null],
          ours: [
            [
              true,
              `https://api.example.test/public/article-images/img${tag}x2`,
              `${tag} friss`,
            ],
          ],
        },
      );
    });
  },
);
