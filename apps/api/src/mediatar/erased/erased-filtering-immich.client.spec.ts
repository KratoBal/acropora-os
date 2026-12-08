import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  MediaLibraryAsset,
  MediaLibrarySearchResult,
} from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import type { ImmichClient } from "../immich.client.js";
import { ErasedFilteringImmichClient } from "./erased-filtering-immich.client.js";
import { MediaErasedRegistry } from "./media-erased.registry.js";

/*
  THE ERASED-PICTURE GATE IN FRONT OF THE LIBRARY (os-mediatar-eltunt-kepek PR 3a). What turns this red: an erased picture's details,
  thumbnail, original or albums reaching the library, or a share link naming it being made; an erased picture left in a library search,
  or the search's count not following; a picture not erased refused; the set read from the database on every call, or not again after
  a request (`forget`).
*/
const ERASED = "00000000-0000-4000-8000-0000000000e1";
const KEPT = "00000000-0000-4000-8000-0000000000a1";

class FixedRegistry extends MediaErasedRegistry {
  reads = 0;
  constructor(private readonly set: string[]) {
    super();
  }
  protected override async read(): Promise<ReadonlySet<string>> {
    this.reads++;
    await new Promise((resolve) => setTimeout(resolve, 2));
    return new Set(this.set);
  }
}

function build(erased: string[] = [ERASED]) {
  const asked: string[] = [];
  const page: MediaLibrarySearchResult = {
    items: [{ id: KEPT }, { id: ERASED }] as MediaLibraryAsset[],
    total: 10,
    totalIsExact: false,
    page: 1,
    nextPage: 2,
  };
  const inner = new Proxy(
    {},
    {
      get:
        (_t, name) =>
        async (...args: unknown[]) => {
          asked.push(`${String(name)} ${JSON.stringify(args[0] ?? "")}`);
          if (name === "search") return page;
          if (name === "searchByPath")
            return {
              ...page,
              items: page.items.map((asset) => ({
                asset,
                originalPath: `/p/${asset.id}`,
                libraryId: null,
              })),
            };
          if (name === "albumsOfAsset") return ["album-1"];
          return { ok: true };
        },
    },
  ) as unknown as ImmichClient;
  const registry = new FixedRegistry(erased);
  return {
    client: new ErasedFilteringImmichClient(inner, registry),
    asked,
    registry,
  };
}

const notFound = (e: unknown) =>
  e instanceof ImmichApiError && e.code === "not_found";

describe("the erased-picture gate in front of the library", () => {
  it("an erased picture's details, thumbnail and original answer not_found, and the library is not asked", async () => {
    const { client, asked } = build();
    await assert.rejects(client.asset(ERASED), notFound);
    await assert.rejects(client.thumbnail(ERASED, "preview"), notFound);
    await assert.rejects(client.original(ERASED), notFound);
    assert.deepEqual(asked, []);
  });

  it("a picture not erased goes through to the library", async () => {
    const { client, asked } = build();
    await client.asset(KEPT);
    await client.thumbnail(KEPT, "thumbnail");
    await client.original(KEPT);
    assert.equal(asked.length, 3);
  });

  it("a library search leaves an erased picture out, and its count with it", async () => {
    const { client } = build();
    const r = await client.search({ text: "x" });
    assert.deepEqual(
      r.items.map((a) => a.id),
      [KEPT],
    );
    assert.deepEqual([r.total, r.nextPage], [9, 2]);
    const none = await build([]).client.search({ text: "x" });
    assert.deepEqual([none.items.length, none.total], [2, 10]);
  });

  it("an erased picture is in no album (the tagging's gate refuses it), without asking the library", async () => {
    const { client, asked } = build();
    assert.deepEqual(await client.albumsOfAsset(ERASED), []);
    assert.deepEqual(await client.albumsOfAsset(KEPT), ["album-1"]);
    assert.equal(asked.length, 1);
  });

  it("a share link naming an erased picture is not made; an album link and a link of other pictures are", async () => {
    const { client, asked } = build();
    await assert.rejects(
      client.createSharedLink({
        assetIds: [KEPT, ERASED],
        expiresAt: "2027-01-01T00:00:00.000Z",
      }),
      notFound,
    );
    assert.deepEqual(asked, []);
    await client.createSharedLink({
      assetIds: [KEPT],
      expiresAt: "2027-01-01T00:00:00.000Z",
    });
    await client.createSharedLink({
      albumId: "a",
      expiresAt: "2027-01-01T00:00:00.000Z",
    });
    assert.equal(asked.length, 2);
  });

  it("the video projects' path search leaves an erased picture out, and its count with it; an erased picture's source is not_found unasked", async () => {
    const { client, asked } = build();
    const result = await client.searchByPath("/2026/x/08_render/", 1, 2);
    assert.deepEqual(
      result.items.map((item) => item.asset.id),
      [KEPT],
    );
    assert.equal(result.total, 9);
    await assert.rejects(client.assetSource(ERASED), notFound);
    await client.assetSource(KEPT);
    assert.deepEqual(
      asked.map((a) => a.split(" ")[0]),
      ["searchByPath", "assetSource"],
    );
  });

  it("the rest goes through as it is", async () => {
    const { client, asked } = build();
    await client.status();
    await client.albums();
    await client.album("a");
    await client.deleteSharedLink("l");
    assert.deepEqual(
      asked.map((a) => a.split(" ")[0]),
      ["status", "albums", "album", "deleteSharedLink"],
    );
  });
});

describe("the erased set", () => {
  it("is read once for many questions, shared by questions at the same moment, and read again after forget()", async () => {
    const { client, registry } = build();
    await Promise.all([
      client.asset(KEPT),
      client.asset(KEPT),
      client.thumbnail(KEPT, "thumbnail"),
    ]);
    await client.search({});
    assert.equal(registry.reads, 1);
    registry.forget();
    await client.asset(KEPT);
    assert.equal(registry.reads, 2);
  });
});
