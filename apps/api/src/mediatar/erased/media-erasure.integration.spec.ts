import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import {
  ERASURE_TASK_SOURCE,
  MEDIA_ERASURE_AUDIT_ACTION,
  MEDIA_ERASURE_DONE_AUDIT_ACTION,
  MediaErasureRepository,
} from "./media-erasure.repository.js";

/*
  AN ERASURE REQUEST'S TRANSACTION, ON THE DATABASE (os-mediatar-eltunt-kepek PR 3b). What turns this red: the request row or the erased
  rows not written; any of a picture's rows left (facts, tags of every kind, runs, links to records, album memory, missing rows), or
  another picture's touched; a share link that showed the picture keeping its description, album name or collection name, or the
  picture in its list; its log lines keeping the names (the ids stay); an unrelated link touched; a revoked link offered for revoking
  again; no audit row; a task made twice for the same reference. The preview's side: a table left out of a picture's traces, or another
  picture's rows counted for it.

  Every row is this test's own (ids with the run's prefix), so other rows of a shared database do not count.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "Erasure requests, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const run = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const repo = new MediaErasureRepository();
    const asset = (n: string) => `0000${run}-0000-4000-8000-0000000007${n}`;
    const P1 = asset("01");
    const P2 = asset("02");
    const X = asset("0f");
    const A1 = `0000${run}-0000-4000-8000-0000000008a1`;
    const ASSETS = [P1, P2, X];
    const users: string[] = [];
    const links: Record<string, string> = {};
    let requestId = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const n of [1, 2])
        users.push(
          (
            await prisma.user.create({
              data: {
                email: `${run}-torles-${n}@example.invalid`,
                displayName: `${run} torles ${n}`,
                role: "ADMIN",
              },
              select: { id: true },
            })
          ).id,
        );
      for (const assetId of [P1, P2, X]) {
        await prisma.mediaAssetFact.create({
          data: { assetId, fileName: `${assetId}.jpg`, takenAt: null },
        });
        await prisma.mediaAssetTag.createMany({
          data: [
            { assetId, kind: "TAXON", key: "ACROPORA", source: "HUMAN" },
            {
              assetId,
              kind: "TAXON",
              key: "ACROPORA",
              source: "AI",
              rejectedAt: new Date(),
            },
            { assetId, kind: "SCENE", key: "AKVARIUM", source: "AI" },
          ],
        });
        await prisma.mediaTaggingRun.create({
          data: {
            assetId,
            model: "m",
            promptVersion: "v1",
            imageSize: "s",
            detail: "low",
            status: "DONE",
            answerKeys: [],
          },
        });
        await prisma.mediaLink.create({
          data: {
            assetId,
            subjectType: "SERVICE_JOB",
            subjectId: `job-${run}`,
          },
        });
        await prisma.mediaAssetAlbumSeen.create({
          data: { assetId, albumId: A1, seenAt: new Date() },
        });
        await prisma.mediaAssetMissing.create({
          data: { assetId, firstSeenAt: new Date(), lastSeenAt: new Date() },
        });
      }
      const link = async (key: string, data: Record<string, unknown>) => {
        links[key] = (
          await prisma.mediaShareLink.create({
            data: {
              immichLinkId: `${run}-${key}`,
              immichKey: `${run}-${key}-key`,
              expiresAt: new Date(Date.now() + 86_400_000),
              createdById: users[1]!,
              assetIds: [],
              ...data,
            },
            select: { id: true },
          })
        ).id;
        await prisma.mediaShareEvent.create({
          data: {
            linkId: links[key]!,
            kind: "CREATED",
            assetIds: (data.assetIds as string[]) ?? [],
            albumName: (data.albumName as string) ?? null,
            collectionName: (data.collectionName as string) ?? null,
          },
        });
      };
      // a list link naming P1 with free text; an album link of an album P1 is in; an unrelated link; a revoked link naming P2
      await link("list", {
        assetIds: [P1, X],
        description: "Kovács Béla képei",
        collectionName: "Béla gyűjteménye",
      });
      await link("album", { albumId: A1, albumName: "Béla akváriuma" });
      await link("other", { assetIds: [X], description: "marad" });
      await link("revoked", {
        assetIds: [P2],
        description: "régi",
        revokedAt: new Date(),
      });
    });

    after(async () => {
      const where = { assetId: { in: ASSETS } };
      const linkIds = Object.values(links);
      await prisma.task.deleteMany({
        where: { source: ERASURE_TASK_SOURCE, sourceRef: { contains: run } },
      });
      await prisma.mediaShareEvent.deleteMany({
        where: { linkId: { in: linkIds } },
      });
      await prisma.mediaShareLink.deleteMany({
        where: { id: { in: linkIds } },
      });
      for (const model of [
        "mediaAssetFact",
        "mediaAssetTag",
        "mediaTaggingRun",
        "mediaLink",
        "mediaAssetAlbumSeen",
        "mediaAssetMissing",
        "mediaAssetErased",
      ] as const)
        await (
          prisma[model] as unknown as {
            deleteMany: (a: unknown) => Promise<unknown>;
          }
        ).deleteMany({ where });
      if (requestId) {
        await prisma.task.deleteMany({
          where: {
            source: ERASURE_TASK_SOURCE,
            sourceRef: `erasure:${requestId}`,
          },
        });
        await prisma.auditLog.deleteMany({
          where: {
            action: MEDIA_ERASURE_DONE_AUDIT_ACTION,
            entityId: requestId,
          },
        });
        await prisma.auditLog.deleteMany({
          where: { action: MEDIA_ERASURE_AUDIT_ACTION, entityId: requestId },
        });
        await prisma.mediaErasureRequest.deleteMany({
          where: { id: requestId },
        });
      }
      await prisma.user.deleteMany({ where: { id: { in: users } } });
      nincsMaradek([
        {
          nev: "MediaErasureRequest (a teszt kérése)",
          darab: requestId
            ? await prisma.mediaErasureRequest.count({
                where: { id: requestId },
              })
            : 0,
        },
        {
          nev: "MediaAssetErased (a teszt képei)",
          darab: await prisma.mediaAssetErased.count({ where }),
        },
        {
          nev: "MediaShareLink (a teszt linkjei)",
          darab: await prisma.mediaShareLink.count({
            where: { id: { in: linkIds } },
          }),
        },
        {
          nev: "MediaAssetTag (a teszt képei)",
          darab: await prisma.mediaAssetTag.count({ where }),
        },
        {
          nev: "Task (a teszt feladatai)",
          darab: await prisma.task.count({
            where: {
              source: ERASURE_TASK_SOURCE,
              sourceRef: { contains: run },
            },
          }),
        },
        {
          nev: "User (a teszt felhasználói)",
          darab: await prisma.user.count({ where: { id: { in: users } } }),
        },
      ]);
    });

    it("the preview's database side (card e3c2977b): what the OS keeps of a picture, table by table, and the album memory; an id it never saw has nothing", async () => {
      const NONE = asset("0e");
      const traces = await repo.tracesOf([X, NONE]);
      assert.deepEqual(traces.get(X), {
        fileName: `${X}.jpg`,
        facts: 1,
        tags: 3,
        runs: 1,
        links: 1,
        albumSightings: 1,
        missing: 1,
        // the list link and the unrelated one both name X
        shareLinks: 2,
      });
      assert.deepEqual(traces.get(NONE), {
        fileName: null,
        facts: 0,
        tags: 0,
        runs: 0,
        links: 0,
        albumSightings: 0,
        missing: 0,
        shareLinks: 0,
      });
      assert.deepEqual(await repo.albumsSeenOf([X, NONE]), [A1]);
      assert.deepEqual(await repo.albumsSeenOf([]), []);
    });

    it("the transaction: the request and the erased rows; every row of the two pictures gone, the third untouched; one audit row", async () => {
      const done = await repo.erase({
        reference: `T-${run}`,
        assetIds: [P2, P1],
        albumIds: [A1],
        requestedById: users[0]!,
        at: new Date(),
      });
      requestId = done.requestId;
      // the live links that showed a picture (the list naming P1, the album P1 is in), with their maker; the revoked one naming P2 is not offered
      assert.deepEqual(
        done.linksToRevoke.map((l) => [l.id, l.createdById]).sort(),
        [
          [links.list!, users[1]],
          [links.album!, users[1]],
        ].sort(),
      );
      assert.deepEqual(
        {
          ...done.counts,
          shareLinksScrubbed: undefined,
          shareEventsScrubbed: undefined,
        },
        {
          facts: 2,
          tags: 6,
          runs: 2,
          links: 2,
          albumSightings: 2,
          missing: 2,
          shareLinksScrubbed: undefined,
          shareEventsScrubbed: undefined,
        },
      );
      const pending = await prisma.mediaErasureRequest.findUniqueOrThrow({
        where: { id: requestId },
      });
      assert.deepEqual(
        [...pending.linksPending].sort(),
        [links.list!, links.album!].sort(),
        "the links to revoke are on the request in the same transaction",
      );
      const request = await prisma.mediaErasureRequest.findUniqueOrThrow({
        where: { id: requestId },
      });
      assert.deepEqual(
        [request.reference, request.assetIds, request.requestedById],
        [`T-${run}`, [P1, P2].sort(), users[0]],
      );
      assert.equal(
        await prisma.mediaAssetErased.count({
          where: { assetId: { in: [P1, P2] } },
        }),
        2,
      );
      for (const id of [P1, P2]) {
        const where = { assetId: id };
        const left = [
          await prisma.mediaAssetFact.count({ where }),
          await prisma.mediaAssetTag.count({ where }),
          await prisma.mediaTaggingRun.count({ where }),
          await prisma.mediaLink.count({ where }),
          await prisma.mediaAssetAlbumSeen.count({ where }),
          await prisma.mediaAssetMissing.count({ where }),
        ];
        assert.deepEqual(left, [0, 0, 0, 0, 0, 0], id);
      }
      const where = { assetId: X };
      assert.deepEqual(
        [
          await prisma.mediaAssetFact.count({ where }),
          await prisma.mediaAssetTag.count({ where }),
          await prisma.mediaLink.count({ where }),
        ],
        [1, 3, 1],
        "another picture is untouched",
      );
      const audit = await prisma.auditLog.findMany({
        where: { action: MEDIA_ERASURE_AUDIT_ACTION, entityId: requestId },
      });
      assert.equal(audit.length, 1);
      assert.equal(audit[0]!.userId, users[0]);
    });

    it("the share links: free text emptied and the picture taken out of the ones that showed it, the log names emptied (ids kept); a revoked one is not offered again", async () => {
      const row = (key: string) =>
        prisma.mediaShareLink.findUniqueOrThrow({ where: { id: links[key]! } });
      const list = await row("list");
      assert.deepEqual(
        [list.description, list.collectionName, list.assetIds],
        [null, null, [X]],
      );
      const album = await row("album");
      assert.deepEqual([album.albumName, album.albumId], [null, A1]);
      const other = await row("other");
      assert.deepEqual([other.description, other.assetIds], ["marad", [X]]);
      const revoked = await row("revoked");
      assert.deepEqual([revoked.description, revoked.assetIds], [null, []]);
      const events = await prisma.mediaShareEvent.findMany({
        where: { linkId: { in: [links.list!, links.album!] } },
      });
      assert.ok(
        events.every((e) => e.albumName === null && e.collectionName === null),
      );
      assert.ok(
        events.some((e) => e.assetIds.includes(P1)),
        "the log keeps the picture's id",
      );
      const otherEvent = await prisma.mediaShareEvent.findFirstOrThrow({
        where: { linkId: links.other! },
      });
      assert.deepEqual(otherEvent.assetIds, [X]);
    });

    it("the links offered for revoking are the live ones that showed a picture, with their makers", async () => {
      // the transaction's answer is checked again on a fresh request for the third picture's neighbour: only the live list link of X
      const second = await repo.erase({
        reference: `T-${run}-b`,
        assetIds: [X],
        albumIds: [],
        requestedById: users[0]!,
        at: new Date(),
      });
      assert.deepEqual(
        second.linksToRevoke.map((l) => [l.id, l.createdById]).sort(),
        [
          [links.list!, users[1]],
          [links.other!, users[1]],
        ].sort(),
      );
      await prisma.auditLog.deleteMany({
        where: {
          action: MEDIA_ERASURE_AUDIT_ACTION,
          entityId: second.requestId,
        },
      });
      await prisma.mediaErasureRequest.deleteMany({
        where: { id: second.requestId },
      });
    });

    it("the links recorded on the request, and the tasks: made once for the same reference", async () => {
      await repo.recordLinks(requestId, [links.list!], [links.album!]);
      const request = await prisma.mediaErasureRequest.findUniqueOrThrow({
        where: { id: requestId },
      });
      assert.deepEqual(
        [request.linksRevoked, request.linksFailed, request.linksPending],
        [[links.list], [links.album], []],
      );
      const task = {
        title: "t",
        description: "d",
        sourceRef: `erasure:${run}`,
        assigneeId: users[0]!,
        createdById: users[0]!,
        dueAt: new Date(Date.now() + 72 * 3_600_000),
      };
      assert.equal(await repo.createTasks([task]), 1);
      assert.equal(
        await repo.createTasks([task]),
        0,
        "the same reference is not made twice",
      );
      const made = await prisma.task.findFirstOrThrow({
        where: { source: ERASURE_TASK_SOURCE, sourceRef: `erasure:${run}` },
      });
      assert.equal(made.dueAt?.getTime(), task.dueAt.getTime());
    });

    it("the done check's database side: the live links, the mark that closes the requester's task once, with an audit row; the list", async () => {
      // the album link was not really revoked here: it is live, and it showed P1's album; the list link no longer names P1
      assert.deepEqual(await repo.liveLinks([P1, P2], [links.album!]), [
        links.album,
      ]);
      await repo.createTasks([
        {
          title: "t",
          description: "d",
          sourceRef: `erasure:${requestId}`,
          assigneeId: users[0]!,
          createdById: users[0]!,
        },
      ]);
      const at = new Date();
      assert.equal(await repo.markDone(requestId, users[1]!, at), true);
      assert.equal(
        await repo.markDone(requestId, users[1]!, at),
        false,
        "once",
      );
      const request = await prisma.mediaErasureRequest.findUniqueOrThrow({
        where: { id: requestId },
      });
      assert.deepEqual(
        [request.immichDoneAt?.getTime(), request.immichDoneById],
        [at.getTime(), users[1]],
      );
      const task = await prisma.task.findFirstOrThrow({
        where: {
          source: ERASURE_TASK_SOURCE,
          sourceRef: `erasure:${requestId}`,
        },
      });
      assert.deepEqual(
        [task.status, task.closedAt?.getTime(), task.closedById],
        ["DONE", at.getTime(), users[1]],
      );
      assert.equal(
        await prisma.auditLog.count({
          where: {
            action: MEDIA_ERASURE_DONE_AUDIT_ACTION,
            entityId: requestId,
          },
        }),
        1,
      );
      const listed = await repo.list(500);
      assert.ok(listed.some((r) => r.id === requestId));
      const times = listed.map((r) => r.requestedAt.getTime());
      assert.deepEqual(
        times,
        [...times].sort((a, b) => b - a),
        "newest first",
      );
    });
  },
);
