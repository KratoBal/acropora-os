import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { MediaShareLogController } from "./media-share-log.controller.js";
import { MediaShareLogQueryDto } from "./media-share-log.dto.js";
import {
  MediaShareLogRepository,
  type MediaShareLogFilter,
  type MediaShareLogRow,
} from "./media-share-log.repository.js";
import { MediaShareLogService } from "./media-share-log.service.js";

/*
  THE SHARE LINKS' LOG, READ (mediatar-megosztas-naplo). What turns this red: a route without mediatar.share; the link's state not the share
  list's rule (revoked, else expired, else active); a page larger than 100; a period whose start is not before its end accepted; the filters
  not reaching the query; anything that looks like the link's address (its key) in an answer.
*/
const NOW = Date.parse("2026-12-07T12:00:00Z");

const row = (
  over: Partial<MediaShareLogRow> = {},
  link: Partial<MediaShareLogRow["link"]> = {},
): MediaShareLogRow => ({
  id: "e1",
  kind: "CREATED",
  at: new Date("2026-12-07T10:00:00Z"),
  actorId: "u1",
  actorName: "Teszt Admin",
  linkId: "l1",
  assetIds: ["00000000-0000-4000-8000-000000000001"],
  albumId: null,
  albumName: null,
  collectionId: null,
  collectionName: null,
  liveAlbumAcknowledged: false,
  expiresAt: new Date("2026-12-14T10:00:00Z"),
  ...over,
  link: {
    expiresAt: new Date("2026-12-14T10:00:00Z"),
    revokedAt: null,
    revokedByName: null,
    allowDownload: false,
    hasPassword: false,
    description: null,
    ...link,
  },
});

class FakeLog extends MediaShareLogRepository {
  asked: { filter: MediaShareLogFilter; page: number; size: number }[] = [];
  constructor(private readonly rows: MediaShareLogRow[]) {
    super();
  }
  override page(filter: MediaShareLogFilter, page: number, size: number) {
    this.asked.push({ filter, page, size });
    return Promise.resolve({ rows: this.rows, total: 123 });
  }
  override actors() {
    return Promise.resolve([{ id: "u1", name: "Teszt Admin" }]);
  }
}

class ClockedService extends MediaShareLogService {
  protected override now() {
    return NOW;
  }
}

describe("MediaShareLogService", () => {
  it("the link's state now: revoked, else expired when the expiry passed, else active; the kind from the album", async () => {
    const service = new ClockedService(
      new FakeLog([
        row({ id: "active" }),
        row({ id: "expired" }, { expiresAt: new Date("2026-12-07T11:00:00Z") }),
        row(
          { id: "revoked", kind: "REVOKED" },
          {
            revokedAt: new Date("2026-12-07T11:30:00Z"),
            revokedByName: "Teszt Admin",
          },
        ),
        row({
          id: "album",
          albumId: "00000000-0000-4000-8000-0000000000aa",
          albumName: "Bemutato: korallok",
          assetIds: [],
          liveAlbumAcknowledged: true,
        }),
      ]),
    );
    const page = await service.page({});
    assert.deepEqual(
      page.items.map((e) => [e.id, e.link.state, e.linkKind]),
      [
        ["active", "ACTIVE", "ASSETS"],
        ["expired", "EXPIRED", "ASSETS"],
        ["revoked", "REVOKED", "ASSETS"],
        ["album", "ACTIVE", "ALBUM"],
      ],
    );
    assert.deepEqual([page.total, page.page, page.size], [123, 1, 50]);
    assert.equal(page.items[2]!.link.revokedByName, "Teszt Admin");
    assert.equal(page.items[3]!.liveAlbumAcknowledged, true);
    assert.ok(!/immichKey|\/share\/|url/.test(JSON.stringify(page)));
  });

  it("the filters and the period reach the query; a page is at most 100; a period that does not move forward is a 400", async () => {
    const log = new FakeLog([]);
    const service = new ClockedService(log);
    await service.page({
      linkId: "l1",
      assetId: "00000000-0000-4000-8000-000000000001",
      albumId: "00000000-0000-4000-8000-0000000000aa",
      actorId: "u1",
      kind: "REVOKED",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
      page: 3,
      size: 500,
    });
    const asked = log.asked[0]!;
    assert.deepEqual(
      [asked.page, asked.size, asked.filter.kind, asked.filter.actorId],
      [3, 100, "REVOKED", "u1"],
    );
    assert.equal(asked.filter.from?.toISOString(), "2026-12-01T00:00:00.000Z");
    await assert.rejects(
      service.page({
        from: "2026-12-08T00:00:00Z",
        to: "2026-12-01T00:00:00Z",
      }),
      BadRequestException,
    );
    await assert.rejects(
      service.page({
        from: "2026-12-08T00:00:00Z",
        to: "2026-12-08T00:00:00Z",
      }),
      BadRequestException,
    );
    assert.deepEqual(await service.actors(), [
      { id: "u1", name: "Teszt Admin" },
    ]);
  });
});

describe("MediaShareLogController and its query", () => {
  it("both routes need mediatar.view AND mediatar.share; nothing else is exposed", () => {
    const proto = MediaShareLogController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routes = Object.getOwnPropertyNames(proto).filter(
      (n) => n !== "constructor",
    );
    assert.deepEqual(routes.sort(), ["actors", "page"]);
    for (const name of routes)
      assert.deepEqual(
        Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[name] as object),
        [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE],
        name,
      );
  });

  it("the query: a kind of the two, a UUID picture and album, ISO times, a page size of 1 to 100", async () => {
    const errors = async (body: object) =>
      (await validate(plainToInstance(MediaShareLogQueryDto, body))).length;
    assert.equal(
      await errors({
        kind: "CREATED",
        assetId: "00000000-0000-4000-8000-000000000001",
        from: "2026-12-01",
        size: "100",
      }),
      0,
    );
    assert.ok((await errors({ kind: "DELETED" })) > 0);
    assert.ok((await errors({ assetId: "nem-uuid" })) > 0);
    assert.ok((await errors({ from: "tegnap" })) > 0);
    assert.ok((await errors({ size: "101" })) > 0);
    assert.ok((await errors({ page: "0" })) > 0);
  });
});
