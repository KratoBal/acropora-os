import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadGatewayException } from "@nestjs/common";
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
}

function build(world: World) {
  const calls: string[] = [];
  const asked: string[] = [];
  const seen: [string, string[]][] = [];
  const client = {
    albums: async () => world.albums.map((a) => a.album),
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
          runs: 1,
          links: [],
          ...world.details?.[assetId],
        })),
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
  return { service, calls, asked, seen };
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
    assert.ok(!calls.some((c) => c.startsWith("UNEXPECTED")), calls.join("; "));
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
    const world = (aiTags: number): World => ({
      albums: [album("A", [10, 11, 12, 13])],
      readable: new Set([id(10)]),
      missing: [row(1), row(2, { seenCount: 1 })],
      lastAlbum: { [id(1)]: "A", [id(2)]: "A" },
      details: {
        [id(1)]: {
          aiTags,
          humanTags: ["TAXON:ACROPORA"],
          links: [{ subjectType: "SERVICE_JOB", subjectId: "j1" }],
        },
      },
    });
    const plan = await build(world(2)).service.dryRun(NOW);
    assert.deepEqual(plan.wouldDelete, { facts: 1, aiTags: 2, runs: 1 });
    assert.deepEqual(plan.wouldOrphan, { humanTags: 1, links: 1 });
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
