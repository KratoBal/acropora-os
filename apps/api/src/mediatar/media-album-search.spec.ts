import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NotFoundException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { MediaLibrarySearchQuery } from "@acropora/types";

import {
  ImmichStubClient,
  stubAlbumAssetIds,
  stubAlbums,
} from "./immich-stub.client.js";
import { MediatarSearchQueryDto } from "./mediatar.dto.js";
import { MediatarService } from "./mediatar.service.js";
import type { MediaTagService } from "./tags/media-tag.service.js";

/*
  THE ALBUM FILTER OF THE MEDIATAR SEARCH (task os-mediatar-album-szuro). What turns this red: the album id not reaching the library as
  `albumIds`; a search inside an album returning a picture that is not in it, or missing one that is; the album narrowing nothing when it
  is combined with another filter; an invented album whose members do not match its count; a malformed album id passing the DTO.
*/
const [FIRST, SECOND, EMPTY] = stubAlbums();
const NO_TAGS = {} as unknown as MediaTagService;

describe("the stub's albums hold what their counts say", () => {
  it("the first twelve and the next seven pictures, none in the third, and no picture in two albums", () => {
    const first = stubAlbumAssetIds(FIRST!.id);
    const second = stubAlbumAssetIds(SECOND!.id);
    assert.deepEqual(
      [first.length, second.length, stubAlbumAssetIds(EMPTY!.id).length],
      [FIRST!.assetCount, SECOND!.assetCount, EMPTY!.assetCount],
    );
    assert.equal(
      new Set([...first, ...second]).size,
      first.length + second.length,
    );
    assert.deepEqual(
      stubAlbumAssetIds("00000000-0000-4000-9000-0000000fffff"),
      [],
    );
  });
});

describe("a search narrowed to an album", () => {
  const search = (query: Parameters<MediatarService["search"]>[0]) =>
    new MediatarService(new ImmichStubClient(), NO_TAGS).search(query);

  it("returns exactly the album's pictures, whatever the page size allows", async () => {
    const r = await search({ albumId: FIRST!.id, size: 200 });
    assert.deepEqual(
      r.items.map((a) => a.id).sort(),
      [...stubAlbumAssetIds(FIRST!.id)].sort(),
    );
    assert.equal(r.total, FIRST!.assetCount);
    assert.equal(r.totalIsExact, true);
  });

  it("pages inside the album, an empty album is an empty page, and an album the library does not have is a 404 album_not_found (as the live library answers), not an empty page", async () => {
    const page1 = await search({ albumId: FIRST!.id, size: 5 });
    const page3 = await search({ albumId: FIRST!.id, size: 5, page: 3 });
    assert.deepEqual([page1.items.length, page1.nextPage], [5, 2]);
    assert.deepEqual([page3.items.length, page3.nextPage], [2, null]);
    assert.equal((await search({ albumId: EMPTY!.id })).items.length, 0);
    await assert.rejects(
      search({ albumId: "00000000-0000-4000-9000-0000000fffff" }),
      (e: NotFoundException) =>
        e instanceof NotFoundException &&
        (e.getResponse() as { code: string }).code === "album_not_found",
    );
  });

  it("combines with the other filters: the type narrows inside the album, not beside it", async () => {
    const all = await search({ albumId: FIRST!.id, size: 200 });
    const videos = await search({
      albumId: FIRST!.id,
      type: "VIDEO",
      size: 200,
    });
    assert.ok(
      videos.items.length > 0 && videos.items.length < all.items.length,
    );
    assert.ok(videos.items.every((a) => a.type === "VIDEO"));
    const members = new Set(stubAlbumAssetIds(FIRST!.id));
    assert.ok(videos.items.every((a) => members.has(a.id)));
  });

  it("goes to the library as albumIds, and the request's own fields do not leak into the query", async () => {
    let seen: MediaLibrarySearchQuery | null = null;
    const client = new (class extends ImmichStubClient {
      search(query: MediaLibrarySearchQuery) {
        seen = query;
        return super.search(query);
      }
    })();
    await new MediatarService(client, NO_TAGS).search({
      albumId: SECOND!.id,
      city: "Szeged",
      size: 10,
    });
    assert.deepEqual(seen, {
      albumIds: [SECOND!.id],
      city: "Szeged",
      size: 10,
    });
    await new MediatarService(client, NO_TAGS).search({ size: 10 });
    assert.deepEqual(seen, { size: 10 });
  });
});

describe("MediatarSearchQueryDto: the album parameter", () => {
  const props = async (q: Record<string, unknown>) =>
    (await validate(plainToInstance(MediatarSearchQueryDto, q))).map(
      (e) => e.property,
    );

  it("accepts a UUID and rejects anything else before it reaches the library", async () => {
    assert.deepEqual(await props({ albumId: FIRST!.id }), []);
    assert.deepEqual(await props({}), []);
    for (const bad of ["abc", "", "1", "not-a-uuid-at-all", "X".repeat(60)])
      assert.deepEqual(await props({ albumId: bad }), ["albumId"], bad);
  });
});
