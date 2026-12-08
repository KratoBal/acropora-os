import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException } from "@nestjs/common";
import type {
  MediaLibraryAsset,
  MediaLibrarySearchQuery,
  MediaLibrarySearchResult,
  MediaLibrarySort,
  MediaTagExpression,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import type { ImmichClient } from "./immich.client.js";
import { MediatarService, NAME_SORT_CAP } from "./mediatar.service.js";
import type { MediaTagService } from "./tags/media-tag.service.js";

/**
 * THE SEARCH WITH SEVERAL TAGS, AN ORDER AND THE PLACE SWITCH (card 5fe0bd74). The library and the tag table are fakes that record
 * what they were asked; the order of the tag table itself is measured on the database (media-tag-expression.integration.spec.ts).
 */
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const asset = (n: number, fileName = `P_${n}.jpg`): MediaLibraryAsset => ({
  id: id(n),
  type: "IMAGE",
  fileName,
  mimeType: "image/jpeg",
  takenAt: `2026-0${(n % 9) + 1}-01T10:00:00.000`,
  width: 10,
  height: 10,
  durationMs: null,
  fileSizeBytes: 100,
  city: "Szeged",
  country: "Magyarország",
  description: "a polcon",
  isFavorite: false,
  isOffline: false,
});

function fakeLibrary(pictures: MediaLibraryAsset[], gone: string[] = []) {
  const searches: MediaLibrarySearchQuery[] = [];
  const asked: string[] = [];
  const client = {
    search: async (
      query: MediaLibrarySearchQuery,
    ): Promise<MediaLibrarySearchResult> => {
      searches.push(query);
      const page = query.page ?? 1;
      const size = query.size ?? 50;
      const items = pictures.slice((page - 1) * size, page * size);
      const more = page * size < pictures.length;
      return {
        items,
        total: (page - 1) * size + items.length,
        totalIsExact: !more,
        page,
        nextPage: more ? page + 1 : null,
      };
    },
    asset: async (assetId: string) => {
      asked.push(assetId);
      if (gone.includes(assetId)) throw new ImmichApiError("not_found", "gone");
      const found = pictures.find((p) => p.id === assetId);
      if (!found) throw new ImmichApiError("not_found", "gone");
      return found;
    },
  } as unknown as ImmichClient;
  return { client, searches, asked };
}

function fakeTags(
  ids: string[],
  missing: string[] = [],
  facts: {
    stale?: string[];
    held?: Map<
      string,
      { assetId: string; fileName: string | null; takenAt: Date | null }
    >;
    factsOfFails?: boolean;
  } = {},
) {
  const matching: {
    expression: MediaTagExpression;
    page: number;
    size: number;
    sort?: MediaLibrarySort;
  }[] = [];
  const saved: unknown[] = [];
  const recorded: string[] = [];
  const staleAsked: { limit: number; olderThanMs: number }[] = [];
  const touched: string[] = [];
  const tags = {
    assetIdsMatching: async (
      expression: MediaTagExpression,
      {
        page,
        size,
        sort,
      }: { page: number; size: number; sort?: MediaLibrarySort },
    ) => {
      matching.push({ expression, page, size, ...(sort ? { sort } : {}) });
      return { ids, total: ids.length };
    },
    assetIdsWithoutFacts: async () => missing,
    assetIdsWithStaleFacts: async (
      _expression: unknown,
      limit: number,
      olderThanMs: number,
    ) => {
      staleAsked.push({ limit, olderThanMs });
      return facts.stale ?? [];
    },
    factsOf: async () => {
      if (facts.factsOfFails) throw new Error("database down");
      return facts.held ?? new Map();
    },
    touchFacts: async (assetIds: readonly string[]) => {
      touched.push(...assetIds);
    },
    saveFacts: async (facts: unknown[]) => {
      saved.push(...facts);
    },
    recordMissing: async (assetIds: readonly string[]) => {
      recorded.push(...assetIds);
    },
    clearMissing: async () => {},
  } as unknown as MediaTagService;
  return { tags, matching, saved, recorded, staleAsked, touched };
}

const refused = (code: string) => (error: unknown) =>
  error instanceof BadRequestException &&
  JSON.stringify(error.getResponse()).includes(code);

describe("several tags", () => {
  it("tags with match go to the tag table as one expression; match defaults to all; one tag is a one-term expression", async () => {
    const library = fakeLibrary([asset(1)]);
    const { tags, matching } = fakeTags([id(1)]);
    const service = new MediatarService(library.client, tags);
    await service.search({
      tags: "TAXON:ACROPORA,SCENE:AKVARIUM",
      match: "any",
    });
    await service.search({ tags: "TAXON:ACROPORA,SCENE:AKVARIUM" });
    await service.search({ tag: "TAXON:ACROPORA" });
    assert.deepEqual(
      matching.map((m) => m.expression),
      [
        {
          match: "any",
          terms: [
            { kind: "TAXON", key: "ACROPORA" },
            { kind: "SCENE", key: "AKVARIUM" },
          ],
        },
        {
          match: "all",
          terms: [
            { kind: "TAXON", key: "ACROPORA" },
            { kind: "SCENE", key: "AKVARIUM" },
          ],
        },
        { match: "all", terms: [{ kind: "TAXON", key: "ACROPORA" }] },
      ],
    );
  });

  it("refuses tag and tags together, match without tags, and a malformed list (400, the tag table not asked)", async () => {
    const { tags, matching } = fakeTags([]);
    const service = new MediatarService(fakeLibrary([]).client, tags);
    await assert.rejects(
      service.search({ tag: "TAXON:ACROPORA", tags: "SCENE:AKVARIUM" }),
      refused("invalid_query"),
    );
    await assert.rejects(
      service.search({ match: "any" }),
      refused("invalid_query"),
    );
    await assert.rejects(
      service.search({ tags: "COLOR:RED" }),
      refused("invalid_query"),
    );
    assert.equal(matching.length, 0);
  });
});

describe("the order", () => {
  it("the library search: newest asks the library newest first, oldest oldest first, none leaves the library's own", async () => {
    const library = fakeLibrary([asset(1)]);
    const service = new MediatarService(library.client, fakeTags([]).tags);
    await service.search({ sort: "newest" });
    await service.search({ sort: "oldest" });
    await service.search({});
    assert.deepEqual(
      library.searches.map((q) => q.order),
      ["desc", "asc", undefined],
    );
  });

  it("by name: the whole filtered result read once (200 a call), ordered by the shared key, paged here, and the next page from memory", async () => {
    const names = Array.from({ length: 450 }, (_, i) =>
      asset(i + 1, `IMG_${450 - i}.jpg`),
    );
    const library = fakeLibrary(names);
    const service = new MediatarService(library.client, fakeTags([]).tags);
    const first = await service.search({
      sort: "name",
      albumId: id(9999),
      size: 50,
    });
    assert.deepEqual(
      first.items.slice(0, 3).map((a) => a.fileName),
      ["IMG_1.jpg", "IMG_2.jpg", "IMG_3.jpg"],
    );
    assert.deepEqual(
      [first.total, first.totalIsExact, first.nextPage],
      [450, true, 2],
    );
    assert.deepEqual(
      library.searches.map((q) => [q.page, q.size, q.albumIds?.[0], q.order]),
      [
        [1, 200, id(9999), undefined],
        [2, 200, id(9999), undefined],
        [3, 200, id(9999), undefined],
      ],
    );
    const second = await service.search({
      sort: "name",
      albumId: id(9999),
      size: 50,
      page: 2,
    });
    assert.equal(second.items[0]!.fileName, "IMG_51.jpg");
    assert.equal(
      library.searches.length,
      3,
      "the second page is not read again",
    );
  });

  it(`by name past ${NAME_SORT_CAP} pictures: 400 too_many_to_sort, saying to narrow it`, async () => {
    const many = Array.from({ length: NAME_SORT_CAP + 1 }, (_, i) =>
      asset(i + 1),
    );
    const service = new MediatarService(
      fakeLibrary(many).client,
      fakeTags([]).tags,
    );
    await assert.rejects(
      service.search({ sort: "name" }),
      refused("too_many_to_sort"),
    );
  });

  it("an ordered tag search first reads the pictures without facts from the library and keeps them (a gone one with nothing)", async () => {
    const library = fakeLibrary(
      [asset(1, "B.jpg"), asset(2, "A.jpg")],
      [id(3)],
    );
    const { tags, matching, saved, recorded } = fakeTags(
      [id(2), id(1)],
      [id(1), id(3)],
    );
    const result = await new MediatarService(library.client, tags).search({
      tags: "SCENE:AKVARIUM",
      sort: "name",
    });
    assert.deepEqual(saved, [
      {
        assetId: id(1),
        fileName: "B.jpg",
        takenAt: new Date("2026-02-01T10:00:00.000"),
      },
      { assetId: id(3), fileName: null, takenAt: null },
      // the shown page's other picture (its facts were not in this fill): kept from what the page just read
      {
        assetId: id(2),
        fileName: "A.jpg",
        takenAt: new Date("2026-03-01T10:00:00.000"),
      },
    ]);
    assert.deepEqual(
      recorded,
      [id(3)],
      "the gone one is written as missing too",
    );
    assert.equal(matching[0]!.sort, "name");
    assert.deepEqual(
      result.items.map((a) => a.fileName),
      ["A.jpg", "B.jpg"],
      "in the tag table's order",
    );
  });

  it("the facts older than 30 days are read again, at most 50 of them, besides the missing ones: a renamed picture gets its new name, one the library lost gets nothing and is written as missing", async () => {
    const library = fakeLibrary(
      [asset(1, "Uj.jpg"), asset(2, "A.jpg")],
      [id(3)],
    );
    const { tags, saved, recorded, staleAsked } = fakeTags(
      [id(2), id(1)],
      [id(2)],
      { stale: [id(1), id(3)] },
    );
    await new MediatarService(library.client, tags).search({
      tags: "SCENE:AKVARIUM",
      sort: "name",
    });
    assert.deepEqual(staleAsked, [
      { limit: 50, olderThanMs: 30 * 24 * 60 * 60 * 1000 },
    ]);
    assert.deepEqual(
      saved.map((f) => (f as { assetId: string }).assetId).sort(),
      [id(1), id(2), id(3)].sort(),
    );
    assert.equal(
      (
        saved.find((f) => (f as { assetId: string }).assetId === id(1)) as {
          fileName: string;
        }
      ).fileName,
      "Uj.jpg",
    );
    assert.deepEqual(
      saved.find((f) => (f as { assetId: string }).assetId === id(3)),
      { assetId: id(3), fileName: null, takenAt: null },
    );
    assert.deepEqual(recorded, [id(3)]);
  });

  it("two ordered searches that need the same picture at the same moment ask the library ONCE for it (single-flight): the facts of each picture are read once, not twice", async () => {
    const library = fakeLibrary([asset(1, "B.jpg"), asset(2, "A.jpg")]);
    // every read is held until both searches have asked
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = library.client.asset.bind(library.client);
    (library.client as { asset: typeof slow }).asset = async (
      assetId: string,
    ) => {
      await held;
      return slow(assetId);
    };
    const { tags, saved } = fakeTags([id(2), id(1)], [id(1), id(2)]);
    const service = new MediatarService(library.client, tags);
    const first = service.search({ tags: "SCENE:AKVARIUM", sort: "name" });
    const second = service.search({ tags: "SCENE:AKVARIUM", sort: "name" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    release();
    await Promise.all([first, second]);
    // two pictures: one fact read each. The pictures of the two pages are read after (the page lookup: 2 pictures x 2 searches)
    const forFacts = library.asked.length - 2 * 2;
    assert.equal(forFacts, 2, "one fact read per picture, not one per search");
    // and the facts were written once: the fill of the call that started the read
    assert.deepEqual(
      saved.map((f) => (f as { assetId: string }).assetId).sort(),
      [id(1), id(2)].sort(),
    );
  });

  it("a failed read is the search's failure for every search that waited on it, and the next search asks the library again", async () => {
    const library = fakeLibrary([asset(1)]);
    let calls = 0;
    (library.client as { asset: (id: string) => Promise<unknown> }).asset =
      async () => {
        calls += 1;
        throw new ImmichApiError("unreachable", "down");
      };
    const { tags } = fakeTags([id(1)], [id(1)]);
    const service = new MediatarService(library.client, tags);
    await assert.rejects(
      service.search({ tags: "SCENE:AKVARIUM", sort: "name" }),
    );
    const afterFirst = calls;
    await assert.rejects(
      service.search({ tags: "SCENE:AKVARIUM", sort: "name" }),
    );
    assert.ok(calls > afterFirst, "the failed read is not remembered");
  });

  it("a page that is shown writes its pictures' facts from what the library just said: unknown ones saved, a changed name corrected, an unchanged one only touched; a failure there is not the search's", async () => {
    const library = fakeLibrary([
      asset(1, "Nincs.jpg"),
      asset(2, "Uj-nev.jpg"),
      asset(3, "Valtozatlan.jpg"),
    ]);
    const held = new Map([
      [
        id(2),
        {
          assetId: id(2),
          fileName: "Regi-nev.jpg",
          takenAt: new Date(asset(2).takenAt),
        },
      ],
      [
        id(3),
        {
          assetId: id(3),
          fileName: "Valtozatlan.jpg",
          takenAt: new Date(asset(3).takenAt),
        },
      ],
    ]);
    const { tags, saved, touched } = fakeTags([id(1), id(2), id(3)], [], {
      held,
    });
    await new MediatarService(library.client, tags).search({
      tags: "SCENE:AKVARIUM",
    });
    assert.deepEqual(
      saved.map((f) => [
        (f as { assetId: string }).assetId,
        (f as { fileName: string }).fileName,
      ]),
      [
        [id(1), "Nincs.jpg"],
        [id(2), "Uj-nev.jpg"],
      ],
    );
    assert.deepEqual(touched, [id(3)]);
    // the database cannot be read: the page is still answered
    const broken = fakeTags([id(1)], [], { factsOfFails: true });
    const result = await new MediatarService(
      library.client,
      broken.tags,
    ).search({ tags: "SCENE:AKVARIUM" });
    assert.equal(result.items.length, 1);
  });

  it("a tag search without an order reads no facts", async () => {
    const library = fakeLibrary([asset(1)]);
    const { tags, saved, staleAsked } = fakeTags([id(1)], [id(1)]);
    await new MediatarService(library.client, tags).search({
      tags: "SCENE:AKVARIUM",
    });
    // no fact reading for the order: the library is asked for the page's picture only, and what the page saw is kept (no second read for it)
    assert.deepEqual(
      library.asked,
      [id(1)],
      "only the page's picture, not a fact reading",
    );
    assert.deepEqual(
      saved.map((f) => (f as { assetId: string }).assetId),
      [id(1)],
    );
    assert.deepEqual(staleAsked, [], "no refresh without an order");
  });
});

describe("the place switch", () => {
  it("place off: the server leaves out the city, the country and the description; on: they stay", async () => {
    const service = new MediatarService(
      fakeLibrary([asset(1)]).client,
      fakeTags([id(1)]).tags,
    );
    const [off] = (await service.search({}, { place: false })).items;
    assert.deepEqual(
      [off!.city, off!.country, off!.description],
      [null, null, null],
    );
    const [tagged] = (
      await service.search({ tag: "SCENE:AKVARIUM" }, { place: false })
    ).items;
    assert.deepEqual(
      [tagged!.city, tagged!.country, tagged!.description],
      [null, null, null],
    );
    const [on] = (await service.search({}, { place: true })).items;
    assert.deepEqual(
      [on!.city, on!.country, on!.description],
      ["Szeged", "Magyarország", "a polcon"],
    );
  });
});
