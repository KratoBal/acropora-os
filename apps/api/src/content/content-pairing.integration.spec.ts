import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { ContentMirrorRepository } from "./content-mirror.repository.js";
import { ContentMirrorService } from "./content-mirror.service.js";
import { ArticleImageRepository } from "./article-image.repository.js";
import { MirrorImageCopier } from "./content-mirror-image.copier.js";
import { ContentPairingRepository } from "./content-pairing.repository.js";
import { ContentPairingService } from "./content-pairing.service.js";

/*
  PAIRING THE HELD-BACK FACEBOOK POSTS, ON THE DATABASE (B alak, S2b; task tartalom-b-s2b). What turns this red: a held-back post not becoming a
  suggestion on the matching own item; a confirmation not writing the external id (so the next sync would hold the post again); the mirrored TWIN
  not deleted before the id is written (the unique key would refuse the write); a sent post not taking a ready item to SENT with a log line, or a
  SCHEDULED post touching the state or starting our draft fuse (`scheduleAnchoredAt`); a dismissed suggestion coming back, or a post whose only
  candidate was dismissed not being mirrored; the exact-id route needing a confirmation, or pairing a mirrored item, a wrong state or a post that
  another item already carries.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "Pairing a held-back Facebook post, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `${Date.now() % 100_000_000}`;
    const ids = new Set<string>();
    const rowIds: string[] = [];
    // the audit line has a foreign key to a real user: the acting person is one (CI, #3255)
    let actor = "";
    const mirror = new ContentMirrorService(
      new ContentMirrorRepository(),
      new MirrorImageCopier(new ArticleImageRepository()),
    );
    const pairing = new ContentPairingService(new ContentPairingRepository());
    const day = (n: number) =>
      new Date(`2032-03-${String(n).padStart(2, "0")}T10:00:00.000Z`);
    const post = (n: number, d: number, over: Record<string, unknown> = {}) => {
      ids.add(`9${tag}_${n}`);
      return {
        channel: "FACEBOOK_POST" as const,
        externalPostId: `9${tag}_${n}`,
        externalUrl: `https://www.facebook.com/p/9${tag}_${n}`,
        title: `${tag} poszt ${n}`,
        body: `szöveg ${n}`,
        state: "SENT" as const,
        at: day(d),
        ...over,
      };
    };
    const own = async (title: string, data: Record<string, unknown>) => {
      const row = await prisma.contentItem.create({
        data: {
          title: `${tag} ${title}`,
          channel: "FACEBOOK_POST",
          ...data,
        } as never,
        select: { id: true },
      });
      rowIds.push(row.id);
      return row.id;
    };
    const item = (id: string) =>
      prisma.contentItem.findUniqueOrThrow({
        where: { id },
        include: { stateEvents: true },
      });
    const pending = (contentId: string) =>
      prisma.contentPairingSuggestion.findMany({
        where: { contentId, status: "PENDING" },
      });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      actor = (
        await prisma.user.create({
          data: {
            email: `${tag}-pairing-actor@example.invalid`,
            displayName: `${tag} actor`,
            role: "MANAGER",
          },
          select: { id: true },
        })
      ).id;
    });
    after(async () => {
      const mirrored = await prisma.contentItem.findMany({
        where: { externalPostId: { in: [...ids] } },
        select: { id: true },
      });
      const all = [...rowIds, ...mirrored.map((row) => row.id)];
      await prisma.contentPairingSuggestion.deleteMany({
        where: { contentId: { in: all } },
      });
      await prisma.contentStateEvent.deleteMany({
        where: { contentId: { in: all } },
      });
      await prisma.auditLog.deleteMany({
        where: { entityType: "ContentItem", entityId: { in: all } },
      });
      await prisma.contentItem.deleteMany({ where: { id: { in: all } } });
      await prisma.user.deleteMany({ where: { id: actor } });
      nincsMaradek([
        {
          nev: "ContentItem (pairing test)",
          darab: await prisma.contentItem.count({ where: { id: { in: all } } }),
        },
        {
          nev: "ContentPairingSuggestion (pairing test)",
          darab: await prisma.contentPairingSuggestion.count({
            where: { contentId: { in: all } },
          }),
        },
      ]);
    });

    it("a held-back post becomes a suggestion on the matching own item, and a person's confirmation pairs it: the id is written, the ready item goes SENT with a log line, the suggestion is gone and the next sync skips it as an own post", async () => {
      const ready = await own("kész", {
        state: "READY_TO_SEND",
        plannedFor: day(5),
      });
      const farAway = await own("másik nap", { state: "SENT", sentAt: day(9) });
      const result = await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(1, 5)],
        actorUserId: actor,
      });
      assert.equal(result.results[0]?.outcome, "skipped_possible_own");
      const suggestions = await pending(ready);
      assert.equal(suggestions.length, 1);
      assert.equal(suggestions[0]?.postTitle, `${tag} poszt 1`);
      assert.equal((await pending(farAway)).length, 0);

      const outcome = await pairing.confirm({
        contentId: ready,
        suggestionId: suggestions[0]!.id,
        actorUserId: actor,
      });
      assert.deepEqual(outcome, { outcome: "paired" });
      const after = await item(ready);
      assert.equal(after.externalPostId, `9${tag}_1`);
      assert.equal(after.state, "SENT");
      assert.equal(after.sentAt?.toISOString(), day(5).toISOString());
      assert.ok(
        after.stateEvents.some(
          (event) =>
            event.fromState === "READY_TO_SEND" && event.toState === "SENT",
        ),
      );
      assert.equal((await pending(ready)).length, 0);
      const again = await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(1, 5)],
        actorUserId: actor,
      });
      assert.equal(again.results[0]?.outcome, "skipped_own");
    });

    it("two posts on one day and one own item: confirming A leaves NO pending suggestion on the item (B's is removed with it), and B is created as a mirror on the next sync (barracuda, #3255)", async () => {
      const x = await own("két poszt egy tétel", {
        state: "SENT",
        sentAt: day(26),
      });
      const held = await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(30, 26), post(31, 26)],
        actorUserId: actor,
      });
      assert.deepEqual(
        held.results.map((r) => r.outcome),
        ["skipped_possible_own", "skipped_possible_own"],
      );
      const suggestions = await pending(x);
      assert.equal(suggestions.length, 2);
      const forA = suggestions.find(
        (row) => row.externalPostId === `9${tag}_30`,
      )!;
      await pairing.confirm({
        contentId: x,
        suggestionId: forA.id,
        actorUserId: actor,
      });
      assert.equal(
        (await pending(x)).length,
        0,
        "no stale suggestion is left on the paired item",
      );
      const next = await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(30, 26), post(31, 26)],
        actorUserId: actor,
      });
      assert.deepEqual(
        next.results.map((r) => r.outcome),
        ["skipped_own", "created"],
      );
      assert.equal(
        (
          await prisma.contentItem.findFirstOrThrow({
            where: { externalPostId: `9${tag}_31` },
          })
        ).origin,
        "MIRROR",
      );
    });

    it("confirming a suggestion that was dismissed in the meantime is refused inside the transaction", async () => {
      const y = await own("közben elutasítva", {
        state: "SENT",
        sentAt: day(27),
      });
      await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(32, 27)],
        actorUserId: actor,
      });
      const [suggestion] = await pending(y);
      await prisma.contentPairingSuggestion.update({
        where: { id: suggestion!.id },
        data: { status: "DISMISSED" },
      });
      await assert.rejects(
        () =>
          new ContentPairingRepository().pair({
            contentId: y,
            suggestionId: suggestion!.id,
            actorUserId: actor,
            how: "x",
            post: {
              channel: "FACEBOOK_POST",
              externalPostId: `9${tag}_32`,
              externalUrl: null,
              state: "SENT",
              at: day(27),
            },
          }),
        ConflictException,
      );
      assert.equal((await item(y)).externalPostId, null);
    });

    it("a SCHEDULED post pairs without changing the item's state and without touching our draft fuse", async () => {
      const anchored = new Date("2032-03-01T08:00:00.000Z");
      const scheduled = await own("ütemezett", {
        state: "SCHEDULED",
        scheduledFor: day(12),
        scheduleAnchoredAt: anchored,
      });
      await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(2, 12, { state: "SCHEDULED" })],
        actorUserId: actor,
      });
      const [suggestion] = await pending(scheduled);
      await pairing.confirm({
        contentId: scheduled,
        suggestionId: suggestion!.id,
        actorUserId: actor,
      });
      const after = await item(scheduled);
      assert.equal(after.externalPostId, `9${tag}_2`);
      assert.equal(after.state, "SCHEDULED");
      assert.equal(
        after.scheduleAnchoredAt?.toISOString(),
        anchored.toISOString(),
      );
      assert.equal(after.sentAt, null);
    });

    it("an existing mirrored twin is deleted first, so the unique key does not stop the write", async () => {
      const sent = await own("iker előtte", { state: "SENT", sentAt: day(15) });
      // the twin exists already (created before the own item was there)
      await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(3, 15)],
        actorUserId: actor,
      });
      const twin = await prisma.contentItem.findFirst({
        where: { externalPostId: `9${tag}_3`, origin: "MIRROR" },
      });
      if (!twin) {
        // the own item is already there, so the sync held the post back: make the twin by hand (an older run)
        await prisma.contentItem.create({
          data: {
            title: `${tag} iker`,
            channel: "FACEBOOK_POST",
            origin: "MIRROR",
            state: "SENT",
            externalPostId: `9${tag}_3`,
            sentAt: day(15),
          },
        });
      }
      const [suggestion] = await pending(sent).then((rows) =>
        rows.length ? rows : [],
      );
      const suggestionId =
        suggestion?.id ??
        (
          await prisma.contentPairingSuggestion.create({
            data: {
              contentId: sent,
              channel: "FACEBOOK_POST",
              externalPostId: `9${tag}_3`,
              postTitle: "x",
              postState: "SENT",
              postAt: day(15),
            },
          })
        ).id;
      await pairing.confirm({
        contentId: sent,
        suggestionId,
        actorUserId: actor,
      });
      assert.equal(
        await prisma.contentItem.count({
          where: { externalPostId: `9${tag}_3`, origin: "MIRROR" },
        }),
        0,
        "the twin is gone",
      );
      assert.equal((await item(sent)).externalPostId, `9${tag}_3`);
    });

    it("a dismissed suggestion does not come back, and a post whose only candidate was dismissed is mirrored on the next sync", async () => {
      const only = await own("csak jelölt", { state: "SENT", sentAt: day(18) });
      await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(4, 18)],
        actorUserId: actor,
      });
      const [suggestion] = await pending(only);
      assert.deepEqual(
        await pairing.dismiss({
          contentId: only,
          suggestionId: suggestion!.id,
          actorUserId: actor,
        }),
        { dismissed: true },
      );
      await assert.rejects(
        () =>
          pairing.dismiss({
            contentId: only,
            suggestionId: suggestion!.id,
            actorUserId: actor,
          }),
        ConflictException,
      );
      const next = await mirror.sync({
        channel: "FACEBOOK_POST",
        items: [post(4, 18)],
        actorUserId: actor,
      });
      assert.equal(next.results[0]?.outcome, "created");
      assert.equal((await pending(only)).length, 0);
      assert.equal(
        (
          await prisma.contentItem.findFirstOrThrow({
            where: { externalPostId: `9${tag}_4` },
          })
        ).origin,
        "MIRROR",
      );
    });

    it("the exact pair needs no confirmation, is idempotent for the same post, and refuses a mirrored item, a draft, another post and a post another item carries", async () => {
      const exact = await own("pontos", { state: "SENT", sentAt: day(21) });
      const exactPost = post(5, 21);
      const first = await pairing.pairExact({
        contentId: exact,
        actorUserId: actor,
        post: exactPost,
      });
      assert.deepEqual(first, { outcome: "paired" });
      assert.deepEqual(
        await pairing.pairExact({
          contentId: exact,
          actorUserId: actor,
          post: exactPost,
        }),
        { outcome: "already_paired" },
      );
      await assert.rejects(
        () =>
          pairing.pairExact({
            contentId: exact,
            actorUserId: actor,
            post: post(6, 21),
          }),
        ConflictException,
      );

      const draft = await own("vázlat", { state: "DRAFTING" });
      await assert.rejects(
        () =>
          pairing.pairExact({
            contentId: draft,
            actorUserId: actor,
            post: post(7, 21),
          }),
        ConflictException,
      );

      const mirrored = await prisma.contentItem.create({
        data: {
          title: `${tag} tükör`,
          channel: "FACEBOOK_POST",
          origin: "MIRROR",
          state: "SENT",
          externalPostId: `9${tag}_8`,
        },
        select: { id: true },
      });
      ids.add(`9${tag}_8`);
      await assert.rejects(
        () =>
          pairing.pairExact({
            contentId: mirrored.id,
            actorUserId: actor,
            post: post(9, 21),
          }),
        ConflictException,
      );

      const other = await own("másik", { state: "SENT", sentAt: day(21) });
      await assert.rejects(
        () =>
          pairing.pairExact({
            contentId: other,
            actorUserId: actor,
            post: exactPost,
          }),
        ConflictException,
      );
    });
  },
);
