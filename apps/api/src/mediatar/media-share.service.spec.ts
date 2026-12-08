import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";

import { ImmichApiError } from "./immich-api.error.js";
import {
  ImmichStubClient,
  stubAlbums,
  stubAssets,
} from "./immich-stub.client.js";
import type { ImmichClient } from "./immich.client.js";
import {
  MediaShareRepository,
  type MediaShareRow,
} from "./media-share.repository.js";
import { MediaShareService } from "./media-share.service.js";

/** THE SHARE LINKS (os-mediatar-menu; acrobot 68170): the rules the OS keeps whatever the form sends. */
const A = stubAssets()[0]!.id;
const B = stubAssets()[1]!.id;
const GONE = "00000000-0000-4000-8000-0000000fffff";
const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const BASE = "https://fotok.example.hu";

/** The two tables as lists in memory, with the log rows written together with the link row (the real repository does it in one transaction). */
class FakeShares extends MediaShareRepository {
  rows: MediaShareRow[] = [];
  events: Array<{
    linkId: string;
    kind: "CREATED" | "REVOKED";
    actorId: string;
    assetIds: string[];
    collectionName?: string | null;
  }> = [];
  failCreate = false;
  override create(input: Parameters<MediaShareRepository["create"]>[0]) {
    if (this.failCreate) return Promise.reject(new Error("database down"));
    const row: MediaShareRow = {
      id: `s${this.rows.length + 1}`,
      immichLinkId: input.immichLinkId,
      immichKey: input.immichKey,
      assetIds: input.assetIds,
      albumId: input.albumId,
      albumName: input.albumName,
      collectionId: input.collectionId ?? null,
      collectionName: input.collectionName ?? null,
      liveAlbumAcknowledged: input.liveAlbumAcknowledged,
      expiresAt: input.expiresAt,
      allowDownload: input.allowDownload,
      hasPassword: input.hasPassword,
      description: input.description,
      createdAt: new Date(T0),
      createdByName: "Teszt Elek",
      revokedAt: null,
      revokedByName: null,
    };
    this.rows.push(row);
    this.events.push({
      linkId: row.id,
      kind: "CREATED",
      actorId: input.createdById,
      assetIds: input.assetIds,
      ...(input.collectionName ? { collectionName: input.collectionName } : {}),
    });
    return Promise.resolve(row);
  }
  override find(id: string) {
    return Promise.resolve(this.rows.find((r) => r.id === id) ?? null);
  }
  override list(filter: { assetId?: string; kind?: "ASSETS" | "ALBUM" } = {}) {
    return Promise.resolve(
      this.rows.filter(
        (r) =>
          (!filter.assetId || r.assetIds.includes(filter.assetId)) &&
          (filter.kind !== "ALBUM" || r.albumId !== null) &&
          (filter.kind !== "ASSETS" || r.albumId === null),
      ),
    );
  }
  override markRevoked(id: string, actorId: string) {
    const row = this.rows.find((r) => r.id === id)!;
    if (!row.revokedAt) {
      row.revokedAt = new Date(T0 + DAY);
      row.revokedByName = "Revoker";
      this.events.push({
        linkId: id,
        kind: "REVOKED",
        actorId,
        assetIds: row.assetIds,
      });
    }
    return Promise.resolve(row);
  }
}

class TestService extends MediaShareService {
  clock = T0;
  protected override now() {
    return this.clock;
  }
}

const make = (opts: { base?: string | null; client?: ImmichClient } = {}) => {
  const repo = new FakeShares();
  const client = (opts.client ?? new ImmichStubClient()) as ImmichStubClient;
  const base = opts.base === undefined ? BASE : opts.base;
  return { repo, client, service: new TestService(repo, client, base) };
};
const input = (over: Record<string, unknown> = {}) => ({
  assetIds: [A],
  ...over,
});

describe("MediaShareService.create: the rules the OS keeps", () => {
  it("makes a link for pictures the library has: 7 days by default, the library call carries no download field, the address from the public base and the library's key, and a CREATED log row", async () => {
    const { service, repo, client } = make();
    const view = await service.create(input({ assetIds: [A, B, A] }), "u1");
    assert.equal(client.sharedLinks.size, 1);
    const request = [...client.sharedLinks.values()][0]!;
    assert.deepEqual(request.assetIds, [A, B]); // duplicates dropped
    assert.equal(request.expiresAt, new Date(T0 + 7 * DAY).toISOString());
    assert.ok(!("allowDownload" in request));
    assert.equal(view.expiresAt, new Date(T0 + 7 * DAY).toISOString());
    assert.equal(view.state, "ACTIVE");
    assert.match(view.url, new RegExp(`^${BASE}/share/[A-Za-z0-9_-]{8,}$`));
    assert.equal(view.allowDownload, false);
    assert.deepEqual(repo.events, [
      { linkId: "s1", kind: "CREATED", actorId: "u1", assetIds: [A, B] },
    ]);
  });

  it("the expiry is 1 to 30 days, whole days: 0, 31 and 7.5 are refused and nothing is made", async () => {
    const { service, repo, client } = make();
    for (const days of [0, 31, 7.5, -1, Number.NaN])
      await assert.rejects(
        service.create(input({ expiresInDays: days }), "u1"),
        (e: Error) => e instanceof BadRequestException,
        String(days),
      );
    assert.equal(client.sharedLinks.size + repo.rows.length, 0);
    const thirty = await service.create(input({ expiresInDays: 30 }), "u1");
    assert.equal(thirty.expiresAt, new Date(T0 + 30 * DAY).toISOString());
    const one = await service.create(input({ expiresInDays: 1 }), "u1");
    assert.equal(one.expiresAt, new Date(T0 + DAY).toISOString());
  });

  it("1 to 50 pictures a link", async () => {
    const { service } = make();
    await assert.rejects(
      service.create({ assetIds: [] }, "u1"),
      BadRequestException,
    );
    const many = stubAssets()
      .slice(0, 51)
      .map((a) => a.id);
    await assert.rejects(
      service.create({ assetIds: many }, "u1"),
      BadRequestException,
    );
    await service.create({ assetIds: many.slice(0, 50) }, "u1");
  });

  it("the password goes to the library and is never kept: the row only says there is one", async () => {
    const { service, repo, client } = make();
    const view = await service.create(input({ password: "titok-szo" }), "u1");
    assert.equal([...client.sharedLinks.values()][0]!.password, "titok-szo");
    assert.equal(view.hasPassword, true);
    assert.ok(!JSON.stringify(repo.rows).includes("titok-szo"));
    assert.ok(!JSON.stringify(view).includes("titok-szo"));
    const open = await service.create(input(), "u1");
    assert.equal(open.hasPassword, false);
  });

  it("the description is trimmed (a blank one is none), and a link is never made downloadable: false is as before, absent too", async () => {
    const { service } = make();
    const a = await service.create(
      input({ allowDownload: false, description: "  Lehabzó fotók  " }),
      "u1",
    );
    assert.equal(a.allowDownload, false);
    assert.equal(a.description, "Lehabzó fotók");
    const b = await service.create(input({ description: "   " }), "u1");
    assert.equal(b.allowDownload, false);
    assert.equal(b.description, null);
  });

  // card ebb63729 (barracuda's survey 2026-12-08, acrobot 68802): a link's download is the ORIGINAL file with its EXIF (the place, the device).
  // Asking for it is a 400, never a silent override: nothing reaches the library, nothing is stored, nothing is logged as made.
  it("a request for a downloadable link is refused (400 download_not_allowed) before anything is asked of the library, stored or logged; for pictures and for an album", async () => {
    const { service, repo, client } = make();
    for (const body of [
      input({ allowDownload: true }),
      {
        albumId: stubAlbums()[0]!.id,
        acknowledgeLiveAlbum: true,
        allowDownload: true,
      },
    ]) {
      await assert.rejects(
        service.create(body, "u1"),
        (e: BadRequestException) =>
          e instanceof BadRequestException &&
          (e.getResponse() as { code?: string }).code ===
            "download_not_allowed",
      );
    }
    assert.equal(client.sharedLinks.size, 0);
    assert.equal(repo.rows.length, 0);
    assert.deepEqual(repo.events, []);
  });

  it("a picture the library does not have is 404 and nothing is made, in the library or here", async () => {
    const { service, repo, client } = make();
    await assert.rejects(
      service.create(input({ assetIds: [A, GONE] }), "u1"),
      (e: Error) => e instanceof NotFoundException,
    );
    assert.equal(
      client.sharedLinks.size + repo.rows.length + repo.events.length,
      0,
    );
  });

  it("a library that cannot answer is 502, and nothing is recorded", async () => {
    const down = Object.assign(new ImmichStubClient(), {
      createSharedLink: () => Promise.reject(new ImmichApiError("unreachable")),
    }) as ImmichClient;
    const { service, repo } = make({ client: down });
    await assert.rejects(service.create(input(), "u1"), BadGatewayException);
    assert.equal(repo.rows.length, 0);
  });

  it("without the public address nothing is asked of the library: 503 not_configured", async () => {
    const { service, client } = make({ base: null });
    await assert.rejects(
      service.create(input(), "u1"),
      (e: Error) =>
        e instanceof ServiceUnavailableException &&
        (e.getResponse() as { code: string }).code === "not_configured",
    );
    await assert.rejects(service.list(), ServiceUnavailableException);
    await assert.rejects(
      service.revoke("s1", "u1"),
      ServiceUnavailableException,
    );
    assert.equal(client.sharedLinks.size, 0);
  });

  it("if the row cannot be written after the library made the link, the library's link is removed again", async () => {
    const { service, repo, client } = make();
    repo.failCreate = true;
    await assert.rejects(service.create(input(), "u1"), /database down/);
    assert.equal(
      client.sharedLinks.size,
      0,
      "a link nobody recorded must not stay alive",
    );
  });
});

describe("MediaShareService: revoking only our own links, once", () => {
  it("revokes by the library id of the link in OUR table, writes one REVOKED log row, and shows the state", async () => {
    const { service, repo, client } = make();
    const made = await service.create(input(), "u1");
    const view = await service.revoke(made.id, "u2");
    assert.equal(client.sharedLinks.size, 0);
    assert.equal(view.state, "REVOKED");
    assert.equal(view.revokedByName, "Revoker");
    assert.deepEqual(
      repo.events.map((e) => e.kind),
      ["CREATED", "REVOKED"],
    );
  });

  it("revoking twice is one revoking: the second call asks the library nothing and writes no second log row", async () => {
    const { service, repo, client } = make();
    const made = await service.create(input(), "u1");
    await service.revoke(made.id, "u2");
    let deleted = 0;
    client.deleteSharedLink = () => {
      deleted++;
      return Promise.resolve();
    };
    const again = await service.revoke(made.id, "u2");
    assert.equal(again.state, "REVOKED");
    assert.equal(deleted, 0);
    assert.equal(repo.events.filter((e) => e.kind === "REVOKED").length, 1);
  });

  it("a link that is not in our table is 404, and the library is not asked (the key's other links are not ours)", async () => {
    const { service, client } = make();
    let deleted = 0;
    client.deleteSharedLink = () => {
      deleted++;
      return Promise.resolve();
    };
    await assert.rejects(service.revoke("nincs", "u1"), NotFoundException);
    assert.equal(deleted, 0);
  });

  it("a link the library no longer has is revoked here too; any other library failure leaves it unrevoked (it may still be alive)", async () => {
    const { service, repo, client } = make();
    const gone = await service.create(input(), "u1");
    client.sharedLinks.clear(); // removed in the library by someone else
    assert.equal((await service.revoke(gone.id, "u2")).state, "REVOKED");

    const alive = await service.create(input(), "u1");
    client.deleteSharedLink = () =>
      Promise.reject(new ImmichApiError("unreachable"));
    await assert.rejects(service.revoke(alive.id, "u2"), BadGatewayException);
    assert.equal(repo.rows.find((r) => r.id === alive.id)!.revokedAt, null);
    assert.equal(repo.events.filter((e) => e.kind === "REVOKED").length, 1);
  });
});

describe("MediaShareService.list", () => {
  it("shows the links of one picture or all, with the state: active, expired once the expiry passes, revoked", async () => {
    const { service } = make();
    const a = await service.create(input({ expiresInDays: 1 }), "u1");
    await service.create({ assetIds: [B] }, "u1");
    const revoked = await service.create(input(), "u1");
    await service.revoke(revoked.id, "u2");
    assert.equal((await service.list()).length, 3);
    assert.equal((await service.list({ assetId: A })).length, 2);
    service.clock = T0 + 2 * DAY;
    const states = Object.fromEntries(
      (await service.list()).map((v) => [v.id, v.state]),
    );
    assert.equal(states[a.id], "EXPIRED");
    assert.equal(states[revoked.id], "REVOKED");
    assert.ok(Object.values(states).includes("ACTIVE"));
  });
});

describe("MediaShareService: album links", () => {
  const ALBUM = stubAlbums()[0]!;
  const ACK = { acknowledgeLiveAlbum: true };

  it("makes a link to a whole album the library has, with the same rules (no download field) and the SHORTER default of 3 days, and records the album, its name and the acknowledgement instead of pictures", async () => {
    const { service, repo, client } = make();
    const view = await service.create({ albumId: ALBUM.id, ...ACK }, "u1");
    const request = [...client.sharedLinks.values()][0]!;
    assert.equal(request.albumId, ALBUM.id);
    assert.equal(request.assetIds, undefined);
    assert.equal(request.expiresAt, new Date(T0 + 3 * DAY).toISOString());
    assert.ok(!("allowDownload" in request));
    assert.deepEqual(
      [view.albumId, view.albumName, view.assetIds],
      [ALBUM.id, ALBUM.name, []],
    );
    assert.equal(view.state, "ACTIVE");
    assert.equal(repo.rows[0]!.liveAlbumAcknowledged, true);
    assert.deepEqual(repo.events, [
      { linkId: "s1", kind: "CREATED", actorId: "u1", assetIds: [] },
    ]);
  });

  it("an album link without the acknowledgement is 400 acknowledgement_required (absent, false, or anything but true), and nothing is made or asked of the library", async () => {
    const { service, repo, client } = make();
    let asked = 0;
    client.album = () => {
      asked++;
      return Promise.reject(new Error("must not be asked"));
    };
    for (const ack of [
      undefined,
      false,
      "true" as unknown as boolean,
      1 as unknown as boolean,
    ])
      await assert.rejects(
        service.create({ albumId: ALBUM.id, acknowledgeLiveAlbum: ack }, "u1"),
        (e: BadRequestException) =>
          e instanceof BadRequestException &&
          (e.getResponse() as { code: string }).code ===
            "acknowledgement_required",
        String(ack),
      );
    assert.equal(
      asked + client.sharedLinks.size + repo.rows.length + repo.events.length,
      0,
    );
  });

  it("a picture link needs no acknowledgement, keeps its 7-day default, and is never recorded as acknowledged, even if the field is sent", async () => {
    const { service, repo } = make();
    const view = await service.create({ assetIds: [A] }, "u1");
    assert.equal(view.expiresAt, new Date(T0 + 7 * DAY).toISOString());
    const sent = await service.create(
      { assetIds: [A], acknowledgeLiveAlbum: true },
      "u1",
    );
    assert.equal(sent.expiresAt, new Date(T0 + 7 * DAY).toISOString());
    assert.deepEqual(
      repo.rows.map((r) => r.liveAlbumAcknowledged),
      [false, false],
    );
  });

  it("the expiry range is the same for an album: 1 to 30 days, whatever the default is", async () => {
    const { service, client } = make();
    for (const days of [0, 31])
      await assert.rejects(
        service.create(
          { albumId: ALBUM.id, ...ACK, expiresInDays: days },
          "u1",
        ),
        BadRequestException,
        String(days),
      );
    assert.equal(client.sharedLinks.size, 0);
    const thirty = await service.create(
      {
        albumId: ALBUM.id,
        ...ACK,
        expiresInDays: 30,
        password: "titok-szo",
      },
      "u1",
    );
    assert.equal(thirty.expiresAt, new Date(T0 + 30 * DAY).toISOString());
    assert.equal(thirty.hasPassword, true);
    assert.equal(thirty.allowDownload, false);
    assert.ok(!JSON.stringify(thirty).includes("titok-szo"));
    const one = await service.create(
      { albumId: ALBUM.id, ...ACK, expiresInDays: 1 },
      "u1",
    );
    assert.equal(one.expiresAt, new Date(T0 + DAY).toISOString());
  });

  it("an album the library does not have is 404 and nothing is made", async () => {
    const { service, repo, client } = make();
    await assert.rejects(
      service.create(
        { albumId: "00000000-0000-4000-9000-0000000fffff", ...ACK },
        "u1",
      ),
      NotFoundException,
    );
    assert.equal(client.sharedLinks.size + repo.rows.length, 0);
  });

  it("pictures and an album together, or neither, are 400: a link names exactly one", async () => {
    const { service, client } = make();
    await assert.rejects(
      service.create({ assetIds: [A], albumId: ALBUM.id, ...ACK }, "u1"),
      BadRequestException,
    );
    await assert.rejects(service.create({}, "u1"), BadRequestException);
    await assert.rejects(
      service.create({ assetIds: [] }, "u1"),
      BadRequestException,
    );
    assert.equal(client.sharedLinks.size, 0);
  });

  it("the lists tell the two kinds apart, an album link is not a link of a picture in it, and revoking works the same", async () => {
    const { service, client } = make();
    const album = await service.create({ albumId: ALBUM.id, ...ACK }, "u1");
    await service.create({ assetIds: [A] }, "u1");
    assert.equal((await service.list()).length, 2);
    assert.deepEqual(
      (await service.list({ kind: "ALBUM" })).map((v) => v.id),
      [album.id],
    );
    assert.equal((await service.list({ kind: "ASSETS" })).length, 1);
    assert.equal((await service.list({ assetId: A })).length, 1);
    const revoked = await service.revoke(album.id, "u2");
    assert.equal(revoked.state, "REVOKED");
    assert.equal(
      client.sharedLinks.size,
      1,
      "only the album's link left the library",
    );
  });
});

describe("MediaShareService.createFromCollection: a link made from a collection (card 93949ded)", () => {
  const SOURCE = { id: "c1", name: "Doktorhalak" };

  it("makes the same picture link, with the same rules, and names the collection on the row, the view and the log (a snapshot: the ids are the ones given)", async () => {
    const { service, repo, client } = make();
    const view = await service.createFromCollection(
      SOURCE,
      [A, B],
      { expiresInDays: 3, password: "titok-szo" },
      "u1",
    );
    const request = [...client.sharedLinks.values()][0]!;
    assert.deepEqual(request.assetIds, [A, B]);
    assert.equal(request.expiresAt, new Date(T0 + 3 * DAY).toISOString());
    assert.ok(!("allowDownload" in request));
    assert.deepEqual(
      [view.collectionId, view.collectionName, view.albumId, view.assetIds],
      ["c1", "Doktorhalak", null, [A, B]],
    );
    assert.equal(view.hasPassword, true);
    assert.deepEqual(repo.events, [
      {
        linkId: "s1",
        kind: "CREATED",
        actorId: "u1",
        assetIds: [A, B],
        collectionName: "Doktorhalak",
      },
    ]);
    // a plain picture link names no collection
    const plain = await service.create(input(), "u1");
    assert.deepEqual([plain.collectionId, plain.collectionName], [null, null]);
  });

  it("the default expiry is the picture link's 7 days, the range is 1 to 30, and a downloadable link is refused before anything is asked of the library", async () => {
    const { service, repo, client } = make();
    const view = await service.createFromCollection(SOURCE, [A], {}, "u1");
    assert.equal(view.expiresAt, new Date(T0 + 7 * DAY).toISOString());
    for (const bad of [{ expiresInDays: 0 }, { expiresInDays: 31 }])
      await assert.rejects(
        service.createFromCollection(SOURCE, [A], bad, "u1"),
        BadRequestException,
      );
    await assert.rejects(
      service.createFromCollection(SOURCE, [A], { allowDownload: true }, "u1"),
      (e: BadRequestException) =>
        (e.getResponse() as { code?: string }).code === "download_not_allowed",
    );
    assert.equal(client.sharedLinks.size, 1);
    assert.equal(repo.rows.length, 1);
  });

  it("a picture the library lost is left out of the link and the view says how many went; every picture lost is 400 collection_empty and nothing is made", async () => {
    const { service, repo, client } = make();
    const view = await service.createFromCollection(
      SOURCE,
      [A, GONE, B],
      {},
      "u1",
    );
    assert.deepEqual(view.assetIds, [A, B]);
    assert.deepEqual([...client.sharedLinks.values()][0]!.assetIds, [A, B]);
    await assert.rejects(
      service.createFromCollection(SOURCE, [GONE], {}, "u1"),
      (e: BadRequestException) =>
        (e.getResponse() as { code?: string }).code === "collection_empty",
    );
    assert.equal(client.sharedLinks.size, 1);
    assert.equal(repo.rows.length, 1);
  });

  it("only a collection's link tolerates a lost picture: a picture link that names one is still 404", async () => {
    const { service, repo } = make();
    await assert.rejects(
      service.create({ assetIds: [A, GONE] }, "u1"),
      NotFoundException,
    );
    assert.equal(repo.rows.length, 0);
  });

  it("a library that cannot answer is still 502 for a collection's link (only not_found is tolerated), and nothing is recorded", async () => {
    const { service, repo } = make({
      client: {
        asset: () => Promise.reject(new ImmichApiError("unreachable", "x")),
      } as unknown as ImmichClient,
    });
    await assert.rejects(
      service.createFromCollection(SOURCE, [A], {}, "u1"),
      BadGatewayException,
    );
    assert.equal(repo.rows.length, 0);
  });
});
