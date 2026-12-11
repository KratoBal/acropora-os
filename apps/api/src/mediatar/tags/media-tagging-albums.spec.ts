import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";

import { ImmichApiError } from "../immich-api.error.js";
import type { ImmichClient } from "../immich.client.js";
import {
  MediaTaggingAlbumStore,
  MediaTaggingAlbums,
  mediaTaggingAlbumSourcesFromEnv,
  type MediaTaggingAlbumRow,
} from "./media-tagging-albums.js";

/*
  THE ALBUM SWITCHES (task os-mediatar-cimkezes-albumok; barracuda 70400, acrobot 70402). RED when: the default album is not ON without a
  row, or stays ON after it is switched off; an album never switched counts as ON; a switch goes without a reason, or with one of 2 or 501
  characters; an album the library does not have is switched ON, or one is switched ON while the library is away; a switch OFF is refused
  while the library is away; the audit's "previous" is not the album's state before; the upload album is not marked; a switched album the
  library no longer lists drops out of the list.
*/
const DEFAULT = "00000000-0000-4000-9000-0000000000a1";
const UPLOAD = "00000000-0000-4000-9000-0000000000b1";
const OTHER = "00000000-0000-4000-9000-0000000000c1";
const GONE = "00000000-0000-4000-9000-0000000000d1";

class MemoryStore extends MediaTaggingAlbumStore {
  rows: MediaTaggingAlbumRow[] = [];
  writes: {
    row: Omit<MediaTaggingAlbumRow, "changedAt">;
    previous: boolean;
  }[] = [];
  list() {
    return Promise.resolve(this.rows.map((r) => ({ ...r })));
  }
  set(row: Omit<MediaTaggingAlbumRow, "changedAt">, previous: boolean) {
    this.writes.push({ row, previous });
    const saved = { ...row, changedAt: new Date("2026-12-11T11:00:00Z") };
    this.rows = [...this.rows.filter((r) => r.albumId !== row.albumId), saved];
    return Promise.resolve(saved);
  }
}

const library = (
  answer: { id: string; name: string; assetCount: number }[] | ImmichApiError,
) =>
  ({
    albums: () =>
      answer instanceof ImmichApiError
        ? Promise.reject(answer)
        : Promise.resolve(
            answer.map((a) => ({ ...a, description: null, updatedAt: null })),
          ),
  }) as unknown as ImmichClient;

const ALBUMS = [
  { id: DEFAULT.toUpperCase(), name: "Mediatar proba", assetCount: 93 },
  { id: UPLOAD, name: "OS feltoltes", assetCount: 108 },
  { id: OTHER, name: "Csalad", assetCount: 2000 },
];

const build = (answer: Parameters<typeof library>[0] = ALBUMS) => {
  const store = new MemoryStore();
  const albums = new MediaTaggingAlbums(store, library(answer), {
    defaultAlbumId: DEFAULT,
    uploadAlbumId: UPLOAD,
  });
  return { store, albums };
};

describe("MediaTaggingAlbums: which albums are ON", () => {
  it("the default album is ON without a row; another album only when switched; a switch OFF of the default holds", async () => {
    const { store, albums } = build();
    assert.deepEqual(await albums.enabledAlbumIds(), [DEFAULT]);
    await albums.set(
      UPLOAD,
      true,
      "Balazs, OS szal, msg 1580890284081021019",
      "u1",
    );
    assert.deepEqual(await albums.enabledAlbumIds(), [DEFAULT, UPLOAD]);
    await albums.set(DEFAULT, false, "a proba vege", "u1");
    assert.deepEqual(await albums.enabledAlbumIds(), [UPLOAD]);
    assert.deepEqual([...(await albums.switchedOffAlbumIds())], [DEFAULT]);
    assert.equal(store.rows.length, 2);
  });

  it("with no default album in the env, nothing is ON until switched", async () => {
    const store = new MemoryStore();
    const albums = new MediaTaggingAlbums(store, library(ALBUMS), {
      defaultAlbumId: null,
      uploadAlbumId: null,
    });
    assert.deepEqual(await albums.enabledAlbumIds(), []);
  });
});

describe("MediaTaggingAlbums.set: a person's switch", () => {
  it("needs a reason of 3 to 500 characters (trimmed); writes the reason, the name and the state before for the audit", async () => {
    const { store, albums } = build();
    for (const reason of ["", "  ab  ", "x".repeat(501)])
      await assert.rejects(
        albums.set(UPLOAD, true, reason, "u1"),
        (e: Error) =>
          e instanceof BadRequestException &&
          (e.getResponse() as { code: string }).code === "invalid_reason",
        JSON.stringify(reason.length),
      );
    assert.equal(store.writes.length, 0);
    const setting = await albums.set(
      UPLOAD,
      true,
      "  msg 1580890284081021019  ",
      "u1",
    );
    assert.deepEqual(store.writes[0], {
      row: {
        albumId: UPLOAD,
        enabled: true,
        albumName: "OS feltoltes",
        changedById: "u1",
        reason: "msg 1580890284081021019",
      },
      previous: false,
    });
    assert.deepEqual(
      [
        setting.enabled,
        setting.source,
        setting.uploadAlbum,
        setting.assetCount,
      ],
      [true, "SWITCH", true, 108],
    );
    await albums.set(DEFAULT, false, "a proba vege", "u1");
    assert.equal(
      store.writes[1]!.previous,
      true,
      "the default album was ON before its first switch",
    );
  });

  it("an album the library does not have is not switched ON (404); the library away switches nothing ON (503) but OFF still goes", async () => {
    const { store, albums } = build();
    await assert.rejects(
      albums.set(GONE, true, "proba", "u1"),
      (e: Error) => e instanceof NotFoundException,
    );
    const away = build(new ImmichApiError("unreachable", "down"));
    await assert.rejects(
      away.albums.set(UPLOAD, true, "proba", "u1"),
      (e: Error) => e instanceof ServiceUnavailableException,
    );
    const off = await away.albums.set(
      DEFAULT,
      false,
      "a NAS nem valaszol, leallitom",
      "u1",
    );
    assert.equal(off.enabled, false);
    assert.deepEqual([store.writes.length, away.store.writes.length], [0, 1]);
  });

  it("a malformed album id is a 400 before anything is read", async () => {
    const { store, albums } = build();
    await assert.rejects(
      albums.set("nem-uuid", true, "proba", "u1"),
      (e: Error) => e instanceof BadRequestException,
    );
    assert.equal(store.writes.length, 0);
  });
});

describe("MediaTaggingAlbums.list: what the settings screen shows", () => {
  it("every library album with its switch; the default ON as DEFAULT, the upload album marked; ON first", async () => {
    const { albums } = build();
    const { albums: list, libraryError } = await albums.list();
    assert.equal(libraryError, null);
    assert.deepEqual(
      list.map((a) => [
        a.albumId,
        a.enabled,
        a.source,
        a.uploadAlbum,
        a.assetCount,
      ]),
      [
        [DEFAULT, true, "DEFAULT", false, 93],
        [OTHER, false, "NONE", false, 2000],
        [UPLOAD, false, "NONE", true, 108],
      ],
    );
  });

  it("a switched album the library no longer lists stays on the list (so it can be switched off), with its recorded name", async () => {
    const { store, albums } = build();
    store.rows = [
      {
        albumId: GONE,
        enabled: true,
        albumName: "Regi album",
        changedById: "u1",
        reason: "proba",
        changedAt: new Date("2026-12-01T10:00:00Z"),
      },
    ];
    const gone = (await albums.list()).albums.find((a) => a.albumId === GONE)!;
    assert.deepEqual(
      [gone.name, gone.inLibrary, gone.enabled, gone.assetCount],
      ["Regi album", false, true, null],
    );
  });

  it("the library away: the switched albums and the default are still listed, with the library's code", async () => {
    const { store, albums } = build(new ImmichApiError("unreachable", "down"));
    store.rows = [
      {
        albumId: UPLOAD,
        enabled: true,
        albumName: "OS feltoltes",
        changedById: "u1",
        reason: "msg",
        changedAt: new Date("2026-12-11T10:00:00Z"),
      },
    ];
    const answer = await albums.list();
    assert.equal(answer.libraryError, "unreachable");
    assert.deepEqual(
      answer.albums.map((a) => [a.albumId, a.enabled]).sort(),
      [
        [DEFAULT, true],
        [UPLOAD, true],
      ].sort(),
    );
  });
});

describe("mediaTaggingAlbumSourcesFromEnv", () => {
  it("reads the two album ids, lower case; a value that is not a UUID is null", () => {
    assert.deepEqual(
      mediaTaggingAlbumSourcesFromEnv({
        MEDIA_TAGGING_ALBUM_ID: ` ${DEFAULT.toUpperCase()} `,
        IMMICH_UPLOAD_ALBUM_ID: "nem",
      }),
      { defaultAlbumId: DEFAULT, uploadAlbumId: null },
    );
  });
});
