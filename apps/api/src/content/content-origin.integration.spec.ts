import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { MIRROR_READONLY_MESSAGE } from "./content-origin.js";
import { ContentRepository } from "./content.repository.js";
import { ContentService } from "./content.service.js";

/*
  THE MIRRORED ITEM ON THE DATABASE (Tartalom menüpont, B alak, S0; task tartalom-b-s0). What turns this red: the migration not giving the
  old and the plain new rows `OWN`; a state move or a text revision that writes a mirrored row (the second layer: the `where` says
  `origin: OWN`, so the write counts 0 and the row, its state and its log stay as they were); the service not refusing with the reason; a
  mirrored item in the approval count, in the approval's waiting-since list, or in the lists of what waits for me.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "A mirrored content item, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `tbs0-int-${Date.now() % 1_000_000}`;
    const items: string[] = [];
    let own = "";
    let mirrorSent = "";
    let mirrorWaiting = "";
    const repository = new ContentRepository();
    const service = new ContentService(repository);

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const make = async (data: {
        title: string;
        state: "DRAFTING" | "SENT" | "AWAITING_APPROVAL";
        origin?: "OWN" | "MIRROR";
      }) =>
        (
          await prisma.contentItem.create({
            data: {
              title: `${tag} ${data.title}`,
              channel: "FACEBOOK_POST",
              state: data.state,
              ...(data.origin ? { origin: data.origin } : {}),
            },
            select: { id: true },
          })
        ).id;
      // no `origin` given: the column's default is what is under test
      own = await make({ title: "own", state: "DRAFTING" });
      mirrorSent = await make({
        title: "mirror sent",
        state: "SENT",
        origin: "MIRROR",
      });
      // a mirrored row in a WAITING state cannot be made by the intended writers, but the lists must hold even if one exists
      mirrorWaiting = await make({
        title: "mirror waiting",
        state: "AWAITING_APPROVAL",
        origin: "MIRROR",
      });
      items.push(own, mirrorSent, mirrorWaiting);
    });

    after(async () => {
      await prisma.contentStateEvent.deleteMany({
        where: { contentId: { in: items } },
      });
      await prisma.contentComment.deleteMany({
        where: { contentId: { in: items } },
      });
      await prisma.contentItem.deleteMany({ where: { id: { in: items } } });
      nincsMaradek([
        {
          nev: "ContentItem (origin test)",
          darab: await prisma.contentItem.count({
            where: { id: { in: items } },
          }),
        },
      ]);
    });

    const originOf = async (id: string) =>
      (
        await prisma.contentItem.findUniqueOrThrow({
          where: { id },
          select: { origin: true },
        })
      ).origin;

    it("a row made without an origin is OWN, and the mirrored ones are MIRROR", async () => {
      assert.equal(await originOf(own), "OWN");
      assert.equal(await originOf(mirrorSent), "MIRROR");
    });

    it("a state move on a mirrored row writes nothing: no new state, no log line", async () => {
      const moved = await repository.moveState({
        id: mirrorWaiting,
        from: "AWAITING_APPROVAL",
        to: "READY_TO_SEND",
        actorUserId: "nobody",
      });
      assert.equal(moved, false);
      const row = await prisma.contentItem.findUniqueOrThrow({
        where: { id: mirrorWaiting },
        select: { state: true },
      });
      assert.equal(row.state, "AWAITING_APPROVAL");
      assert.equal(
        await prisma.contentStateEvent.count({
          where: { contentId: mirrorWaiting },
        }),
        0,
      );
    });

    it("an OWN row of the same kind still moves, so the refusal above is the origin and not the setup", async () => {
      assert.equal(
        await repository.moveState({
          id: own,
          from: "DRAFTING",
          to: "AWAITING_REVIEW",
          actorUserId: "nobody",
        }),
        true,
      );
    });

    it("a text revision on a mirrored row writes nothing", async () => {
      const revised = await repository.reviseText({
        id: mirrorWaiting,
        allowedStates: ["AWAITING_APPROVAL"],
        data: { title: "changed" },
        note: { authorId: "nobody", body: "x" },
      });
      assert.equal(revised, false);
      const row = await prisma.contentItem.findUniqueOrThrow({
        where: { id: mirrorWaiting },
        select: { title: true },
      });
      assert.equal(row.title, `${tag} mirror waiting`);
      assert.equal(
        await prisma.contentComment.count({
          where: { contentId: mirrorWaiting },
        }),
        0,
      );
    });

    it("the service refuses a move and a comment on a mirrored item with the reason", async () => {
      await assert.rejects(
        () =>
          service.move({
            id: mirrorSent,
            from: "SENT",
            to: "DRAFTING",
            actorCanApprove: true,
            actorUserId: "nobody",
          }),
        (error) =>
          error instanceof ConflictException &&
          error.message === MIRROR_READONLY_MESSAGE,
      );
      await assert.rejects(
        () =>
          service.comment({
            contentId: mirrorSent,
            authorId: "nobody",
            body: "hi",
          }),
        (error) => error instanceof ConflictException,
      );
    });

    it("a mirrored item waiting for approval is in no count and in no list of what waits for someone", async () => {
      const ownWaiting = await prisma.contentItem.create({
        data: {
          title: `${tag} own waiting`,
          channel: "FACEBOOK_POST",
          state: "AWAITING_APPROVAL",
        },
        select: { id: true },
      });
      items.push(ownWaiting.id);
      const lists = [
        await service.waitingForMe("approver", "nobody"),
        (await service.waitingOnMe({ userId: "nobody", canApprove: true }))
          .items,
      ];
      for (const list of lists) {
        const ids = list.map((row) => row.id);
        assert.ok(ids.includes(ownWaiting.id), "the OWN item waits");
        assert.ok(!ids.includes(mirrorWaiting), "the mirrored one does not");
      }
      const waitingSince = await repository.awaitingApprovalSince();
      const count = await repository.countAwaitingApproval();
      // the count and the since-list are the same set, and the mirrored row is not in it: all rows in the state are the OWN ones plus the one mirrored
      assert.equal(count, waitingSince.length);
      const withMirrorToo = await prisma.contentItem.count({
        where: { state: "AWAITING_APPROVAL" },
      });
      assert.equal(withMirrorToo, count + 1);
    });

    it("the detail still SEES the mirrored item, with no move on it", async () => {
      const detail = await service.detail(mirrorSent);
      assert.equal(detail.origin, "MIRROR");
      assert.deepEqual(detail.moves, []);
    });
  },
);
