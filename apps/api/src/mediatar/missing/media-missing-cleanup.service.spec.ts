import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadGatewayException, ConflictException } from "@nestjs/common";
import type {
  MediaLibraryAlbum,
  MediaLibrarySearchQuery,
} from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import type { ImmichClient } from "../immich.client.js";
import type { MediaTagService } from "../tags/media-tag.service.js";
import {
  CLEANUP_MAX_CANDIDATES,
  CLEANUP_MIN_SPAN_MS,
  UNSEEN_PROBE_LIMIT,
  MediaMissingCleanupService,
  type MissingState,
} from "./media-missing-cleanup.service.js";
import type {
  MediaMissingRepository,
  MissingDetail,
  MissingRow,
} from "./media-missing.repository.js";

/*
  THE MISSING-PICTURE CLEANUP'S DRY RUN (task os-mediatar-eltunt-kepek, PR 2). What turns this red: an album's pictures not written to
  the album memory; a stale missing picture not asked again, or a picture back not cleared; a state given without its condition (too few
  sightings, too short, no album, album not readable, no other picture readable, more than half an album); a run with too many candidates
  not blocked; the totals or the hash not following the candidates; anything that deletes being called; a failing library passed off as
  a list.
*/
const NOW = new Date("2026-12-10T12:00:00.000Z");
const HOUR = 60 * 60_000;
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const album = (key: string, ids: number[]) => ({
  album: {
    id: key,
    name: "",
    description: null,
    assetCount: ids.length,
    updatedAt: null,
  } as MediaLibraryAlbum,
  ids: ids.map(id),
});

/** A missing row that has waited long enough (3 sightings over 4 days) unless told otherwise. */
const row = (n: number, over: Partial<MissingRow> = {}): MissingRow => ({
  assetId: id(n),
  firstSeenAt: new Date(NOW.getTime() - 96 * HOUR),
  lastSeenAt: new Date(NOW.getTime() - HOUR),
  seenCount: 3,
  cleanedAt: null,
  ...over,
});

interface World {
  albums: ReturnType<typeof album>[];
  readable: Set<string>;
  missing: MissingRow[];
  lastAlbum: Record<string, string>;
  stale?: MissingRow[];
  details?: Record<string, Partial<MissingDetail>>;
  down?: boolean;
  /** The pictures the OS holds rows of and that are not missing yet (task os-mediatar-arva-cimkek). */
  withRows?: string[];
}

function build(world: World) {
  const calls: string[] = [];
  const asked: string[] = [];
  const seen: [string, string[]][] = [];
  const cleaned: { ids: string[]; userId: string; planHash: string }[] = [];
  let albumReads = 0;
  const client = {
    albums: async () => {
      albumReads++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return world.albums.map((a) => a.album);
    },
    search: async (query: MediaLibrarySearchQuery) => {
      const a = world.albums.find((x) => x.album.id === query.albumIds![0])!;
      const page = query.page ?? 1;
      const items = a.ids
        .slice((page - 1) * 200, page * 200)
        .map((x) => ({ id: x }));
      return {
        items,
        total: items.length,
        totalIsExact: true,
        page,
        nextPage: page * 200 < a.ids.length ? page + 1 : null,
      };
    },
    asset: async (assetId: string) => {
      asked.push(assetId);
      if (world.down) throw new ImmichApiError("unreachable", "down");
      if (!world.readable.has(assetId))
        throw new ImmichApiError("not_found", "gone");
      return { id: assetId };
    },
  } as unknown as ImmichClient;
  const tags = {
    recordMissing: async (ids: readonly string[]) => {
      calls.push(`recordMissing ${ids.join(",")}`);
    },
    clearMissing: async (ids: readonly string[]) => {
      calls.push(`clearMissing ${ids.join(",")}`);
      world.missing = world.missing.filter((m) => !ids.includes(m.assetId));
    },
  } as unknown as MediaTagService;
  // a Proxy: any method not listed here (a delete, an orphan mark) is recorded and fails the run
  const repo = new Proxy(
    {
      recordAlbumSeen: async (albumId: string, ids: readonly string[]) => {
        seen.push([albumId, [...ids]]);
      },
      missingToReprobe: async () => world.stale ?? [],
      withRowsNotMissing: async () => world.withRows ?? [],
      missing: async () => world.missing,
      lastAlbums: async (ids: readonly string[]) =>
        new Map(
          ids
            .filter((x) => world.lastAlbum[x])
            .map((x) => [x, world.lastAlbum[x]!]),
        ),
      details: async (ids: readonly string[]) =>
        ids.map((assetId) => ({
          assetId,
          fact: true,
          aiTags: 2,
          humanTags: [],
          rejectedAiTags: [],
          runs: 1,
          measurementRuns: 0,
          links: [],
          ...world.details?.[assetId],
        })),
      clean: async (
        ids: readonly string[],
        _at: Date,
        audit: { userId: string; planHash: string },
      ) => {
        calls.push("clean");
        cleaned.push({ ids: [...ids], ...audit });
        return {
          facts: 1,
          aiTags: 2,
          runs: 1,
          humanTags: 0,
          rejectedAiTags: 0,
          links: 0,
        };
      },
    },
    {
      get(target, name) {
        if (name in target) return target[name as keyof typeof target];
        calls.push(`UNEXPECTED ${String(name)}`);
        return () => Promise.reject(new Error(`unexpected ${String(name)}`));
      },
    },
  ) as unknown as MediaMissingRepository;
  const service = new MediaMissingCleanupService(client, tags, repo);
  return { service, calls, asked, seen, cleaned, albumReads: () => albumReads };
}

const stateOf = (
  plan: { rows: { assetId: string; state: MissingState }[] },
  n: number,
) => plan.rows.find((r) => r.assetId === id(n))?.state;

describe("the missing-picture cleanup's dry run", () => {
  it("writes every visible album's pictures to the album memory (all pages), and deletes nothing", async () => {
    const big = Array.from({ length: 450 }, (_, i) => 1000 + i);
    const { service, seen, calls } = build({
      albums: [album("A", [1, 2]), album("B", big)],
      readable: new Set(),
      missing: [],
      lastAlbum: {},
    });
    const plan = await service.dryRun(NOW);
    assert.deepEqual(
      seen.map(([a, ids]) => [a, ids.length]),
      [
        ["A", 2],
        ["B", 450],
      ],
    );
    assert.deepEqual([plan.albumsRead, plan.picturesSeenInAlbums], [2, 452]);
    assert.ok(
      !calls.some((c) => c.startsWith("UNEXPECTED") || c === "clean"),
      calls.join("; "),
    );
  });

  it("asks the stale missing pictures again: one back is cleared, one still gone gets a sighting", async () => {
    const { service, calls, asked } = build({
      albums: [],
      readable: new Set([id(1)]),
      missing: [row(1), row(2)],
      stale: [row(1), row(2)],
      lastAlbum: {},
    });
    const plan = await service.dryRun(NOW);
    assert.deepEqual(asked, [id(1), id(2)]);
    assert.ok(calls.includes(`clearMissing ${id(1)}`));
    assert.ok(calls.includes(`recordMissing ${id(2)}`));
    assert.deepEqual(plan.reprobed, {
      asked: 2,
      seenAgain: 1,
      stillMissing: 1,
    });
    assert.equal(plan.rows.length, 1, "the picture back is not on the list");
  });

  it("the states: too few sightings and too short are waiting; no album, an album not visible, and no other readable picture are not candidates", async () => {
    const { service } = build({
      albums: [album("A", [10, 11]), album("C", [30])],
      readable: new Set([id(10), id(11)]),
      missing: [
        row(1, { seenCount: 2 }),
        row(2, {
          firstSeenAt: new Date(NOW.getTime() - CLEANUP_MIN_SPAN_MS + HOUR),
          lastSeenAt: NOW,
        }),
        row(3),
        row(4),
        row(5),
        row(6),
      ],
      lastAlbum: {
        [id(1)]: "A",
        [id(2)]: "A",
        [id(4)]: "GONE_ALBUM",
        [id(5)]: "C",
        [id(6)]: "A",
      },
      // never seen in an album AND a person's tag on it: it stays (without the tag it is a candidate, see below)
      details: { [id(3)]: { humanTags: ["TAXON:ACROPORA"] } },
    });
    const plan = await service.dryRun(NOW);
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6].map((n) => stateOf(plan, n)),
      [
        "waiting",
        "waiting",
        "album_unknown",
        "album_not_visible",
        "album_unreadable",
        "candidate",
      ],
    );
  });

  it("more than half of an album's pictures at once is the album's matter, not the pictures'", async () => {
    const { service } = build({
      albums: [album("A", [10]), album("B", [20, 21, 22])],
      readable: new Set([id(10), id(20)]),
      missing: [row(1), row(2), row(3)],
      lastAlbum: { [id(1)]: "A", [id(2)]: "A", [id(3)]: "B" },
    });
    const plan = await service.dryRun(NOW);
    // A: two of three would go (more than half); B: one of four
    assert.deepEqual(
      [1, 2, 3].map((n) => stateOf(plan, n)),
      ["album_matter", "album_matter", "candidate"],
    );
  });

  it(`more than ${CLEANUP_MAX_CANDIDATES} candidates block the run`, async () => {
    const many = Array.from(
      { length: CLEANUP_MAX_CANDIDATES + 1 },
      (_, i) => 100 + i,
    );
    const albumIds = Array.from({ length: 200 }, (_, i) => 1000 + i);
    const { service } = build({
      albums: [album("A", albumIds)],
      readable: new Set(albumIds.map(id)),
      missing: many.map((n) => row(n)),
      lastAlbum: Object.fromEntries(many.map((n) => [id(n), "A"])),
    });
    const plan = await service.dryRun(NOW);
    assert.equal(plan.counts.candidate, CLEANUP_MAX_CANDIDATES + 1);
    assert.equal(plan.blocked, true);
    const fewer = build({
      albums: [album("A", albumIds)],
      readable: new Set(albumIds.map(id)),
      missing: many.slice(1).map((n) => row(n)),
      lastAlbum: Object.fromEntries(many.map((n) => [id(n), "A"])),
    });
    assert.equal((await fewer.service.dryRun(NOW)).blocked, false);
  });

  it("the totals count the candidates only, and the hash follows what a candidate holds", async () => {
    const world = (aiTags: number, rejected = ["SCENE:AKVARIUM"]): World => ({
      albums: [album("A", [10, 11, 12, 13])],
      readable: new Set([id(10)]),
      missing: [row(1), row(2, { seenCount: 1 })],
      lastAlbum: { [id(1)]: "A", [id(2)]: "A" },
      details: {
        [id(1)]: {
          aiTags,
          humanTags: ["TAXON:ACROPORA"],
          rejectedAiTags: rejected,
          links: [{ subjectType: "SERVICE_JOB", subjectId: "j1" }],
        },
      },
    });
    const plan = await build(world(2)).service.dryRun(NOW);
    assert.deepEqual(plan.wouldDelete, { facts: 1, aiTags: 2, runs: 1 });
    assert.deepEqual(plan.wouldOrphan, {
      humanTags: 1,
      rejectedAiTags: 1,
      links: 1,
    });
    assert.notEqual(
      plan.planHash,
      (await build(world(2, [])).service.dryRun(NOW)).planHash,
      "a turned-down AI tag is in the hash",
    );
    assert.equal(
      plan.planHash,
      (await build(world(2)).service.dryRun(NOW)).planHash,
      "the same list, the same hash",
    );
    assert.notEqual(
      plan.planHash,
      (await build(world(3)).service.dryRun(NOW)).planHash,
      "one more AI tag, another hash",
    );
  });

  it("any other failure of the library fails the run (502), never a list", async () => {
    const { service } = build({
      albums: [],
      readable: new Set(),
      missing: [row(1)],
      stale: [row(1)],
      lastAlbum: {},
      down: true,
    });
    await assert.rejects(
      service.dryRun(NOW),
      (e: Error) => e instanceof BadGatewayException,
    );
  });
});

describe("the dry run, after a cleanup (PR 2b)", () => {
  it("a cleaned picture is listed as cleaned, never again a candidate, and stays out of the hash", async () => {
    const world = (cleanedAt: Date | null): World => ({
      albums: [album("A", [10, 11, 12, 13])],
      readable: new Set([id(10)]),
      missing: [row(1, { cleanedAt })],
      lastAlbum: { [id(1)]: "A" },
    });
    const done = await build(world(NOW)).service.dryRun(NOW);
    assert.equal(stateOf(done, 1), "cleaned");
    assert.equal(done.counts.candidate, 0);
    const open = await build(world(null)).service.dryRun(NOW);
    assert.equal(
      stateOf(open, 1),
      "candidate",
      "the same picture not cleaned is a candidate",
    );
    const empty = await build({ ...world(null), missing: [] }).service.dryRun(
      NOW,
    );
    assert.equal(
      done.planHash,
      empty.planHash,
      "a cleaned picture is not in the hash",
    );
  });

  it("the hash does not hang on the order the database gave a picture's tags and links in", async () => {
    const world = (flip: boolean): World => ({
      albums: [album("A", [10, 11, 12, 13])],
      readable: new Set([id(10)]),
      missing: [row(1)],
      lastAlbum: { [id(1)]: "A" },
      details: {
        [id(1)]: {
          humanTags: flip
            ? ["TAXON:ACROPORA", "SCENE:AKVARIUM"]
            : ["SCENE:AKVARIUM", "TAXON:ACROPORA"],
          links: flip
            ? [
                { subjectType: "WORKSHEET", subjectId: "w" },
                { subjectType: "PRODUCT", subjectId: "p" },
              ]
            : [
                { subjectType: "PRODUCT", subjectId: "p" },
                { subjectType: "WORKSHEET", subjectId: "w" },
              ],
        },
      },
    });
    assert.equal(
      (await build(world(true)).service.dryRun(NOW)).planHash,
      (await build(world(false)).service.dryRun(NOW)).planHash,
    );
  });

  it("two dry runs at the same moment read the albums once (single flight); one after the other read twice", async () => {
    const b = build({
      albums: [album("A", [10])],
      readable: new Set(),
      missing: [],
      lastAlbum: {},
    });
    const [x, y] = await Promise.all([
      b.service.dryRun(NOW),
      b.service.dryRun(NOW),
    ]);
    assert.equal(b.albumReads(), 1);
    assert.equal(x, y);
    await b.service.dryRun(NOW);
    assert.equal(b.albumReads(), 2);
  });
});

describe("the cleanup of a reviewed list (PR 2b)", () => {
  const candidates = (): World => ({
    albums: [album("A", [10, 11, 12, 13, 14])],
    readable: new Set([id(10)]),
    missing: [row(2), row(1), row(3, { seenCount: 1 })],
    lastAlbum: { [id(1)]: "A", [id(2)]: "A", [id(3)]: "A" },
  });
  const code = (e: Error) =>
    JSON.stringify((e as ConflictException).getResponse());

  it("with the hash of the list read: the candidates (only them) are cleaned once, with the person and the hash for the audit row", async () => {
    const reviewed = (await build(candidates()).service.dryRun(NOW)).planHash;
    const b = build(candidates());
    const done = await b.service.apply(reviewed, "u1", NOW);
    assert.deepEqual(b.cleaned, [
      { ids: [id(2), id(1)], userId: "u1", planHash: reviewed },
    ]);
    assert.deepEqual(done, {
      planHash: reviewed,
      assets: 2,
      facts: 1,
      aiTags: 2,
      runs: 1,
      humanTags: 0,
      rejectedAiTags: 0,
      links: 0,
    });
  });

  it("with another hash (the list changed since it was read): 409 plan_changed with the fresh hash, and nothing is cleaned", async () => {
    const b = build(candidates());
    const fresh = (await build(candidates()).service.dryRun(NOW)).planHash;
    await assert.rejects(
      b.service.apply("f".repeat(64), "u1", NOW),
      (e: Error) => {
        assert.ok(e instanceof ConflictException);
        assert.deepEqual(e.getResponse(), {
          message: "the list changed since it was read: read the new one",
          code: "plan_changed",
          planHash: fresh,
        });
        return true;
      },
    );
    assert.deepEqual(b.cleaned, []);
  });

  it("a blocked list is not cleaned even with its own hash (409 plan_blocked)", async () => {
    const many = Array.from(
      { length: CLEANUP_MAX_CANDIDATES + 1 },
      (_, i) => 100 + i,
    );
    const albumIds = Array.from({ length: 200 }, (_, i) => 1000 + i);
    const world = (): World => ({
      albums: [album("A", albumIds)],
      readable: new Set(albumIds.map(id)),
      missing: many.map((n) => row(n)),
      lastAlbum: Object.fromEntries(many.map((n) => [id(n), "A"])),
    });
    const hash = (await build(world()).service.dryRun(NOW)).planHash;
    const b = build(world());
    await assert.rejects(
      b.service.apply(hash, "u1", NOW),
      (e: Error) =>
        e instanceof ConflictException && code(e).includes("plan_blocked"),
    );
    assert.deepEqual(b.cleaned, []);
  });

  it("an empty list with its hash cleans nothing and writes no audit row", async () => {
    const world = (): World => ({
      albums: [],
      readable: new Set(),
      missing: [],
      lastAlbum: {},
    });
    const hash = (await build(world()).service.dryRun(NOW)).planHash;
    const b = build(world());
    assert.equal((await b.service.apply(hash, "u1", NOW)).assets, 0);
    assert.deepEqual(b.cleaned, []);
  });

  it("a second cleanup while one runs is refused (409 cleanup_running), and the first goes through", async () => {
    const reviewed = (await build(candidates()).service.dryRun(NOW)).planHash;
    const b = build(candidates());
    const first = b.service.apply(reviewed, "u1", NOW);
    await assert.rejects(
      b.service.apply(reviewed, "u2", NOW),
      (e: Error) =>
        e instanceof ConflictException && code(e).includes("cleanup_running"),
    );
    assert.equal((await first).assets, 2);
    assert.equal(b.cleaned.length, 1);
  });
});

describe("a picture no dry run ever saw in an album (task os-mediatar-arva-cimkek, acrobot 69648/69651)", () => {
  /** The asking order made fixed for the test (the service shuffles). */
  const fixed = (b: ReturnType<typeof build>) => {
    (b.service as unknown as { shuffle: (ids: string[]) => string[] }).shuffle =
      (ids) => ids;
    return b;
  };

  it("with only rebuildable rows it is a candidate after the same sightings; a person's tag, a turned-down AI tag or a link keeps it album_unknown", async () => {
    const { service } = build({
      albums: [album("A", [10])],
      readable: new Set([id(10)]),
      missing: [row(1), row(2), row(3), row(4), row(5, { seenCount: 2 })],
      lastAlbum: {},
      details: {
        [id(2)]: { humanTags: ["TAXON:ACROPORA"] },
        [id(3)]: { rejectedAiTags: ["TAXON:FISH"] },
        [id(4)]: {
          links: [{ subjectType: "SERVICE_TICKET", subjectId: "t1" }],
        },
      },
    });
    const plan = await service.dryRun(NOW);
    assert.deepEqual(
      [1, 2, 3, 4, 5].map((n) => stateOf(plan, n)),
      [
        "candidate",
        "album_unknown",
        "album_unknown",
        "album_unknown",
        "waiting",
      ],
    );
  });

  it("a candidate with no album is not counted in any album's share, and the album rule still holds for the others", async () => {
    const { service } = build({
      albums: [album("A", [10]), album("B", [20, 21, 22])],
      readable: new Set([id(10), id(20)]),
      missing: [row(1), row(2), row(3), row(9)],
      lastAlbum: { [id(1)]: "A", [id(2)]: "A", [id(3)]: "B" },
    });
    const plan = await service.dryRun(NOW);
    assert.deepEqual(
      [1, 2, 3, 9].map((n) => stateOf(plan, n)),
      ["album_matter", "album_matter", "candidate", "candidate"],
    );
  });

  it("the reviewed cleanup takes it like any candidate", async () => {
    const world = (): World => ({
      albums: [album("A", [10])],
      readable: new Set([id(10)]),
      missing: [row(7)],
      lastAlbum: {},
    });
    const reviewed = (await build(world()).service.dryRun(NOW)).planHash;
    const b = build(world());
    await b.service.apply(reviewed, "u1", NOW);
    assert.deepEqual(b.cleaned, [
      { ids: [id(7)], userId: "u1", planHash: reviewed },
    ]);
  });

  it("DISCOVERY: the pictures with OS rows no album showed are asked; the gone ones get a first sighting, an album's or a readable one does not", async () => {
    const b = fixed(
      build({
        albums: [album("A", [10, 11])],
        readable: new Set([id(10), id(11), id(50)]),
        missing: [],
        lastAlbum: {},
        withRows: [id(10), id(50), id(51), id(52)],
      }),
    );
    const plan = await b.service.dryRun(NOW);
    assert.ok(
      !b.asked.includes(id(10)),
      "a picture an album showed is not asked",
    );
    assert.ok([id(50), id(51), id(52)].every((x) => b.asked.includes(x)));
    assert.ok(
      b.calls.includes(`recordMissing ${id(51)},${id(52)}`),
      b.calls.join(" | "),
    );
    assert.deepEqual(plan.unseen, { found: 3, asked: 3, missing: 2 });
  });

  it("at most UNSEEN_PROBE_LIMIT are asked in one run", async () => {
    const many = Array.from({ length: UNSEEN_PROBE_LIMIT + 50 }, (_, i) =>
      id(1000 + i),
    );
    const b = fixed(
      build({
        albums: [album("A", [10])],
        readable: new Set([id(10)]),
        missing: [],
        lastAlbum: {},
        withRows: many,
      }),
    );
    const plan = await b.service.dryRun(NOW);
    assert.deepEqual(plan.unseen, {
      found: UNSEEN_PROBE_LIMIT + 50,
      asked: UNSEEN_PROBE_LIMIT,
      missing: UNSEEN_PROBE_LIMIT,
    });
    assert.equal(
      b.asked.filter((x) => many.includes(x)).length,
      UNSEEN_PROBE_LIMIT,
    );
  });

  it("the library failing while the unseen pictures are asked fails the run: no picture gets a false sighting", async () => {
    const b = fixed(
      build({
        albums: [album("A", [10])],
        readable: new Set([id(10)]),
        missing: [],
        lastAlbum: {},
        withRows: [id(60)],
      }),
    );
    // the albums read fine, then the library goes down for the asking
    const client = (
      b.service as unknown as {
        client: { asset: (x: string) => Promise<unknown> };
      }
    ).client;
    const original = client.asset;
    client.asset = async () => {
      throw new ImmichApiError("unreachable", "down");
    };
    await assert.rejects(b.service.dryRun(NOW));
    assert.ok(!b.calls.some((c) => c.startsWith(`recordMissing ${id(60)}`)));
    client.asset = original;
  });
});

describe("a measurement run stays (nautilus 69671, barracuda 69673, acrobot 69674)", () => {
  it("the plan does not count it among the runs that would go, shows it as kept, and hashes it", async () => {
    const world = (measurementRuns: number): World => ({
      albums: [album("A", [10, 11, 12, 13, 14])],
      readable: new Set([id(10)]),
      missing: [row(1)],
      lastAlbum: { [id(1)]: "A" },
      details: { [id(1)]: { runs: 3, measurementRuns } },
    });
    const plan = await build(world(2)).service.dryRun(NOW);
    assert.equal(stateOf(plan, 1), "candidate");
    assert.equal(plan.wouldDelete.runs, 1);
    assert.deepEqual(plan.kept, { measurementRuns: 2 });
    const other = await build(world(1)).service.dryRun(NOW);
    assert.notEqual(
      other.planHash,
      plan.planHash,
      "the kept runs are part of what the list names",
    );
  });

  it("a picture never seen in an album with measurement runs is still a candidate: the cleanup would not delete them anyway", async () => {
    const { service } = build({
      albums: [album("A", [10])],
      readable: new Set([id(10)]),
      missing: [row(6)],
      lastAlbum: {},
      details: { [id(6)]: { runs: 3, measurementRuns: 2 } },
    });
    const plan = await service.dryRun(NOW);
    assert.equal(stateOf(plan, 6), "candidate");
    assert.deepEqual(plan.kept, { measurementRuns: 2 });
  });
});
