import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { MediaTagExpression, MediaTagKind } from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import {
  ImmichStubClient,
  stubAlbumAssetIds,
  stubAlbums,
  stubAssets,
} from "./immich-stub.client.js";
import type { ImmichClient } from "./immich.client.js";
import { MediatarSearchQueryDto } from "./mediatar.dto.js";
import {
  ALBUM_IDS_CACHE_ALBUMS,
  ALBUM_IDS_TTL_MS,
  MISSING_RETRY_MS,
  MediatarService,
} from "./mediatar.service.js";
import type { MediaTagService } from "./tags/media-tag.service.js";

/** THE TAG SEARCH of the Mediatar (os-mediatar-menu; since 5fe0bd74 through `MediaTagService.assetIdsMatching`, one tag a one-term expression): the tag table gives the ids, the library the pictures. */
const A = stubAssets();

interface Call {
  kind: MediaTagKind;
  key: string;
  page: number;
  size: number;
  within?: readonly string[];
}
/**
 * The tag table as a fake: a fixed id list and the exact total, recording what it was asked. The pictures written as missing are
 * left out of the list and the total when the search asks for it (`skipMissingFor`), as the database does.
 */
function fakeTags(ids: string[], total = ids.length) {
  const calls: Call[] = [];
  const missing = new Set<string>();
  const recorded: string[][] = [];
  const cleared: string[][] = [];
  const skips: (number | undefined)[] = [];
  const tags = {
    // one tag is a one-term expression (card 5fe0bd74): recorded as the kind and the key it was before
    assetIdsMatching: (
      expression: MediaTagExpression,
      {
        page,
        size,
        within,
        skipMissingFor,
      }: {
        page: number;
        size: number;
        within?: readonly string[];
        skipMissingFor?: number;
      },
    ) => {
      const [term] = expression.terms;
      calls.push({
        kind: term!.kind,
        key: term!.key,
        page,
        size,
        ...(within ? { within } : {}),
      });
      skips.push(skipMissingFor);
      const kept =
        skipMissingFor === undefined
          ? ids
          : ids.filter((id) => !missing.has(id));
      return Promise.resolve({
        ids: kept,
        total: total - (ids.length - kept.length),
      });
    },
    recordMissing: (assetIds: readonly string[]) => {
      recorded.push([...assetIds]);
      assetIds.forEach((id) => missing.add(id));
      return Promise.resolve();
    },
    clearMissing: (assetIds: readonly string[]) => {
      cleared.push([...assetIds]);
      assetIds.forEach((id) => missing.delete(id));
      return Promise.resolve();
    },
  } as unknown as MediaTagService;
  return { tags, calls, missing, recorded, cleared, skips };
}

/**
 * The tag table as a fake that pages a whole id list (and leaves out the missing ones when asked), for the page that comes out
 * short: what the second reading brings is the next id of the list, as on the database.
 */
function pagedTags(all: string[]) {
  const missing = new Set<string>();
  const recorded: string[][] = [];
  let readings = 0;
  const tags = {
    assetIdsMatching: (
      _expression: MediaTagExpression,
      {
        page,
        size,
        skipMissingFor,
      }: { page: number; size: number; skipMissingFor?: number },
    ) => {
      readings++;
      const kept =
        skipMissingFor === undefined
          ? all
          : all.filter((id) => !missing.has(id));
      return Promise.resolve({
        ids: kept.slice((page - 1) * size, page * size),
        total: kept.length,
      });
    },
    recordMissing: (assetIds: readonly string[]) => {
      recorded.push([...assetIds]);
      assetIds.forEach((id) => missing.add(id));
      return Promise.resolve();
    },
    clearMissing: (assetIds: readonly string[]) => {
      assetIds.forEach((id) => missing.delete(id));
      return Promise.resolve();
    },
  } as unknown as MediaTagService;
  return { tags, missing, recorded, readings: () => readings };
}

/** The stub library, counting which pictures it was asked for. */
function countingLibrary() {
  const asked: string[] = [];
  const stub = new ImmichStubClient();
  const client = Object.assign(stub, {
    asset: (id: string) => {
      asked.push(id);
      return ImmichStubClient.prototype.asset.call(stub, id);
    },
  }) as ImmichClient;
  return { client, asked };
}
const GONE = "00000000-0000-4000-8000-0000000fffff";

describe("the tag search: the tag table gives the ids, the library the pictures", () => {
  it("asks the tag table with the kind, key, page and size, and returns the pictures in the tag table's order with the exact count", async () => {
    const { tags, calls } = fakeTags([A[3]!.id, A[1]!.id, A[2]!.id], 3);
    const r = await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "TAXON:ACROPORA",
      page: 1,
      size: 48,
    });
    assert.deepEqual(calls, [
      { kind: "TAXON", key: "ACROPORA", page: 1, size: 48 },
    ]);
    assert.deepEqual(
      r.items.map((a) => a.id),
      [A[3]!.id, A[1]!.id, A[2]!.id],
    );
    assert.deepEqual(
      [r.total, r.totalIsExact, r.page, r.nextPage],
      [3, true, 1, null],
    );
  });

  it("the next page is known from the exact total (the tag table's), and the default page and size are 1 and 50", async () => {
    const { tags, calls } = fakeTags([A[0]!.id, A[1]!.id], 120);
    const first = await new MediatarService(
      new ImmichStubClient(),
      tags,
    ).search({
      tag: "EQUIPMENT:VILAGITAS",
      size: 2,
    });
    assert.deepEqual([first.total, first.page, first.nextPage], [120, 1, 2]);
    const last = await new MediatarService(new ImmichStubClient(), tags).search(
      {
        tag: "EQUIPMENT:VILAGITAS",
        page: 60,
        size: 2,
      },
    );
    assert.equal(last.nextPage, null);
    await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "PERSON:NONE",
    });
    assert.deepEqual(calls.at(-1), {
      kind: "PERSON",
      key: "NONE",
      page: 1,
      size: 50,
    });
  });

  it("a picture the library no longer has is written as missing and left out of the page and the count alike", async () => {
    const { tags, recorded, skips } = fakeTags([A[0]!.id, GONE, A[1]!.id], 3);
    const r = await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "SCENE:CLOSE_UP",
    });
    assert.deepEqual(
      r.items.map((a) => a.id),
      [A[0]!.id, A[1]!.id],
    );
    assert.equal(r.total, 2, "the count is what the pages hold");
    assert.deepEqual(recorded, [[GONE]]);
    assert.deepEqual(
      skips,
      [MISSING_RETRY_MS, MISSING_RETRY_MS],
      "every reading leaves out the pictures seen missing within the day",
    );
  });

  it("any other failure of the library is the search's failure (502), never a half-filled page", async () => {
    const down = Object.assign(new ImmichStubClient(), {
      asset: () => Promise.reject(new ImmichApiError("unreachable")),
    }) as ImmichClient;
    const { tags } = fakeTags([A[0]!.id]);
    await assert.rejects(
      new MediatarService(down, tags).search({ tag: "TAXON:ACROPORA" }),
      (e: Error) => e instanceof BadGatewayException,
    );
  });

  it("asks the library five pictures at a time, no more", async () => {
    let running = 0;
    let peak = 0;
    const slow = Object.assign(new ImmichStubClient(), {
      asset: async (id: string) => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return A.find((a) => a.id === id)!;
      },
    }) as ImmichClient;
    const { tags } = fakeTags(A.slice(0, 20).map((a) => a.id));
    const r = await new MediatarService(slow, tags).search({
      tag: "TAXON:ACROPORA",
      size: 20,
    });
    assert.equal(r.items.length, 20);
    assert.ok(peak > 1 && peak <= 5, `peak ${peak}`);
  });

  it("an empty tag set is an empty page with a zero exact count, and the library is not asked", async () => {
    let asked = 0;
    const client = Object.assign(new ImmichStubClient(), {
      asset: () => {
        asked++;
        return Promise.reject(new Error("must not be asked"));
      },
    }) as ImmichClient;
    const r = await new MediatarService(client, fakeTags([], 0).tags).search({
      tag: "TAXON:ACROPORA",
    });
    assert.deepEqual([r.items.length, r.total, r.totalIsExact], [0, 0, true]);
    assert.equal(asked, 0);
  });
});

describe("the tag filter stands alone and has a fixed shape", () => {
  const service = () =>
    new MediatarService(new ImmichStubClient(), fakeTags([A[0]!.id]).tags);

  it("another filter next to the tag is 400, whichever it is (the album alone is allowed, see below), and the tag table is not asked", async () => {
    const { tags, calls } = fakeTags([A[0]!.id]);
    const s = new MediatarService(new ImmichStubClient(), tags);
    for (const other of [
      { text: "koral" },
      { fileName: "a" },
      { description: "d" },
      { type: "VIDEO" as const },
      { takenAfter: "2026-01-01" },
      { takenBefore: "2026-12-31" },
      { city: "Szeged" },
      { country: "HU" },
    ])
      await assert.rejects(
        s.search({ tag: "TAXON:ACROPORA", ...other }),
        (e: Error) => e instanceof BadRequestException,
        JSON.stringify(other),
      );
    assert.equal(calls.length, 0);
  });

  it("a tag that is not <KIND>:<KEY> with a known kind is 400", async () => {
    for (const bad of [
      "",
      "TAXON",
      "TAXON:",
      "ORDER:1",
      "taxon:acropora",
      ":X",
    ])
      await assert.rejects(
        service().search({ tag: bad }),
        (e: Error) => e instanceof BadRequestException,
        bad,
      );
  });

  it("the page and the size do go with the tag", async () => {
    await service().search({ tag: "TAXON:ACROPORA", page: 2, size: 10 });
  });
});

describe("a tag inside an album (os-mediatar-cimke-album): the album's ids go to the tag table, which counts and pages within them", () => {
  const [FIRST, , EMPTY] = stubAlbums();
  const inFirst = stubAlbumAssetIds(FIRST!.id);

  it("hands the album's picture ids to the tag table and returns its pictures with its exact count within the album", async () => {
    const { tags, calls } = fakeTags([inFirst[3]!, inFirst[1]!], 2);
    const r = await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "TAXON:ACROPORA",
      albumId: FIRST!.id,
      page: 1,
      size: 48,
    });
    assert.equal(calls.length, 1);
    assert.deepEqual([...calls[0]!.within!].sort(), [...inFirst].sort());
    assert.deepEqual(
      r.items.map((a) => a.id),
      [inFirst[3]!, inFirst[1]!],
    );
    assert.deepEqual([r.total, r.totalIsExact, r.nextPage], [2, true, null]);
  });

  it("without an album the tag table gets no id list at all (the whole library, as before)", async () => {
    const { tags, calls } = fakeTags([A[0]!.id]);
    await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "TAXON:ACROPORA",
    });
    assert.equal("within" in calls[0]!, false);
  });

  it("an album with no pictures is an empty exact page, one the library does not have is a 404 album_not_found, and the tag table is asked for neither", async () => {
    const { tags, calls } = fakeTags([A[0]!.id]);
    const s = new MediatarService(new ImmichStubClient(), tags);
    const r = await s.search({ tag: "TAXON:ACROPORA", albumId: EMPTY!.id });
    assert.deepEqual(
      [r.items.length, r.total, r.totalIsExact, r.nextPage],
      [0, 0, true, null],
    );
    await assert.rejects(
      s.search({
        tag: "TAXON:ACROPORA",
        albumId: "00000000-0000-4000-9000-0000000fffff",
      }),
      (e: Error) =>
        e instanceof NotFoundException &&
        (e.getResponse() as { code: string }).code === "album_not_found",
    );
    assert.equal(calls.length, 0);
  });

  it("an album of several library pages is read in full (200 a call), and the other filters still stand outside the tag", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `id-${i}`);
    const asked: number[] = [];
    const client = new (class extends ImmichStubClient {
      search(query: { page?: number; size?: number }) {
        asked.push(query.page ?? 1);
        const page = query.page ?? 1;
        const items = ids
          .slice((page - 1) * 200, page * 200)
          .map((id) => ({ ...A[0]!, id }));
        return Promise.resolve({
          items,
          total: items.length,
          totalIsExact: false,
          page,
          nextPage: page * 200 < ids.length ? page + 1 : null,
        });
      }
    })();
    const { tags, calls } = fakeTags([]);
    await new MediatarService(client, tags).search({
      tag: "TAXON:ACROPORA",
      albumId: FIRST!.id,
    });
    assert.deepEqual(asked, [1, 2, 3]);
    assert.deepEqual(calls[0]!.within, ids);
    await assert.rejects(
      new MediatarService(client, tags).search({
        tag: "TAXON:ACROPORA",
        albumId: FIRST!.id,
        text: "koral",
      }),
      (e: Error) => e instanceof BadRequestException,
    );
  });

  it("an album of 5000 pictures or more is refused (400 album_too_large) instead of being read on without end", async () => {
    const client = new (class extends ImmichStubClient {
      search(query: { page?: number }) {
        const page = query.page ?? 1;
        return Promise.resolve({
          items: Array.from({ length: 200 }, (_, i) => ({
            ...A[0]!,
            id: `p${page}-${i}`,
          })),
          total: 200,
          totalIsExact: false,
          page,
          nextPage: page + 1,
        });
      }
    })();
    const { tags, calls } = fakeTags([]);
    await assert.rejects(
      new MediatarService(client, tags).search({
        tag: "TAXON:ACROPORA",
        albumId: FIRST!.id,
      }),
      (e: BadRequestException) =>
        e instanceof BadRequestException &&
        (e.getResponse() as { code: string }).code === "album_too_large",
    );
    assert.equal(calls.length, 0);
  });
});

describe("a tag inside an album remembers the album's picture ids for a minute (barracuda on #3291)", () => {
  const [FIRST, SECOND] = stubAlbums();
  /** The stub with the library's searches counted: how many times the album's ids were really read. */
  const counting = () => {
    const searches: string[] = [];
    const client = new (class extends ImmichStubClient {
      search(query: Parameters<ImmichStubClient["search"]>[0]) {
        searches.push((query.albumIds ?? []).join(","));
        return super.search(query);
      }
    })();
    return { client, searches };
  };
  const tagIn = (s: MediatarService, albumId: string) =>
    s.search({ tag: "TAXON:ACROPORA", albumId });

  it("the second search of an album within a minute does not read the library again, another album does, and a minute later it does", async () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    try {
      const { client, searches } = counting();
      const s = new MediatarService(client, fakeTags([A[0]!.id]).tags);
      await tagIn(s, FIRST!.id);
      await tagIn(s, FIRST!.id);
      await tagIn(s, FIRST!.id);
      assert.equal(searches.length, 1);
      await tagIn(s, SECOND!.id);
      assert.equal(searches.length, 2);
      mock.timers.tick(ALBUM_IDS_TTL_MS - 1);
      await tagIn(s, FIRST!.id);
      assert.equal(searches.length, 2);
      mock.timers.tick(2);
      await tagIn(s, FIRST!.id);
      assert.equal(searches.length, 3);
    } finally {
      mock.timers.reset();
    }
  });

  it("the remembered ids are the same ones the tag table gets (the cache hands out what was read)", async () => {
    const { client } = counting();
    const { tags, calls } = fakeTags([A[0]!.id]);
    const s = new MediatarService(client, tags);
    await tagIn(s, FIRST!.id);
    await tagIn(s, FIRST!.id);
    assert.deepEqual(calls[1]!.within, calls[0]!.within);
    assert.deepEqual(
      [...calls[1]!.within!].sort(),
      [...stubAlbumAssetIds(FIRST!.id)].sort(),
    );
  });

  it("only a success is remembered: an album that is gone is asked again, and two searches at the same moment share one read", async () => {
    const { client, searches } = counting();
    const s = new MediatarService(client, fakeTags([A[0]!.id]).tags);
    const gone = "00000000-0000-4000-9000-0000000fffff";
    for (let i = 0; i < 2; i++)
      await assert.rejects(
        tagIn(s, gone),
        (e: Error) => e instanceof NotFoundException,
      );
    assert.equal(searches.length, 2);
    searches.length = 0;
    await Promise.all([
      tagIn(s, FIRST!.id),
      tagIn(s, FIRST!.id),
      tagIn(s, FIRST!.id),
    ]);
    assert.equal(searches.length, 1);
  });

  it("at most ALBUM_IDS_CACHE_ALBUMS albums are remembered, the oldest goes first", async () => {
    const searches: string[] = [];
    const client = new (class extends ImmichStubClient {
      search(query: Parameters<ImmichStubClient["search"]>[0]) {
        searches.push((query.albumIds ?? []).join(","));
        return Promise.resolve({
          items: [{ ...A[0]!, id: "only-one" }],
          total: 1,
          totalIsExact: true,
          page: 1,
          nextPage: null,
        });
      }
    })();
    const s = new MediatarService(client, fakeTags([]).tags);
    const album = (n: number) =>
      `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
    for (let n = 1; n <= ALBUM_IDS_CACHE_ALBUMS + 1; n++)
      await tagIn(s, album(n));
    assert.equal(searches.length, ALBUM_IDS_CACHE_ALBUMS + 1);
    await tagIn(s, album(ALBUM_IDS_CACHE_ALBUMS + 1)); // the newest is remembered
    assert.equal(searches.length, ALBUM_IDS_CACHE_ALBUMS + 1);
    await tagIn(s, album(1)); // the oldest was let go: read again
    assert.equal(searches.length, ALBUM_IDS_CACHE_ALBUMS + 2);
  });
});

describe("MediatarSearchQueryDto: the tag parameter", () => {
  const props = async (q: Record<string, unknown>) =>
    (await validate(plainToInstance(MediatarSearchQueryDto, q))).map(
      (e) => e.property,
    );

  it("accepts <KIND>:<KEY> in capitals and rejects other shapes before they reach the service", async () => {
    assert.deepEqual(await props({ tag: "TAXON:ACROPORA_MILLEPORA" }), []);
    assert.deepEqual(await props({ tag: "PERSON:NONE", page: "2" }), []);
    for (const bad of ["taxon:acropora", "TAXON", "TAXON:a b", "X".repeat(120)])
      assert.deepEqual(await props({ tag: bad }), ["tag"], bad);
  });
});

describe("the pictures the library does not have (os-mediatar-eltunt-kepek): the count and the pages agree", () => {
  const GONE_2 = "00000000-0000-4000-8000-0000000ffffe";

  it("a page that comes out short is read once more without the missing picture: full page, exact count, the next page right", async () => {
    const { tags, recorded, readings } = pagedTags([
      A[0]!.id,
      GONE,
      A[1]!.id,
      A[2]!.id,
    ]);
    const library = countingLibrary();
    const r = await new MediatarService(library.client, tags).search({
      tag: "TAXON:CORAL",
      size: 2,
    });
    assert.deepEqual(
      r.items.map((a) => a.id),
      [A[0]!.id, A[1]!.id],
    );
    assert.deepEqual([r.total, r.nextPage], [3, 2]);
    assert.equal(readings(), 2);
    assert.deepEqual(recorded, [[GONE]]);
    assert.deepEqual(
      library.asked,
      [A[0]!.id, GONE, A[1]!.id],
      "a picture already looked up is not asked again",
    );
    const second = await new MediatarService(library.client, tags).search({
      tag: "TAXON:CORAL",
      page: 2,
      size: 2,
    });
    assert.deepEqual(
      second.items.map((a) => a.id),
      [A[2]!.id],
    );
    assert.equal(second.nextPage, null);
  });

  it("the page is read again ONCE: one more missing picture on the second reading is taken off the count and written", async () => {
    const { tags, recorded, readings } = pagedTags([
      GONE,
      GONE_2,
      A[0]!.id,
      A[1]!.id,
    ]);
    const r = await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "TAXON:CORAL",
      size: 1,
    });
    assert.equal(readings(), 2, "not a third time");
    assert.deepEqual(r.items, []);
    assert.equal(r.total, 2, "four, less the two found missing");
    assert.deepEqual(recorded, [[GONE], [GONE_2]]);
  });

  it("a search with every picture there reads once and writes nothing missing; exactly the pictures shown are cleared (one seen again)", async () => {
    const { tags, recorded, cleared, calls } = fakeTags(
      [A[0]!.id, A[1]!.id],
      2,
    );
    await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "TAXON:CORAL",
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(recorded, []);
    assert.deepEqual(cleared, [[A[0]!.id, A[1]!.id]]);
  });

  it("a picture whose thumbnail is not there yet (a fresh upload) but whose details are is NOT written as missing: its tag finds it", async () => {
    const { tags, recorded } = fakeTags([A[0]!.id], 1);
    const fresh = Object.assign(new ImmichStubClient(), {
      thumbnail: () =>
        Promise.reject(new ImmichApiError("not_found", "no preview yet")),
    }) as ImmichClient;
    const service = new MediatarService(fresh, tags);
    await assert.rejects(
      service.thumbnail(A[0]!.id, "thumbnail"),
      (e: Error) => e instanceof NotFoundException,
      "the answer stays a 404",
    );
    assert.deepEqual(recorded, [], "no preview is not no picture");
    const r = await service.search({ tag: "TAXON:CORAL" });
    assert.deepEqual(
      r.items.map((a) => a.id),
      [A[0]!.id],
    );
    assert.equal(r.total, 1);
  });
});
