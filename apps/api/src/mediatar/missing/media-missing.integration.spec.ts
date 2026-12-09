import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { MediaTagRepository } from "../tags/media-tag.repository.js";
import {
  MEDIA_MISSING_CLEANUP_AUDIT_ACTION,
  MediaMissingRepository,
} from "./media-missing.repository.js";

/*
  THE MISSING-PICTURE CLEANUP'S DATABASE SIDE (task os-mediatar-eltunt-kepek, PR 2). What turns this red: the album memory not written,
  or a second dry run not moving its moment (a moved picture's old album would stay its control); the last album not the latest one; the
  re-ask list not the stale ones in order; a table's count wrong in the details, or a person's tag counted as the AI's; the cleanup (PR 2b)
  deleting a person's tag, an AI tag a person turned down, or a link, leaving an AI tag, a fact or a run, touching a picture not named, not marking the missing row, or
  writing no audit row; a picture seen again not restoring what the cleanup orphaned, or a rerun after it writing back a turned-down key.

  Every row is this test's own (ids with the run's prefix), so other rows of a shared database do not count.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "Missing-picture cleanup, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const run = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const repo = new MediaMissingRepository();
    const asset = (n: string) => `0000${run}-0000-4000-8000-0000000004${n}`;
    const album = (n: string) => `0000${run}-0000-4000-8000-0000000005${n}`;
    const P1 = asset("01");
    const P2 = asset("02");
    const P3 = asset("03");
    const A1 = album("01");
    const A2 = album("02");
    // the unseen pictures' query (task os-mediatar-arva-cimkek): a run only, a fact only, a link only, a tag on a missing one, nothing
    const U1 = asset("11");
    const U2 = asset("12");
    const U3 = asset("13");
    const U4 = asset("14");
    const U5 = asset("15");
    const ASSETS = [P1, P2, P3, U1, U2, U3, U4, U5];
    const HOUR = 60 * 60_000;
    const PLAN = `${run}`.padStart(64, "a");
    let userId = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      // the audit row's person is a real user (AuditLog.userId is a foreign key)
      userId = (
        await prisma.user.create({
          data: {
            email: `${run}-takaritas@example.invalid`,
            displayName: `${run} takaritas`,
            role: "ADMIN",
          },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      const where = { assetId: { in: ASSETS } };
      await prisma.mediaAssetAlbumSeen.deleteMany({ where });
      await prisma.mediaAssetMissing.deleteMany({ where });
      await prisma.mediaAssetTag.deleteMany({ where });
      await prisma.mediaAssetFact.deleteMany({ where });
      await prisma.mediaTaggingRun.deleteMany({ where });
      await prisma.mediaLink.deleteMany({ where });
      await prisma.auditLog.deleteMany({
        where: { action: MEDIA_MISSING_CLEANUP_AUDIT_ACTION, entityId: PLAN },
      });
      if (userId) await prisma.user.deleteMany({ where: { id: userId } });
      nincsMaradek([
        {
          nev: "User (a teszt felhasználója)",
          darab: userId
            ? await prisma.user.count({ where: { id: userId } })
            : 0,
        },
        {
          nev: "AuditLog (a teszt takarítása)",
          darab: await prisma.auditLog.count({
            where: {
              action: MEDIA_MISSING_CLEANUP_AUDIT_ACTION,
              entityId: PLAN,
            },
          }),
        },
        {
          nev: "MediaAssetAlbumSeen (a teszt képei)",
          darab: await prisma.mediaAssetAlbumSeen.count({ where }),
        },
        {
          nev: "MediaAssetMissing (a teszt képei)",
          darab: await prisma.mediaAssetMissing.count({ where }),
        },
        {
          nev: "MediaAssetTag (a teszt képei)",
          darab: await prisma.mediaAssetTag.count({ where }),
        },
        {
          nev: "MediaAssetFact (a teszt képei)",
          darab: await prisma.mediaAssetFact.count({ where }),
        },
        {
          nev: "MediaTaggingRun (a teszt képei)",
          darab: await prisma.mediaTaggingRun.count({ where }),
        },
        {
          nev: "MediaLink (a teszt képei)",
          darab: await prisma.mediaLink.count({ where }),
        },
      ]);
    });

    it("the album memory: a first run writes, a second moves the moment; the last album is the latest sighting", async () => {
      const first = new Date(Date.now() - 48 * HOUR);
      const second = new Date(Date.now() - 24 * HOUR);
      await repo.recordAlbumSeen(A1, [P1, P2, P1], first);
      await repo.recordAlbumSeen(A2, [P1], first);
      // the picture moved: the next run sees it only in A2... and later only in A1 again
      await repo.recordAlbumSeen(A2, [P1], second);
      const rows = await prisma.mediaAssetAlbumSeen.findMany({
        where: { assetId: { in: ASSETS } },
        orderBy: [{ assetId: "asc" }, { albumId: "asc" }],
      });
      assert.deepEqual(
        rows.map((r) => [r.assetId, r.albumId, r.seenAt.getTime()]),
        [
          [P1, A1, first.getTime()],
          [P1, A2, second.getTime()],
          [P2, A1, first.getTime()],
        ],
      );
      let last = await repo.lastAlbums([P1, P2, P3]);
      assert.deepEqual(
        [last.get(P1), last.get(P2), last.has(P3)],
        [A2, A1, false],
      );
      const third = new Date();
      await repo.recordAlbumSeen(A1, [P1], third);
      last = await repo.lastAlbums([P1]);
      assert.equal(last.get(P1), A1, "the latest sighting wins");
    });

    it("the re-ask list: the missing pictures last asked before the moment, oldest first, at most the limit", async () => {
      const at = (h: number) => new Date(Date.now() - h * HOUR);
      await prisma.mediaAssetMissing.createMany({
        data: [
          {
            assetId: P1,
            firstSeenAt: at(100),
            lastSeenAt: at(30),
            seenCount: 3,
          },
          {
            assetId: P2,
            firstSeenAt: at(100),
            lastSeenAt: at(20),
            seenCount: 2,
          },
          { assetId: P3, firstSeenAt: at(5), lastSeenAt: at(1), seenCount: 1 },
        ],
      });
      const stale = (await repo.missingToReprobe(at(12), 50)).filter((r) =>
        ASSETS.includes(r.assetId),
      );
      assert.deepEqual(
        stale.map((r) => r.assetId),
        [P1, P2],
      );
      const one = await repo.missingToReprobe(at(12), 1);
      assert.equal(one.length, 1);
    });

    it("the details: a fact, the AI's tags and a person's apart, the runs, the links with what they are linked to", async () => {
      await prisma.mediaAssetFact.create({
        data: { assetId: P1, fileName: "a.jpg", takenAt: null },
      });
      await prisma.mediaAssetTag.createMany({
        data: [
          { assetId: P1, kind: "TAXON", key: "ACROPORA", source: "HUMAN" },
          // the AI said ACROPORA and a person turned it down: a person's decision (barracuda on #3329)
          {
            assetId: P1,
            kind: "TAXON",
            key: "ACROPORA",
            source: "AI",
            rejectedAt: new Date(),
          },
          { assetId: P1, kind: "SCENE", key: "AKVARIUM", source: "AI" },
          { assetId: P2, kind: "SCENE", key: "AKVARIUM", source: "HUMAN" },
        ],
      });
      await prisma.mediaTaggingRun.createMany({
        // v1 wrote its tags; v2 was a person's comparison (apply: false): a measurement run, kept by the cleanup (nautilus 69671)
        data: [1, 2].map((n) => ({
          assetId: P1,
          model: "m",
          promptVersion: `v${n}`,
          imageSize: "s",
          detail: "low",
          status: "DONE" as const,
          answerKeys: [],
          applied: n === 1,
        })),
      });
      await prisma.mediaLink.create({
        data: {
          assetId: P1,
          subjectType: "SERVICE_JOB",
          subjectId: `job-${run}`,
        },
      });
      const [d1, d2, d3] = await repo.details([P1, P2, P3]);
      assert.deepEqual(d1, {
        assetId: P1,
        fact: true,
        aiTags: 1,
        humanTags: ["TAXON:ACROPORA"],
        rejectedAiTags: ["TAXON:ACROPORA"],
        runs: 2,
        measurementRuns: 1,
        links: [{ subjectType: "SERVICE_JOB", subjectId: `job-${run}` }],
      });
      assert.deepEqual(d2, {
        assetId: P2,
        fact: false,
        aiTags: 0,
        humanTags: ["SCENE:AKVARIUM"],
        rejectedAiTags: [],
        runs: 0,
        measurementRuns: 0,
        links: [],
      });
      assert.deepEqual(d3, {
        assetId: P3,
        fact: false,
        aiTags: 0,
        humanTags: [],
        rejectedAiTags: [],
        runs: 0,
        measurementRuns: 0,
        links: [],
      });
    });

    it("the cleanup: the rebuildable rows of the named picture go, a person's tag and the link are orphaned, one audit row; another picture is untouched", async () => {
      const at = new Date();
      const counts = await repo.clean([P1], at, { userId, planHash: PLAN });
      assert.deepEqual(counts, {
        facts: 1,
        aiTags: 1,
        runs: 1,
        humanTags: 1,
        rejectedAiTags: 1,
        links: 1,
      });
      const where = { assetId: P1 };
      assert.equal(await prisma.mediaAssetFact.count({ where }), 0);
      // the run that wrote tags is gone; the measurement run (DONE, applied: false) stays (acrobot 69674)
      assert.deepEqual(
        (
          await prisma.mediaTaggingRun.findMany({
            where,
            select: { promptVersion: true, applied: true },
          })
        ).map((r) => [r.promptVersion, r.applied]),
        [["v2", false]],
      );
      const tags = await prisma.mediaAssetTag.findMany({
        where: { assetId: { in: [P1, P2] } },
        orderBy: [{ assetId: "asc" }, { source: "asc" }, { key: "asc" }],
      });
      // the AI's AKVARIUM is gone; the person's tag and the AI tag a person turned down are kept and orphaned; P2 untouched
      const order = (a: unknown[], b: unknown[]) =>
        `${a[0]}${a[1]}${a[2]}` < `${b[0]}${b[1]}${b[2]}` ? -1 : 1;
      assert.deepEqual(
        tags
          .map((t) => [
            t.assetId,
            t.source,
            t.key,
            t.rejectedAt !== null,
            t.orphanedAt?.getTime() ?? null,
          ])
          .sort(order),
        [
          [P1, "HUMAN", "ACROPORA", false, at.getTime()],
          [P1, "AI", "ACROPORA", true, at.getTime()],
          [P2, "HUMAN", "AKVARIUM", false, null],
        ].sort(order),
      );
      assert.equal(
        (
          await prisma.mediaLink.findFirstOrThrow({ where })
        ).orphanedAt?.getTime(),
        at.getTime(),
      );
      assert.equal(
        (
          await prisma.mediaAssetMissing.findUniqueOrThrow({ where })
        ).cleanedAt?.getTime(),
        at.getTime(),
      );
      assert.equal(
        (
          await prisma.mediaAssetMissing.findUniqueOrThrow({
            where: { assetId: P2 },
          })
        ).cleanedAt,
        null,
      );
      const audit = await prisma.auditLog.findMany({
        where: { action: MEDIA_MISSING_CLEANUP_AUDIT_ACTION, entityId: PLAN },
      });
      assert.equal(audit.length, 1);
      assert.equal(audit[0]!.userId, userId);
      assert.deepEqual(audit[0]!.metadata, { assetIds: [P1], ...counts });
    });

    it("the picture seen again: its missing row goes, what the cleanup orphaned is restored, and the turned-down AI tag still stops a rerun", async () => {
      const tagRepo = new MediaTagRepository();
      await tagRepo.clearMissing([P1]);
      const where = { assetId: P1 };
      assert.equal(await prisma.mediaAssetMissing.count({ where }), 0);
      assert.equal(
        await prisma.mediaAssetTag.count({
          where: { ...where, orphanedAt: { not: null } },
        }),
        0,
      );
      // a rerun names the turned-down genus and a species under it: neither is written (the person's "not an Acropora" held)
      await tagRepo.applyAiTags(
        P1,
        [
          {
            kind: "TAXON",
            key: "ACROPORA",
            level: "GENUS",
            confidence: "HIGH",
          },
          {
            kind: "TAXON",
            key: "ACROPORA_TENUIS",
            level: "SPECIES",
            confidence: "HIGH",
          },
        ],
        "m",
        "v3",
      );
      const ai = await prisma.mediaAssetTag.findMany({
        where: { ...where, source: "AI" },
      });
      assert.deepEqual(
        ai.map((t) => [t.key, t.rejectedAt !== null]),
        [["ACROPORA", true]],
      );
      assert.equal(
        (await prisma.mediaLink.findFirstOrThrow({ where })).orphanedAt,
        null,
      );
    });

    it("the pictures with OS rows not missing yet: a run, a fact or a link brings one in; a missing one and one without rows do not (task os-mediatar-arva-cimkek)", async () => {
      await prisma.mediaTaggingRun.create({
        data: {
          assetId: U1,
          model: "m",
          promptVersion: "v1",
          imageSize: "s",
          detail: "low",
          status: "DONE",
          answerKeys: [],
        },
      });
      await prisma.mediaAssetFact.create({
        data: { assetId: U2, fileName: "u2.jpg", takenAt: null },
      });
      await prisma.mediaLink.create({
        data: {
          assetId: U3,
          subjectType: "SERVICE_JOB",
          subjectId: `job-${run}-u3`,
        },
      });
      await prisma.mediaAssetTag.create({
        data: { assetId: U4, kind: "SCENE", key: "AKVARIUM", source: "AI" },
      });
      await prisma.mediaAssetMissing.create({
        data: {
          assetId: U4,
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
          seenCount: 1,
        },
      });
      const ours = new Set([U1, U2, U3, U4, U5]);
      const found = (await repo.withRowsNotMissing())
        .filter((x) => ours.has(x))
        .sort();
      assert.deepEqual(found, [U1, U2, U3].sort());
    });
  },
);
