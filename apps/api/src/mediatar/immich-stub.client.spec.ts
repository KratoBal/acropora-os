import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ImmichApiError } from "./immich-api.error.js";
import {
  ImmichStubClient,
  stubAlbumAssetIds,
  stubAlbums,
  stubAssets,
  stubOriginalJpeg,
} from "./immich-stub.client.js";

const stub = new ImmichStubClient();

describe("the test double answers like the real client does", () => {
  it("says it is the stub, reachable, with a version that cannot be mistaken for a real one", async () => {
    assert.deepEqual(await stub.status(), {
      ok: true,
      version: "0.0.0-stub",
      errorCode: null,
      mode: "stub",
      smartSearch: false,
    });
  });

  it("holds sixty invented assets with distinct UUID ids and no real name or place", () => {
    const all = stubAssets();
    assert.equal(all.length, 60);
    assert.equal(new Set(all.map((a) => a.id)).size, 60);
    assert.ok(
      all.every((a) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/.test(
          a.id,
        ),
      ),
    );
    assert.ok(all.every((a) => a.description?.startsWith("Demo:")));
  });

  it("pages newest first, with the count known so far (exact only on the last page) and the next page number", async () => {
    const first = await stub.search({ size: 25 });
    assert.deepEqual(
      [
        first.items.length,
        first.total,
        first.totalIsExact,
        first.page,
        first.nextPage,
      ],
      [25, 25, false, 1, 2],
    );
    const last = await stub.search({ size: 25, page: 3 });
    assert.deepEqual(
      [last.items.length, last.total, last.totalIsExact, last.nextPage],
      [10, 60, true, null],
    );
    const past = await stub.search({ size: 25, page: 9 });
    assert.deepEqual(
      [past.items.length, past.total, past.totalIsExact],
      [0, 0, true],
    );
    const dates = first.items.map((a) => a.takenAt);
    assert.deepEqual([...dates].sort().reverse(), dates);
    const seen = new Set<string>();
    for (const p of [1, 2, 3])
      for (const a of (await stub.search({ size: 25, page: p })).items)
        seen.add(a.id);
    assert.equal(seen.size, 60);
  });

  it("filters by type, city, country, text, file name and date range together", async () => {
    const videos = await stub.search({ type: "VIDEO", size: 200 });
    assert.ok(
      videos.items.length > 0 && videos.items.every((a) => a.type === "VIDEO"),
    );
    const szeged = await stub.search({ city: "Szeged", size: 200 });
    assert.ok(
      szeged.items.length > 0 && szeged.items.every((a) => a.city === "Szeged"),
    );
    const zoa = await stub.search({ text: "zoanthus", size: 200 });
    assert.ok(
      zoa.items.length > 0 &&
        zoa.items.every((a) => /zoanthus/i.test(a.fileName + a.description)),
    );
    const byName = await stub.search({ fileName: "euphyllia_00", size: 200 });
    assert.ok(
      byName.items.every((a) =>
        a.fileName.toLowerCase().includes("euphyllia_00"),
      ),
    );
    const june = await stub.search({
      takenAfter: "2026-06-01",
      takenBefore: "2026-06-30T23:59:59",
      size: 200,
    });
    assert.ok(
      june.items.length > 0 &&
        june.items.every((a) => a.takenAt.startsWith("2026-06")),
    );
    const none = await stub.search({ text: "no such thing" });
    assert.deepEqual(
      [none.items.length, none.total, none.totalIsExact, none.nextPage],
      [0, 0, true, null],
    );
  });

  it("refuses a bad page, size or date the way the real client does (INVALID_QUERY)", () => {
    for (const q of [
      { page: 0 },
      { size: 0 },
      { size: 201 },
      { takenAfter: "soon" },
    ])
      assert.throws(
        () => stub.search(q),
        (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
        JSON.stringify(q),
      );
  });

  it("draws a thumbnail and a preview as an SVG with nothing of a real picture, and an unknown id is not_found", async () => {
    const first = stubAssets().find((a) => a.type === "IMAGE")!;
    const t = await stub.thumbnail(first.id, "thumbnail");
    const p = await stub.thumbnail(first.id, "preview");
    assert.equal(t.contentType, "image/svg+xml");
    assert.match(t.bytes.toString("utf8"), /^<svg [^>]*width="250"/);
    assert.match(p.bytes.toString("utf8"), /width="1024"/);
    assert.match(t.bytes.toString("utf8"), /DEMO FOTO \d+/);
    assert.ok(!/<script|onload|href=/i.test(t.bytes.toString("utf8")));
    await assert.rejects(
      stub.thumbnail("00000000-0000-4000-8000-0000000fffff", "thumbnail"),
      (e: Error) => e instanceof ImmichApiError && e.code === "not_found",
    );
  });

  it("gives one asset's details, and an unknown id is not_found like a deleted asset", async () => {
    const first = stubAssets()[0]!;
    assert.deepEqual(await stub.asset(first.id), first);
    await assert.rejects(
      stub.asset("00000000-0000-4000-8000-0000000fffff"),
      (e: Error) => e instanceof ImmichApiError && e.code === "not_found",
    );
  });

  it("makes and removes share links like the real client: a key that makes an address, a picture it does not have is refused, an unknown link is not_found", async () => {
    const link = await stub.createSharedLink({
      assetIds: [stubAssets()[0]!.id],
      expiresAt: "2026-12-14T10:00:00.000Z",
    });
    assert.match(link.id, /^[0-9a-f-]{36}$/);
    assert.match(link.key, /^[A-Za-z0-9_-]{8,}$/);
    assert.equal(stub.sharedLinks.size, 1);
    await stub.deleteSharedLink(link.id);
    assert.equal(stub.sharedLinks.size, 0);
    await assert.rejects(
      stub.deleteSharedLink(link.id),
      (e: Error) => e instanceof ImmichApiError && e.code === "not_found",
    );
    await assert.rejects(
      stub.createSharedLink({
        assetIds: ["00000000-0000-4000-8000-0000000fffff"],
        expiresAt: "2026-12-14T10:00:00.000Z",
      }),
      (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
    );
  });

  it("lists three invented albums, reads one by id (not_found for an unknown one), and makes an album link only for an album it has", async () => {
    const albums = await stub.albums();
    assert.equal(albums.length, 3);
    assert.ok(albums.every((a) => a.name.startsWith("Bemutató")));
    assert.deepEqual(await stub.album(albums[0]!.id), stubAlbums()[0]);
    await assert.rejects(
      stub.album("00000000-0000-4000-9000-0000000fffff"),
      (e: Error) => e instanceof ImmichApiError && e.code === "not_found",
    );
    const link = await stub.createSharedLink({
      albumId: albums[0]!.id,
      expiresAt: "2026-12-14T10:00:00.000Z",
    });
    assert.match(link.key, /^[A-Za-z0-9_-]{8,}$/);
    await assert.rejects(
      stub.createSharedLink({
        albumId: "00000000-0000-4000-9000-0000000fffff",
        expiresAt: "2026-12-14T10:00:00.000Z",
      }),
      (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
    );
  });
});

describe("ImmichStubClient.albumsOfAsset (os-mediatar-cimkezes-arc-szuro)", () => {
  it("names the album its member list says, for every member; an id in no album, or not in the library, is in none", async () => {
    for (const album of stubAlbums())
      for (const assetId of stubAlbumAssetIds(album.id))
        assert.deepEqual(await stub.albumsOfAsset(assetId), [album.id]);
    const inNone = stubAssets().find(
      (a) =>
        !stubAlbums().some((al) => stubAlbumAssetIds(al.id).includes(a.id)),
    );
    if (inNone) assert.deepEqual(await stub.albumsOfAsset(inNone.id), []);
    assert.deepEqual(
      await stub.albumsOfAsset("00000000-0000-4000-8000-0000000fffff"),
      [],
    );
  });
});

describe("ImmichStubClient.original (card 39bb3232)", () => {
  it("the invented original of a photo is a JPEG that carries a GPS position, a device and an author (so the cleaning has something to take out); a video and an unknown id are not_found", async () => {
    const photo = stubAssets().find((a) => a.type === "IMAGE")!;
    const video = stubAssets().find((a) => a.type === "VIDEO")!;
    const original = await stub.original(photo.id);
    assert.equal(original.contentType, "image/jpeg");
    assert.deepEqual([...original.bytes.subarray(0, 2)], [0xff, 0xd8]);
    for (const text of ["StubCam", "Stub Author"])
      assert.ok(original.bytes.includes(text), text);
    assert.ok(original.bytes.equals(stubOriginalJpeg()));
    for (const id of [video.id, "00000000-0000-4000-8000-0000000fffff"])
      await assert.rejects(
        stub.original(id),
        (e: Error) => e instanceof ImmichApiError && e.code === "not_found",
      );
  });
});
