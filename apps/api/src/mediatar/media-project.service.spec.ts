import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MEDIA_PROJECT_FOLDERS } from "@acropora/types";

import { mediaProjectsRoot } from "./media-project.config.js";
import type {
  MediaProjectRepository,
  MediaProjectRow,
} from "./media-project.repository.js";
import { MediaProjectService } from "./media-project.service.js";

/*
  THE VIDEO PROJECTS' RULES (task mediatar-projektek-s1), without a database. What turns this red: the second save with the same code making a
  row; a code taken between the check and the write answered as an error instead of the project that took it; a bad title, month, state or
  YouTube value reaching the repository; an empty change accepted; the path or the folders missing from the answer, or a NAS part made up
  while the root is not set.
*/
const AT = new Date("2026-12-08T20:00:00.000Z");
const row = (over: Partial<MediaProjectRow> = {}): MediaProjectRow => ({
  id: "p1",
  code: "2026-12-kalcium-alapok",
  title: "Kalcium alapok",
  status: "PLANNING",
  cutDoneAt: null,
  cutDoneByName: null,
  youtubeVideoId: null,
  createdByName: "Balázs",
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

function fakeRepo(options: {
  byCode?: Array<MediaProjectRow | null>;
  create?: MediaProjectRow | null;
  update?: MediaProjectRow | null;
}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const byCode = [...(options.byCode ?? [null])];
  const repo = {
    list: async () => {
      calls.push(["list"]);
      return [row()];
    },
    find: async (id: string) => {
      calls.push(["find", id]);
      return id === "p1" ? row() : null;
    },
    findByCode: async (code: string) => {
      calls.push(["findByCode", code]);
      return byCode.length > 1 ? byCode.shift()! : byCode[0]!;
    },
    create: async (input: unknown) => {
      calls.push(["create", input]);
      return options.create === undefined ? row() : options.create;
    },
    update: async (id: string, input: unknown, userId: string) => {
      calls.push(["update", id, input, userId]);
      return options.update === undefined ? row() : options.update;
    },
  };
  return { calls, repo: repo as unknown as MediaProjectRepository };
}

const ROOT = mediaProjectsRoot("smb://nas.belso/projektek");

describe("MediaProjectService", () => {
  it("makes the code from the title and the month, and answers the path, the Finder path and the eleven folders", async () => {
    const { calls, repo } = fakeRepo({});
    const result = await new MediaProjectService(repo, ROOT).create(
      { title: "  Kalcium   alapok ", month: "2026-12" },
      "u1",
    );
    assert.equal(result.created, true);
    assert.deepEqual(calls[1], [
      "create",
      {
        code: "2026-12-kalcium-alapok",
        title: "Kalcium alapok",
        createdById: "u1",
      },
    ]);
    assert.equal(result.project.relativePath, "2026/2026-12-kalcium-alapok");
    assert.equal(
      result.project.nasUrl,
      "smb://nas.belso/projektek/2026/2026-12-kalcium-alapok",
    );
    assert.equal(
      result.project.finderPath,
      "/Volumes/projektek/2026/2026-12-kalcium-alapok",
    );
    assert.equal(result.project.month, "2026-12");
    assert.deepEqual(result.project.folders, MEDIA_PROJECT_FOLDERS);
    assert.equal(result.project.folders.length, 11);
  });

  it("the same code again makes nothing: created false and the project that is there", async () => {
    const there = row({ id: "p9", title: "Kalcium alapok" });
    const { calls, repo } = fakeRepo({ byCode: [there] });
    const result = await new MediaProjectService(repo, ROOT).create(
      { title: "KALCIUM alapok!", month: "2026-12" },
      "u2",
    );
    assert.equal(result.created, false);
    assert.equal(result.project.id, "p9");
    assert.ok(!calls.some(([name]) => name === "create"));
  });

  it("a code taken between the check and the write answers the project that took it", async () => {
    const theirs = row({ id: "p7" });
    const { repo } = fakeRepo({ byCode: [null, theirs], create: null });
    const result = await new MediaProjectService(repo, ROOT).create(
      { title: "Kalcium alapok", month: "2026-12" },
      "u1",
    );
    assert.deepEqual([result.created, result.project.id], [false, "p7"]);
  });

  it("refuses a bad title or month before the repository is asked", async () => {
    for (const input of [
      { title: "", month: "2026-12" },
      { title: "   ", month: "2026-12" },
      { title: "x".repeat(121), month: "2026-12" },
      { title: "!!! ???", month: "2026-12" },
      { title: "Kalcium", month: "2026-13" },
      { title: "Kalcium", month: "2026-1" },
      { title: "Kalcium", month: "1999-12" },
    ]) {
      const { calls, repo } = fakeRepo({});
      await assert.rejects(
        new MediaProjectService(repo, ROOT).create(input, "u1"),
        { status: 400 },
        JSON.stringify(input),
      );
      assert.deepEqual(calls, [], JSON.stringify(input));
    }
  });

  it("a change: the title cleaned, the state on the list, the YouTube link made an id, null clears it", async () => {
    const { calls, repo } = fakeRepo({});
    const service = new MediaProjectService(repo, ROOT);
    await service.update(
      "p1",
      {
        title: " Új  cím ",
        status: "PUBLISHED",
        cutDone: true,
        youtube: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10",
      },
      "u1",
    );
    assert.deepEqual(calls[0], [
      "update",
      "p1",
      {
        title: "Új cím",
        status: "PUBLISHED",
        cutDone: true,
        youtubeVideoId: "dQw4w9WgXcQ",
      },
      "u1",
    ]);
    await service.update("p1", { youtube: null }, "u1");
    assert.deepEqual(calls[1]![2], { youtubeVideoId: null });
  });

  it("refuses an empty change, a state off the list and a value that is not a YouTube video", async () => {
    for (const input of [
      {},
      { status: "ARCHIVED" },
      { youtube: "https://vimeo.com/123456789" },
      { youtube: "dQw4w9WgXc" },
      { title: "" },
    ]) {
      const { calls, repo } = fakeRepo({});
      await assert.rejects(
        new MediaProjectService(repo, ROOT).update("p1", input as never, "u1"),
        { status: 400 },
        JSON.stringify(input),
      );
      assert.deepEqual(calls, [], JSON.stringify(input));
    }
  });

  it("an unknown project is 404 on reading and on changing", async () => {
    const { repo } = fakeRepo({ update: null });
    const service = new MediaProjectService(repo, ROOT);
    await assert.rejects(service.get("nincs"), { status: 404 });
    await assert.rejects(service.update("nincs", { cutDone: false }, "u1"), {
      status: 404,
    });
  });

  it("without the root: the relative path only, no NAS address, no Finder path, and the list says so", async () => {
    const { repo } = fakeRepo({});
    const list = await new MediaProjectService(repo, null).list();
    assert.equal(list.rootConfigured, false);
    assert.equal(list.projects[0]!.relativePath, "2026/2026-12-kalcium-alapok");
    assert.equal(list.projects[0]!.nasUrl, null);
    assert.equal(list.projects[0]!.finderPath, null);
    const withRoot = await new MediaProjectService(repo, ROOT).list();
    assert.equal(withRoot.rootConfigured, true);
  });

  it("the cut's mark and the YouTube address in the answer", async () => {
    const { repo } = fakeRepo({
      update: row({
        cutDoneAt: AT,
        cutDoneByName: "Luca",
        youtubeVideoId: "dQw4w9WgXcQ",
      }),
    });
    const view = await new MediaProjectService(repo, ROOT).update(
      "p1",
      { cutDone: true },
      "u1",
    );
    assert.deepEqual(view.cutDone, { at: AT.toISOString(), byName: "Luca" });
    assert.equal(
      view.youtubeUrl,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
  });
});
