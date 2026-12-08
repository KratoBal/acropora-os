import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { ImmichStubClient } from "./immich-stub.client.js";
import { mediaProjectsRoot } from "./media-project.config.js";
import { MediaProjectRepository } from "./media-project.repository.js";
import { MediaProjectService } from "./media-project.service.js";

/*
  THE VIDEO PROJECTS, ON THE DATABASE (task mediatar-projektek-s1). What turns this red: the second save of the same title and month making
  a second row (or the same code from another spelling of the title); two saves at once making two; a change touching the code; the first
  "cut done" being overwritten by a second, or two people at once both writing it; "not done" leaving the person; a project not outliving
  its maker's account; the list not newest first.
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "The video projects, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const tag = `${Date.now() % 100_000_000}`.padStart(8, "0");
    const MONTH = "2099-12";
    const repo = new MediaProjectRepository();
    const service = new MediaProjectService(
      repo,
      mediaProjectsRoot("smb://nas.belso/projektek"),
      new ImmichStubClient(),
    );
    const userIds: string[] = [];

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const n of [1, 2])
        userIds.push(
          (
            await prisma.user.create({
              data: {
                email: `${tag}-project-${n}@example.invalid`,
                displayName: `${tag} vago ${n}`,
                role: "ADMIN",
              },
              select: { id: true },
            })
          ).id,
        );
    });

    after(async () => {
      await prisma.mediaProject.deleteMany({
        where: { code: { startsWith: `${MONTH}-${tag}` } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      nincsMaradek([
        {
          nev: "MediaProject (a teszt projektjei)",
          darab: await prisma.mediaProject.count({
            where: { code: { startsWith: `${MONTH}-${tag}` } },
          }),
        },
        {
          nev: "User (a teszt vagoi)",
          darab: await prisma.user.count({ where: { id: { in: userIds } } }),
        },
      ]);
    });

    it("a project is made with its code and path; the same title and month again, or another spelling of it, makes nothing", async () => {
      const first = await service.create(
        { title: `${tag} Kalcium alapok`, month: MONTH },
        userIds[0]!,
      );
      assert.equal(first.created, true);
      const code = `${MONTH}-${tag}-kalcium-alapok`;
      assert.equal(first.project.code, code);
      assert.equal(first.project.status, "PLANNING");
      assert.equal(
        first.project.nasUrl,
        `smb://nas.belso/projektek/2099/${code}`,
      );
      assert.equal(first.project.createdByName, `${tag} vago 1`);

      const again = await service.create(
        { title: `  ${tag}   KALCIUM, alapok! `, month: MONTH },
        userIds[1]!,
      );
      assert.equal(again.created, false);
      assert.equal(again.project.id, first.project.id);
      // the first title stays: nothing was written
      assert.equal(again.project.title, `${tag} Kalcium alapok`);
      assert.equal(await prisma.mediaProject.count({ where: { code } }), 1);
    });

    it("two saves at once make one project, and both answer it", async () => {
      const input = { title: `${tag} Egyszerre`, month: MONTH };
      const [a, b] = await Promise.all([
        service.create(input, userIds[0]!),
        service.create(input, userIds[1]!),
      ]);
      assert.equal(a.project.id, b.project.id);
      assert.deepEqual([a.created, b.created].sort(), [false, true]);
      assert.equal(
        await prisma.mediaProject.count({
          where: { code: `${MONTH}-${tag}-egyszerre` },
        }),
        1,
      );
    });

    it("a change keeps the code; the first 'cut done' stays, and 'not done' clears the time and the person", async () => {
      const { project } = await service.create(
        { title: `${tag} Vagas`, month: MONTH },
        userIds[0]!,
      );
      const renamed = await service.update(
        project.id,
        { title: `${tag} Más cím`, status: "EDITING" },
        userIds[0]!,
      );
      assert.equal(renamed.code, project.code);
      assert.equal(renamed.title, `${tag} Más cím`);
      assert.equal(renamed.status, "EDITING");

      const done = await service.update(
        project.id,
        { cutDone: true },
        userIds[0]!,
      );
      assert.equal(done.cutDone?.byName, `${tag} vago 1`);
      const doneAgain = await service.update(
        project.id,
        { cutDone: true },
        userIds[1]!,
      );
      assert.deepEqual(doneAgain.cutDone, done.cutDone);

      const undone = await service.update(
        project.id,
        { cutDone: false },
        userIds[1]!,
      );
      assert.equal(undone.cutDone, null);
      const row = await prisma.mediaProject.findUniqueOrThrow({
        where: { id: project.id },
        select: { cutDoneAt: true, cutDoneById: true },
      });
      assert.deepEqual(row, { cutDoneAt: null, cutDoneById: null });
    });

    it("two people marking the cut done at once: one of them is written, and the answer agrees with the row", async () => {
      const { project } = await service.create(
        { title: `${tag} Verseny`, month: MONTH },
        userIds[0]!,
      );
      await Promise.all([
        service.update(project.id, { cutDone: true }, userIds[0]!),
        service.update(project.id, { cutDone: true }, userIds[1]!),
      ]);
      const row = await prisma.mediaProject.findUniqueOrThrow({
        where: { id: project.id },
        select: { cutDoneAt: true, cutDoneById: true },
      });
      assert.ok(row.cutDoneAt);
      assert.ok(userIds.includes(row.cutDoneById!));
      const read = await service.get(project.id);
      assert.equal(read.cutDone?.at, row.cutDoneAt.toISOString());
    });

    it("the YouTube link is kept as its id, and null clears it", async () => {
      const { project } = await service.create(
        { title: `${tag} YouTube`, month: MONTH },
        userIds[0]!,
      );
      const set = await service.update(
        project.id,
        { youtube: "https://youtu.be/dQw4w9WgXcQ?si=x" },
        userIds[0]!,
      );
      assert.equal(set.youtubeVideoId, "dQw4w9WgXcQ");
      const cleared = await service.update(
        project.id,
        { youtube: null },
        userIds[0]!,
      );
      assert.equal(cleared.youtubeVideoId, null);
    });

    it("the published render's id is kept and cleared on the row; the stub library's pictures are uploads, never a project's render", async () => {
      const { project } = await service.create(
        { title: `${tag} Render`, month: MONTH },
        userIds[0]!,
      );
      const RENDER_ID = "00000000-0000-4000-8000-00000000d0e1";
      const marked = await repo.update(
        project.id,
        { publishedRenderAssetId: RENDER_ID },
        userIds[0]!,
      );
      assert.equal(marked?.publishedRenderAssetId, RENDER_ID);
      assert.equal(
        (await service.get(project.id)).publishedRenderAssetId,
        RENDER_ID,
      );
      const cleared = await repo.update(
        project.id,
        { publishedRenderAssetId: null },
        userIds[0]!,
      );
      assert.equal(cleared?.publishedRenderAssetId, null);
      const stubAsset = (await new ImmichStubClient().search({ size: 1 }))
        .items[0]!;
      await assert.rejects(
        service.update(
          project.id,
          { publishedRender: stubAsset.id },
          userIds[0]!,
        ),
        { status: 400 },
      );
    });

    it("archiving keeps the row and the code: hidden from the active list, listed as archived, the first time stays, and putting it back clears it", async () => {
      const made = await service.create(
        { title: `${tag} Archiv`, month: MONTH },
        userIds[0]!,
      );
      const id = made.project.id;
      assert.equal(made.project.archivedAt, null);
      const first = await service.update(id, { archived: true }, userIds[0]!);
      assert.ok(first.archivedAt);
      // a second archiving changes nothing: the first time stays
      const again = await service.update(id, { archived: true }, userIds[0]!);
      assert.equal(again.archivedAt, first.archivedAt);
      const active = (await service.list()).projects.map((p) => p.id);
      const archived = (await service.list(true)).projects.map((p) => p.id);
      assert.equal(active.includes(id), false);
      assert.equal(archived.includes(id), true);
      // it is still read by its id, its state is whatever it was, and its code stays taken: the same title and month is this project
      const read = await service.get(id);
      assert.equal(read.status, "PLANNING");
      const remade = await service.create(
        { title: `${tag} Archiv`, month: MONTH },
        userIds[0]!,
      );
      assert.equal(remade.created, false);
      assert.equal(remade.project.id, id);
      assert.equal(remade.project.archivedAt, first.archivedAt);
      const back = await service.update(id, { archived: false }, userIds[0]!);
      assert.equal(back.archivedAt, null);
      assert.equal(
        (await service.list()).projects.some((p) => p.id === id),
        true,
      );
    });

    it("an unknown id is 404 on reading and on changing", async () => {
      await assert.rejects(service.get("nincs-ilyen"), { status: 404 });
      await assert.rejects(
        service.update("nincs-ilyen", { status: "DONE" }, userIds[0]!),
        { status: 404 },
      );
    });

    it("the list is newest first, and a project outlives its maker's account", async () => {
      const older = await service.create(
        { title: `${tag} Elso`, month: MONTH },
        userIds[1]!,
      );
      const newer = await service.create(
        { title: `${tag} Masodik`, month: MONTH },
        userIds[1]!,
      );
      // a millisecond apart is not a rule to lean on: the older one is made a minute older
      await prisma.mediaProject.update({
        where: { id: older.project.id },
        data: { createdAt: new Date(Date.now() - 60_000) },
      });
      const order = (await service.list()).projects
        .map((p) => p.id)
        .filter((id) => id === older.project.id || id === newer.project.id);
      assert.deepEqual(order, [newer.project.id, older.project.id]);

      await prisma.user.delete({ where: { id: userIds[1]! } });
      const kept = await service.get(newer.project.id);
      assert.equal(kept.createdByName, null);
    });
  },
);
