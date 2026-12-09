import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MEDIA_PROJECT_FOLDERS } from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import type {
  ImmichClient,
  MediaLibraryAssetSource,
  MediaLibraryPathPage,
} from "./immich.client.js";
import { mediaProjectsRoot } from "./media-project.config.js";
import {
  MediaProjectFolderWriter,
  MediaProjectNasError,
} from "./media-project-nas.writer.js";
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
  publishedRenderAssetId: null,
  archivedAt: null,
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
    list: async (archived = false) => {
      calls.push(["list", archived]);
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
    recordNasFolder: async (
      userId: string,
      projectId: string,
      code: string,
      made: string[],
    ) => {
      calls.push(["recordNasFolder", userId, projectId, code, made]);
    },
  };
  return { calls, repo: repo as unknown as MediaProjectRepository };
}

const ROOT = mediaProjectsRoot("smb://nas.belso/projektek");

/** The rules of slices 1 and 2 never ask the library: any call fails the test. */
const NO_LIBRARY = new Proxy(
  {},
  {
    get: (_t, name) => () => {
      throw new Error(`the library was asked: ${String(name)}`);
    },
  },
) as unknown as ImmichClient;

const LIB = "5c3e1d2a-7b6f-4e8d-9a0b-1c2d3e4f5a6b";
const assetId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const source = (
  n: number,
  originalPath: string,
  libraryId: string | null = LIB,
): MediaLibraryAssetSource => ({
  asset: { id: assetId(n) } as MediaLibraryAssetSource["asset"],
  originalPath,
  libraryId,
});
const RENDER = "/mnt/nas/projektek/2026/2026-12-kalcium-alapok/08_render";

function fakeLibrary(options: {
  page?: MediaLibraryAssetSource[];
  sources?: Record<string, MediaLibraryAssetSource | ImmichApiError>;
}) {
  const asked: unknown[][] = [];
  const library = {
    searchByPath: async (
      pathPart: string,
      page: number,
      size: number,
    ): Promise<MediaLibraryPathPage> => {
      asked.push(["searchByPath", pathPart, page, size]);
      const items = options.page ?? [];
      return { items, total: 7, totalIsExact: false, page, nextPage: 2 };
    },
    assetSource: async (id: string) => {
      asked.push(["assetSource", id]);
      const found = options.sources?.[id];
      if (!found || found instanceof ImmichApiError)
        throw found ?? new ImmichApiError("not_found", "not there");
      return found;
    },
  };
  return { asked, library: library as unknown as ImmichClient };
}

describe("MediaProjectService", () => {
  it("makes the code from the title and the month, and answers the path, the Finder path and the eleven folders", async () => {
    const { calls, repo } = fakeRepo({});
    const result = await new MediaProjectService(repo, ROOT, NO_LIBRARY).create(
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
    const result = await new MediaProjectService(repo, ROOT, NO_LIBRARY).create(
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
    const result = await new MediaProjectService(repo, ROOT, NO_LIBRARY).create(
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
        new MediaProjectService(repo, ROOT, NO_LIBRARY).create(input, "u1"),
        { status: 400 },
        JSON.stringify(input),
      );
      assert.deepEqual(calls, [], JSON.stringify(input));
    }
  });

  it("a change: the title cleaned, the state on the list, the YouTube link made an id, null clears it", async () => {
    const { calls, repo } = fakeRepo({});
    const service = new MediaProjectService(repo, ROOT, NO_LIBRARY);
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
        new MediaProjectService(repo, ROOT, NO_LIBRARY).update(
          "p1",
          input as never,
          "u1",
        ),
        { status: 400 },
        JSON.stringify(input),
      );
      assert.deepEqual(calls, [], JSON.stringify(input));
    }
  });

  it("an unknown project is 404 on reading and on changing", async () => {
    const { repo } = fakeRepo({ update: null });
    const service = new MediaProjectService(repo, ROOT, NO_LIBRARY);
    await assert.rejects(service.get("nincs"), { status: 404 });
    await assert.rejects(service.update("nincs", { cutDone: false }, "u1"), {
      status: 404,
    });
  });

  it("without the root: the relative path only, no NAS address, no Finder path, and the list says so", async () => {
    const { repo } = fakeRepo({});
    const list = await new MediaProjectService(repo, null, NO_LIBRARY).list();
    assert.equal(list.rootConfigured, false);
    assert.equal(list.projects[0]!.relativePath, "2026/2026-12-kalcium-alapok");
    assert.equal(list.projects[0]!.nasUrl, null);
    assert.equal(list.projects[0]!.finderPath, null);
    const withRoot = await new MediaProjectService(
      repo,
      ROOT,
      NO_LIBRARY,
    ).list();
    assert.equal(withRoot.rootConfigured, true);
  });

  it("the active projects by default, the archived ones only when asked", async () => {
    const { calls, repo } = fakeRepo({});
    const service = new MediaProjectService(repo, ROOT, NO_LIBRARY);
    await service.list();
    await service.list(true);
    assert.deepEqual(
      calls.filter((c) => c[0] === "list"),
      [
        ["list", false],
        ["list", true],
      ],
    );
  });

  it("archiving and putting back are changes of their own, sent as the repository takes them, and nothing else is sent with them", async () => {
    const { calls, repo } = fakeRepo({});
    const service = new MediaProjectService(repo, ROOT, NO_LIBRARY);
    await service.update("p1", { archived: true }, "u1");
    await service.update("p1", { archived: false }, "u1");
    const updates = calls.filter((c) => c[0] === "update");
    assert.deepEqual(updates[0]!.slice(1), ["p1", { archived: true }, "u1"]);
    assert.deepEqual(updates[1]!.slice(1), ["p1", { archived: false }, "u1"]);
  });

  it("an archived project answers its time of archiving; an active one answers null", async () => {
    const service = (r: MediaProjectRow) =>
      new MediaProjectService(
        fakeRepo({ update: r }).repo,
        ROOT,
        NO_LIBRARY,
      ).update("p1", { archived: true }, "u1");
    assert.equal(
      (await service(row({ archivedAt: AT }))).archivedAt,
      AT.toISOString(),
    );
    assert.equal((await service(row())).archivedAt, null);
  });

  it("the same title and month as an archived project make no second one: the archived one is the answer", async () => {
    const archived = row({ archivedAt: AT });
    const { calls, repo } = fakeRepo({ byCode: [archived] });
    const result = await new MediaProjectService(repo, ROOT, NO_LIBRARY).create(
      { title: "Kalcium alapok", month: "2026-12" },
      "u1",
    );
    assert.equal(result.created, false);
    assert.equal(result.project.archivedAt, AT.toISOString());
    assert.equal(
      calls.some((c) => c[0] === "create"),
      false,
    );
  });

  it("the cut's mark and the YouTube address in the answer", async () => {
    const { repo } = fakeRepo({
      update: row({
        cutDoneAt: AT,
        cutDoneByName: "Luca",
        youtubeVideoId: "dQw4w9WgXcQ",
      }),
    });
    const view = await new MediaProjectService(repo, ROOT, NO_LIBRARY).update(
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

/*
  SLICE 3, THE LIBRARY'S FILES ON THE PROJECT PAGE. What turns this red: a file of a near name (another project, another folder, a
  wildcard match, other case), or an upload, shown as the project's; the library asked by anything but the project's own folder path;
  an asset of another project, of another folder or an upload marked as the published render; the library's own errors answered as
  anything but the Mediatár's codes.
*/
describe("MediaProjectService: the library's files", () => {
  it("asks the library by the folder's path, and keeps only the files that lie exactly in it, read from the NAS", async () => {
    const { asked, library } = fakeLibrary({
      page: [
        source(1, `${RENDER}/k_youtube_v003.mp4`),
        source(2, `${RENDER}/regi/k_youtube_v001.mp4`),
        source(
          3,
          "/mnt/nas/projektek/2026/2026-12-kalcium-alapok/08xrender/x.mp4",
        ),
        source(
          4,
          "/mnt/nas/projektek/2026/2026-12-kalcium-alapok-2/08_render/x.mp4",
        ),
        source(
          5,
          "/mnt/nas/projektek/2026/2026-12-KALCIUM-ALAPOK/08_render/x.mp4",
        ),
        source(
          6,
          "/mnt/nas/projektek/2026/2026-12-kalcium-alapok/03_kepek/x.jpg",
        ),
        source(7, `${RENDER}/feltoltve.mp4`, null),
      ],
    });
    const page = await new MediaProjectService(
      fakeRepo({}).repo,
      ROOT,
      library,
    ).assets("p1", "08_render", 2, 10);
    assert.deepEqual(asked, [
      ["searchByPath", "/2026/2026-12-kalcium-alapok/08_render/", 2, 10],
    ]);
    assert.deepEqual(
      page.items.map((a) => a.id),
      [assetId(1), assetId(2)],
    );
    assert.equal(page.skipped, 5);
    assert.deepEqual(
      [page.folder, page.total, page.totalIsExact, page.page, page.nextPage],
      ["08_render", 7, false, 2, 2],
    );
  });

  it("a folder the library does not see is 400 before anything is asked; an unknown project is 404", async () => {
    const { asked, library } = fakeLibrary({});
    const service = new MediaProjectService(fakeRepo({}).repo, ROOT, library);
    await assert.rejects(service.assets("p1", "01_nyersanyag" as never), {
      status: 400,
    });
    await assert.rejects(service.assets("nincs", "08_render"), { status: 404 });
    assert.deepEqual(asked, []);
  });

  it("the library's errors are the Mediatár's: not configured 503, not answering 502", async () => {
    for (const [code, status] of [
      ["not_configured", 503],
      ["upstream_error", 502],
    ] as const) {
      const library = {
        searchByPath: async () => {
          throw new ImmichApiError(code, "x");
        },
      } as unknown as ImmichClient;
      await assert.rejects(
        new MediaProjectService(fakeRepo({}).repo, ROOT, library).assets(
          "p1",
          "03_kepek",
        ),
        { status },
      );
    }
  });

  it("a file's project: by its folder, with the project when the OS has one; an upload or a file outside every project folder is none", async () => {
    const there = row({ id: "p9" });
    const { library } = fakeLibrary({
      sources: {
        [assetId(1)]: source(1, `${RENDER}/k.mp4`),
        [assetId(2)]: source(2, `${RENDER}/k.mp4`, null),
        [assetId(3)]: source(3, "/mnt/nas/fotok/2026/k.jpg"),
      },
    });
    const withProject = new MediaProjectService(
      fakeRepo({ byCode: [there] }).repo,
      ROOT,
      library,
    );
    assert.deepEqual(await withProject.projectOfAsset(assetId(1)), {
      code: "2026-12-kalcium-alapok",
      folder: "08_render",
      project: {
        id: "p9",
        code: "2026-12-kalcium-alapok",
        title: "Kalcium alapok",
        status: "PLANNING",
      },
    });
    assert.equal(await withProject.projectOfAsset(assetId(2)), null);
    assert.equal(await withProject.projectOfAsset(assetId(3)), null);
    const noProject = new MediaProjectService(fakeRepo({}).repo, ROOT, library);
    assert.equal((await noProject.projectOfAsset(assetId(1)))?.project, null);
    // an erased picture or one the library lost answers as the library answers it
    await assert.rejects(withProject.projectOfAsset(assetId(9)), {
      status: 404,
    });
  });

  it("the published render must lie in THIS project's 08_render; null clears it without asking the library", async () => {
    const { asked, library } = fakeLibrary({
      sources: {
        [assetId(1)]: source(1, `${RENDER}/k_youtube_v003.mp4`),
        [assetId(2)]: source(
          2,
          "/mnt/nas/projektek/2026/2026-12-kalcium-alapok/03_kepek/k.jpg",
        ),
        [assetId(3)]: source(
          3,
          "/mnt/nas/projektek/2026/2026-11-masik/08_render/m.mp4",
        ),
        [assetId(4)]: source(4, `${RENDER}/k.mp4`, null),
      },
    });
    const { calls, repo } = fakeRepo({});
    const service = new MediaProjectService(repo, ROOT, library);
    await service.update("p1", { publishedRender: assetId(1) }, "u1");
    assert.deepEqual(calls.at(-1), [
      "update",
      "p1",
      { publishedRenderAssetId: assetId(1) },
      "u1",
    ]);
    for (const n of [2, 3, 4])
      await assert.rejects(
        service.update("p1", { publishedRender: assetId(n) }, "u1"),
        (e: unknown) =>
          (e as { getResponse(): { code: string } }).getResponse().code ===
          "not_a_render_of_project",
        String(n),
      );
    await assert.rejects(
      service.update("p1", { publishedRender: assetId(8) }, "u1"),
      { status: 404 },
    );
    const before = asked.length;
    await service.update("p1", { publishedRender: null }, "u1");
    assert.equal(asked.length, before);
    assert.deepEqual(calls.at(-1)![2], { publishedRenderAssetId: null });
  });
});

describe("MediaProjectService: the folder on the NAS (card ac6f3a34)", () => {
  const COMPLETE = {
    state: "complete" as const,
    missing: [],
    made: ["2026", "2026/2026-12-kalcium-alapok"],
    reason: null,
  };
  /** A writer that answers `result`, or throws it; every call is written down. */
  function fakeNas(result: unknown) {
    const calls: string[] = [];
    const answer = async (kind: string, code: string) => {
      calls.push(`${kind} ${code}`);
      if (result instanceof Error) throw result;
      return result as typeof COMPLETE;
    };
    const nas = {
      look: (code: string) => answer("look", code),
      make: (code: string) => answer("make", code),
    } as unknown as MediaProjectFolderWriter;
    return { calls, nas };
  }

  it("without the writer: the project is made, and the folder is off", async () => {
    const { repo } = fakeRepo({});
    const result = await new MediaProjectService(repo, ROOT, NO_LIBRARY).create(
      { title: "Kalcium alapok", month: "2026-12" },
      "u1",
    );
    assert.equal(result.created, true);
    assert.deepEqual(result.nasFolder, {
      state: "off",
      missing: [],
      made: [],
      reason: null,
    });
  });

  it("with the writer: a new project's folder is made, and the answer is the writer's", async () => {
    const { repo } = fakeRepo({});
    const { calls, nas } = fakeNas(COMPLETE);
    const result = await new MediaProjectService(
      repo,
      ROOT,
      NO_LIBRARY,
      nas,
    ).create({ title: "Kalcium alapok", month: "2026-12" }, "u1");
    assert.equal(result.created, true);
    assert.deepEqual(calls, ["make 2026-12-kalcium-alapok"]);
    assert.deepEqual(result.nasFolder, COMPLETE);
  });

  it("the same project saved again fills its folder in; an archived one's is only looked at", async () => {
    const active = fakeNas(COMPLETE);
    await new MediaProjectService(
      fakeRepo({ byCode: [row({ id: "p9" })] }).repo,
      ROOT,
      NO_LIBRARY,
      active.nas,
    ).create({ title: "Kalcium alapok", month: "2026-12" }, "u1");
    assert.deepEqual(active.calls, ["make 2026-12-kalcium-alapok"]);
    const archived = fakeNas(COMPLETE);
    await new MediaProjectService(
      fakeRepo({ byCode: [row({ archivedAt: AT })] }).repo,
      ROOT,
      NO_LIBRARY,
      archived.nas,
    ).create({ title: "Kalcium alapok", month: "2026-12" }, "u1");
    assert.deepEqual(archived.calls, ["look 2026-12-kalcium-alapok"]);
  });

  it("the NAS failing never fails the project: it is made, and the answer says the folder failed and why", async () => {
    for (const [thrown, reason] of [
      [new MediaProjectNasError("unreachable"), "unreachable"],
      [new MediaProjectNasError("not_a_folder", "2026"), "not_a_folder"],
      [new TypeError("something else"), "write_failed"],
    ] as const) {
      const { repo, calls } = fakeRepo({});
      const result = await new MediaProjectService(
        repo,
        ROOT,
        NO_LIBRARY,
        fakeNas(thrown).nas,
      ).create({ title: "Kalcium alapok", month: "2026-12" }, "u1");
      assert.equal(result.created, true, reason);
      assert.ok(
        calls.some((c) => c[0] === "create"),
        reason,
      );
      assert.deepEqual(
        result.nasFolder,
        { state: "failed", missing: [], made: [], reason },
        reason,
      );
    }
  });

  it("the look and the make by the project's id: the look writes nothing, an archived project's folder is not made, an unknown id is 404", async () => {
    const { calls, nas } = fakeNas(COMPLETE);
    const service = new MediaProjectService(
      fakeRepo({}).repo,
      ROOT,
      NO_LIBRARY,
      nas,
    );
    await service.nasFolder("p1");
    await service.makeNasFolder("p1", "u1");
    assert.deepEqual(calls, [
      "look 2026-12-kalcium-alapok",
      "make 2026-12-kalcium-alapok",
    ]);
    await assert.rejects(service.nasFolder("nincs"), { status: 404 });
    const archivedRepo = fakeRepo({}).repo;
    archivedRepo.find = async () => row({ archivedAt: AT });
    const archived = fakeNas(COMPLETE);
    await assert.rejects(
      new MediaProjectService(
        archivedRepo,
        ROOT,
        NO_LIBRARY,
        archived.nas,
      ).makeNasFolder("p1", "u1"),
      { status: 400 },
    );
    assert.deepEqual(archived.calls, []);
  });
});

describe("MediaProjectService: the NAS is spared, and what is made is traced (barracuda 69542, acrobot 69545)", () => {
  const CODE = "2026-12-kalcium-alapok";
  const answer = (over: Record<string, unknown> = {}) => ({
    state: "complete" as const,
    missing: [] as string[],
    made: [] as string[],
    reason: null,
    ...over,
  });
  /** A writer whose answers come from a list (the last one repeats), every call written down, with a clock the test turns. */
  function setup(
    answers: unknown[],
    repoOver: Partial<MediaProjectRepository> = {},
  ) {
    const calls: string[] = [];
    const queue = [...answers];
    const next = async (kind: string, code: string) => {
      calls.push(`${kind} ${code}`);
      const value = queue.length > 1 ? queue.shift() : queue[0];
      if (value instanceof Error) throw value;
      return value as ReturnType<typeof answer>;
    };
    const nas = {
      look: (code: string) => next("look", code),
      make: (code: string) => next("make", code),
    } as unknown as MediaProjectFolderWriter;
    const fake = fakeRepo({});
    Object.assign(fake.repo, repoOver);
    const service = new MediaProjectService(fake.repo, ROOT, NO_LIBRARY, nas);
    let clock = 1_000_000;
    (service as unknown as { now: () => number }).now = () => clock;
    return {
      service,
      calls,
      repoCalls: fake.calls,
      tick: (ms: number) => (clock += ms),
    };
  }

  it("a look is kept for 30 s: a second look asks the NAS nothing, a later one asks again", async () => {
    const { service, calls, tick } = setup([answer()]);
    await service.nasFolder("p1");
    tick(29_000);
    await service.nasFolder("p1");
    assert.deepEqual(calls, [`look ${CODE}`]);
    tick(2_000);
    await service.nasFolder("p1");
    assert.deepEqual(calls, [`look ${CODE}`, `look ${CODE}`]);
  });

  it("looks of one project at once share one call; a make always goes to the NAS, and its answer is what the next look gets", async () => {
    const { service, calls } = setup([
      answer({ state: "partial", missing: ["x"] }),
      answer({ made: ["2026/x/05_zene"] }),
    ]);
    const [a, b] = await Promise.all([
      service.nasFolder("p1"),
      service.nasFolder("p1"),
    ]);
    assert.deepEqual(calls, [`look ${CODE}`]);
    assert.equal(a, b);
    await service.makeNasFolder("p1", "u1");
    const after = await service.nasFolder("p1");
    assert.deepEqual(calls, [`look ${CODE}`, `make ${CODE}`]);
    assert.deepEqual(after.made, ["2026/x/05_zene"]);
  });

  it("a refused login or a wrong host key pauses every NAS call for 10 minutes (a make too), answering the same refusal", async () => {
    for (const reason of ["login", "host_key"] as const) {
      const { service, calls, tick } = setup([
        new MediaProjectNasError(reason),
        answer(),
      ]);
      assert.equal((await service.makeNasFolder("p1", "u1")).reason, reason);
      tick(60_000);
      assert.deepEqual(await service.makeNasFolder("p1", "u1"), {
        state: "failed",
        missing: [],
        made: [],
        reason,
      });
      assert.equal((await service.nasFolder("p1")).reason, reason);
      assert.equal(calls.length, 1, reason);
      tick(10 * 60_000);
      assert.equal(
        (await service.makeNasFolder("p1", "u1")).state,
        "complete",
        reason,
      );
      assert.equal(calls.length, 2, reason);
    }
  });

  it("an unreachable NAS does not pause: the next make tries again", async () => {
    const { service, calls } = setup([
      new MediaProjectNasError("unreachable"),
      answer(),
    ]);
    await service.makeNasFolder("p1", "u1");
    assert.equal((await service.makeNasFolder("p1", "u1")).state, "complete");
    assert.equal(calls.length, 2);
  });

  it("what a make made is an audit row (who, which project, which folders); nothing made, no row; a failed row never fails the make", async () => {
    const made = ["2026", `2026/${CODE}`];
    const { service, repoCalls } = setup([answer({ made }), answer()]);
    await service.makeNasFolder("p1", "u7");
    assert.deepEqual(
      repoCalls.filter((c) => c[0] === "recordNasFolder"),
      [["recordNasFolder", "u7", "p1", CODE, made]],
    );
    await service.makeNasFolder("p1", "u7");
    assert.equal(repoCalls.filter((c) => c[0] === "recordNasFolder").length, 1);
    const broken = setup([answer({ made })], {
      recordNasFolder: async () => {
        throw new Error("db down");
      },
    });
    assert.deepEqual(
      (await broken.service.makeNasFolder("p1", "u7")).made,
      made,
    );
  });

  it("making a project records who made its folders", async () => {
    const made = ["2026", `2026/${CODE}`];
    const { service, repoCalls } = setup([answer({ made })]);
    const result = await service.create(
      { title: "Kalcium alapok", month: "2026-12" },
      "u3",
    );
    assert.deepEqual(result.nasFolder.made, made);
    assert.deepEqual(
      repoCalls.find((c) => c[0] === "recordNasFolder"),
      ["recordNasFolder", "u3", "p1", CODE, made],
    );
  });
});
