import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { mediaTaggingStopReasonText } from "@acropora/types";

import {
  HttpException,
  HttpStatus,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import type {
  MediaLibraryAsset,
  MediaLibrarySearchQuery,
  MediaTaggingRunInput,
  MediaTaggingRunItem,
  MediaTaggingRunResult,
} from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient } from "../immich.client.js";
import {
  MediaTagRepository,
  type MediaTaggingBatchRow,
} from "./media-tag.repository.js";
import { MediaTagService } from "./media-tag.service.js";
import {
  MAX_CALLS_PER_ROUND,
  NOT_READY_AGE_MS,
  NOT_READY_RETRY_MS,
  MAX_SCAN_PAGES,
  MediaTaggingBatchService,
  batchLine,
} from "./media-tagging-batch.service.js";
import {
  mediaTaggingAlbum,
  mediaTaggingSchedule,
} from "./media-tagging.config.js";
import { MediaTaggingScheduler } from "./media-tagging.scheduler.js";
import { ErasedFilteringImmichClient } from "../erased/erased-filtering-immich.client.js";
import type { MediaErasedRegistry } from "../erased/media-erased.registry.js";

/*
  THE SCHEDULED TAGGING (mediatar-ai-cimkezes, plan point 5). What turns this red: the run on without the switch being exactly `true`,
  or a malformed daily budget clamped instead of keeping it off; a picture already tagged, refused or touched by a person sent again; a
  round sending more than the day's budget, the round's call limit, or past the paid call ceiling; a skipped picture counted as sent;
  a round's counts or its reason not written; the scheduler running two rounds at once or dying on a failed one.
*/
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** A picture, unless the test says the number is a video or something else (task os-mediatar-video-cimkezes). */
const kinds = new Map<number, string>();
const asset = (n: number) =>
  ({ id: id(n), type: kinds.get(n) ?? "IMAGE" }) as MediaLibraryAsset;
/** The tagging album (os-mediatar-cimkezes-arc-szuro). */
const ALBUM = "00000000-0000-4000-9000-0000000000a1";

describe("mediaTaggingSchedule", () => {
  it("on only for exactly true; the budget 1 to 200, empty is 50, anything else keeps it off and says why", () => {
    assert.deepEqual(mediaTaggingSchedule({}), { mode: "off", reason: null });
    for (const v of ["TRUE", "1", "yes", " true"])
      assert.equal(
        mediaTaggingSchedule({ MEDIA_TAGGING_ENABLED: v }).mode,
        "off",
        v,
      );
    assert.deepEqual(mediaTaggingSchedule({ MEDIA_TAGGING_ENABLED: "true" }), {
      mode: "on",
      dailyImages: 50,
    });
    assert.deepEqual(
      mediaTaggingSchedule({
        MEDIA_TAGGING_ENABLED: "true",
        MEDIA_TAGGING_DAILY_IMAGES: "12",
      }),
      { mode: "on", dailyImages: 12 },
    );
    for (const v of ["0", "201", "5000", "5x", "-3", "2.5"]) {
      const s = mediaTaggingSchedule({
        MEDIA_TAGGING_ENABLED: "true",
        MEDIA_TAGGING_DAILY_IMAGES: v,
      });
      assert.equal(s.mode, "off", v);
      assert.match(String((s as { reason: string }).reason), /1 to 200/);
    }
  });
});

class FakeRepository extends MediaTagRepository {
  processed = new Set<string>();
  sentToday = 0;
  saved: MediaTaggingBatchRow[] = [];
  override processedAmong(ids: string[]) {
    return Promise.resolve(new Set(ids.filter((i) => this.processed.has(i))));
  }
  override batchSentOn() {
    return Promise.resolve(this.sentToday);
  }
  override saveBatch(batch: MediaTaggingBatchRow) {
    this.saved.push({ ...batch });
    return Promise.resolve();
  }
}

/** Only the search: a plain object, not a subclass, so a new abstract method of ImmichClient (another PR) does not break this file. */
class FakeLibrary {
  searches: MediaLibrarySearchQuery[] = [];
  constructor(
    private readonly total: number,
    private readonly endless = false,
  ) {}
  search(query: MediaLibrarySearchQuery) {
    this.searches.push(query);
    const page = query.page ?? 1;
    const size = query.size ?? 50;
    const start = (page - 1) * size;
    const items = Array.from(
      { length: Math.max(0, Math.min(size, this.total - start)) },
      (_, i) => asset(start + i + 1),
    );
    const last = !this.endless && start + size >= this.total;
    return Promise.resolve({
      items,
      total: start + items.length,
      totalIsExact: last,
      page,
      nextPage: last ? null : page + 1,
    });
  }
}

class FakeTags {
  albumIds: string[] = [ALBUM];
  taggingAlbumIds() {
    return Promise.resolve(this.albumIds);
  }
  calls: { input: MediaTaggingRunInput; userId: string | null }[] = [];
  outcome: (assetId: string) => MediaTaggingRunItem | Error = (assetId) => ({
    assetId,
    status: "DONE",
    errorCode: null,
    tags: 3,
    droppedKeys: [],
    taxa: [],
    inputTokens: 1696,
    outputTokens: 70,
    ms: 1500,
  });
  run(
    input: MediaTaggingRunInput,
    userId: string | null,
  ): Promise<MediaTaggingRunResult> {
    this.calls.push({ input, userId });
    const item = this.outcome(input.assetIds[0]!);
    if (item instanceof Error) return Promise.reject(item);
    return Promise.resolve({
      model: "gpt-5.1",
      promptVersion: "media-tags/v1",
      imageSize: input.imageSize,
      detail: input.detail,
      items: [item],
    });
  }
}

const setup = (total: number, endless = false) => {
  const repository = new FakeRepository();
  const library = new FakeLibrary(total, endless);
  const tags = new FakeTags();
  const service = new MediaTaggingBatchService(
    tags as unknown as MediaTagService,
    repository,
    library as unknown as ImmichClient,
  );
  return { repository, library, tags, service };
};

describe("MediaTaggingBatchService.runRound", () => {
  it("VIDEO (task os-mediatar-video-cimkezes, slice 1): the round asks the album for every type and sends pictures AND videos, nothing else", async () => {
    kinds.set(2, "VIDEO");
    kinds.set(3, "AUDIO");
    kinds.set(4, "OTHER");
    try {
      const { library, tags, service } = setup(5);
      const batch = await service.runRound(
        50,
        new Date("2026-12-09T12:00:00Z"),
      );
      assert.equal(library.searches[0]!.type, undefined);
      assert.deepEqual(library.searches[0]!.albumIds, [ALBUM]);
      assert.deepEqual(
        tags.calls.map((c) => c.input.assetIds[0]),
        [id(1), id(2), id(5)],
      );
      // a video is a call like a picture: one from the same budget, the same preview size
      assert.equal(batch.sent, 3);
      assert.equal(batch.considered, 3);
      assert.ok(tags.calls.every((c) => c.input.imageSize === "preview"));
    } finally {
      kinds.clear();
    }
  });

  it("NOT-AGAIN: only the pictures not done yet are sent, as preview + low, by no person; the round's row has the counts", async () => {
    const { repository, tags, service } = setup(6);
    repository.processed = new Set([id(1), id(3), id(4)]);
    const batch = await service.runRound(50, new Date("2026-12-07T12:00:00Z"));
    assert.deepEqual(
      tags.calls.map((c) => c.input.assetIds[0]),
      [id(2), id(5), id(6)],
    );
    assert.ok(
      tags.calls.every(
        (c) =>
          c.input.imageSize === "preview" &&
          c.input.detail === "low" &&
          c.userId === null,
      ),
    );
    assert.deepEqual(
      [
        batch.day,
        batch.considered,
        batch.alreadyDone,
        batch.sent,
        batch.done,
        batch.inputTokens,
        batch.outputTokens,
        batch.stopReason,
      ],
      ["2026-12-07", 6, 3, 3, 3, 3 * 1696, 3 * 70, "LIBRARY_END"],
    );
    assert.ok(batch.finishedAt instanceof Date);
    assert.deepEqual(repository.saved.length, 1);
    assert.match(
      batchLine(batch),
      /^MEDIATAR-CIMKEZES day=2026-12-07 considered=6 alreadyDone=3 sent=3 done=3 .* stop=LIBRARY_END$/,
    );
  });

  it("BUDGET: the day's pictures less what earlier rounds sent; at or over the budget no search and no call", async () => {
    const a = setup(30);
    a.repository.sentToday = 7;
    const batch = await a.service.runRound(10);
    assert.deepEqual(
      [a.tags.calls.length, batch.sent, batch.stopReason],
      [3, 3, "BUDGET"],
    );
    const b = setup(30);
    b.repository.sentToday = 10;
    const none = await b.service.runRound(10);
    assert.deepEqual(
      [b.tags.calls.length, b.library.searches.length, none.stopReason],
      [0, 0, "BUDGET"],
    );
    assert.equal(b.repository.saved.length, 1);
  });

  it("a round makes at most its call limit, whatever the day's budget", async () => {
    const { tags, service } = setup(100);
    const batch = await service.runRound(200);
    assert.deepEqual(
      [tags.calls.length, batch.stopReason],
      [MAX_CALLS_PER_ROUND, "BUDGET"],
    );
  });

  it("the paid call ceiling (429) and a missing AI service end the round with their reason; refused, failed and skipped are counted apart", async () => {
    const ceiling = setup(10);
    ceiling.tags.outcome = (assetId) =>
      assetId === id(3)
        ? new HttpException(
            { code: "daily_limit" },
            HttpStatus.TOO_MANY_REQUESTS,
          )
        : {
            assetId,
            status: assetId === id(1) ? "REFUSED" : "SKIPPED",
            errorCode: "X",
            tags: 0,
            droppedKeys: [],
            taxa: [],
            inputTokens: assetId === id(1) ? 800 : null,
            outputTokens: null,
            ms: null,
          };
    const stopped = await ceiling.service.runRound(50);
    assert.deepEqual(
      [
        stopped.sent,
        stopped.refused,
        stopped.skipped,
        stopped.inputTokens,
        stopped.stopReason,
      ],
      [1, 1, 1, 800, "CEILING"],
    );
    const off = setup(10);
    off.tags.outcome = () =>
      new ServiceUnavailableException({ code: "not_configured" });
    assert.equal((await off.service.runRound(50)).stopReason, "NOT_CONFIGURED");
  });

  it("RATE_LIMITED (card 9fdd6c73): the AI service's per-minute 429 ends the round with its own reason, not CEILING; the picture is not counted as sent or failed", async () => {
    const limited = setup(10);
    limited.tags.outcome = (assetId) =>
      assetId === id(2)
        ? new HttpException(
            { code: "ai_rate_limited", retryAfterSeconds: 60 },
            HttpStatus.TOO_MANY_REQUESTS,
          )
        : {
            assetId,
            status: "DONE",
            errorCode: null,
            tags: 3,
            droppedKeys: [],
            taxa: [],
            inputTokens: 10,
            outputTokens: 1,
            ms: 1,
          };
    const stopped = await limited.service.runRound(50);
    assert.deepEqual(
      [stopped.sent, stopped.done, stopped.failed, stopped.stopReason],
      [1, 1, 0, "RATE_LIMITED"],
    );
  });

  it("nothing new is said as such; a library it cannot read ends the round with Immich's code; it looks back at most its page limit", async () => {
    const empty = setup(4);
    empty.repository.processed = new Set([id(1), id(2), id(3), id(4)]);
    const nothing = await empty.service.runRound(50);
    assert.deepEqual(
      [nothing.sent, nothing.alreadyDone, nothing.stopReason],
      [0, 4, "NOTHING_NEW"],
    );

    const down = setup(4);
    down.library.search = (() =>
      Promise.reject(
        new ImmichApiError("unreachable"),
      )) as FakeLibrary["search"];
    assert.equal(
      (await down.service.runRound(50)).stopReason,
      "IMMICH_UNREACHABLE",
    );

    const endless = setup(100, true);
    endless.repository.processed = new Set(
      Array.from({ length: 100 }, (_, i) => id(i + 1)),
    );
    const far = await endless.service.runRound(50);
    assert.deepEqual(
      [endless.library.searches.length, far.stopReason],
      [MAX_SCAN_PAGES, "SCAN_LIMIT"],
    );
  });

  it("an unexpected failure still writes the round's row, with ERROR, and is thrown on", async () => {
    const { repository, tags, service } = setup(5);
    tags.outcome = () => new Error("boom");
    await assert.rejects(service.runRound(50), /boom/);
    assert.deepEqual(
      repository.saved.map((b) => b.stopReason),
      ["ERROR"],
    );
  });
});

describe("the tagging album (os-mediatar-cimkezes-arc-szuro)", () => {
  it("mediaTaggingAlbum: never a default; empty or not a UUID is no album, with the reason; a UUID is kept, lower case", () => {
    assert.deepEqual(mediaTaggingAlbum({}), {
      albumId: null,
      reason: "MEDIA_TAGGING_ALBUM_ID is not set: no picture is sent",
    });
    for (const v of [
      "  ",
      "Mediatar proba",
      "6c51e5eb-b06d-42c2-802c",
      `${ALBUM}x`,
    ])
      assert.equal(
        mediaTaggingAlbum({ MEDIA_TAGGING_ALBUM_ID: v }).albumId,
        null,
        v,
      );
    assert.deepEqual(
      mediaTaggingAlbum({ MEDIA_TAGGING_ALBUM_ID: ` ${ALBUM.toUpperCase()} ` }),
      { albumId: ALBUM },
    );
  });

  it("the round searches ONLY the tagging album: every search it makes carries the album", async () => {
    const { library, service } = setup(250);
    await service.runRound(200);
    assert.ok(library.searches.length >= 1);
    assert.ok(
      library.searches.every(
        (q) => JSON.stringify(q.albumIds) === JSON.stringify([ALBUM]),
      ),
      JSON.stringify(library.searches),
    );
  });

  it("no album: the round stops as NO_ALBUM, with no search and no call; its row is written", async () => {
    const { repository, library, tags, service } = setup(5);
    tags.albumIds = [];
    const batch = await service.runRound(50);
    assert.deepEqual(
      [
        batch.stopReason,
        library.searches.length,
        tags.calls.length,
        batch.sent,
      ],
      ["NO_ALBUM", 0, 0, 0],
    );
    assert.deepEqual(
      repository.saved.map((b) => b.stopReason),
      ["NO_ALBUM"],
    );
  });

  it("the scheduler, switched on, starts with or without the default album: the per-album switches decide which albums (since #3418)", () => {
    const saved = {
      MEDIA_TAGGING_ENABLED: process.env.MEDIA_TAGGING_ENABLED,
      MEDIA_TAGGING_ALBUM_ID: process.env.MEDIA_TAGGING_ALBUM_ID,
    };
    process.env.MEDIA_TAGGING_ENABLED = "true";
    try {
      for (const [album, starts] of [
        [undefined, true],
        [ALBUM, true],
      ] as const) {
        if (album === undefined) delete process.env.MEDIA_TAGGING_ALBUM_ID;
        else process.env.MEDIA_TAGGING_ALBUM_ID = album;
        const scheduler = new MediaTaggingScheduler({
          runRound: () => Promise.reject(new Error("not in this test")),
        } as unknown as MediaTaggingBatchService);
        scheduler.onModuleInit();
        const started =
          (scheduler as unknown as { starter: NodeJS.Timeout | null })
            .starter !== null;
        scheduler.onModuleDestroy();
        assert.equal(started, starts, String(album));
      }
    } finally {
      for (const [k, v] of Object.entries(saved))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });
});

describe("MediaTaggingScheduler.tick", () => {
  it("answers the round's line; a second tick while one runs does nothing; a failed round is null, not a throw", async () => {
    let release: () => void = () => {};
    const slow = {
      runRound: () =>
        new Promise<MediaTaggingBatchRow>((resolve) => {
          release = () =>
            resolve({
              day: "2026-12-07",
              startedAt: new Date(),
              finishedAt: new Date(),
              considered: 1,
              alreadyDone: 0,
              sent: 1,
              done: 1,
              refused: 0,
              failed: 0,
              skipped: 0,
              inputTokens: 1696,
              outputTokens: 70,
              stopReason: "LIBRARY_END",
            });
        }),
    };
    const scheduler = new MediaTaggingScheduler(
      slow as unknown as MediaTaggingBatchService,
    );
    const first = scheduler.tick(50);
    assert.equal(await scheduler.tick(50), null);
    release();
    assert.match(
      String(await first),
      /^MEDIATAR-CIMKEZES day=2026-12-07 .* stop=LIBRARY_END$/,
    );
    const failing = new MediaTaggingScheduler({
      runRound: () => Promise.reject(new Error("boom")),
    } as unknown as MediaTaggingBatchService);
    assert.equal(await failing.tick(50), null);
  });
});

describe("every stop reason a round writes has a Hungarian sentence on the Mediatár panel (task mediatar-cimkezes-allapot)", () => {
  it("reads the reasons from this service's source: returned, assigned, or chosen in the ternary", () => {
    // from apps/api, as the other source-reading specs: in CI the spec runs compiled (test-dist), where no .ts lies next to it
    const source = readFileSync(
      "src/mediatar/tags/media-tagging-batch.service.ts",
      "utf8",
    );
    const reasons = new Set<string>();
    // the else of a ternary ends the statement (`: "LIBRARY_END";`); an object property (`type: "IMAGE",`) does not
    for (const pattern of [
      /return\s+"([A-Z][A-Z_]+)"/g,
      /stopReason\s*=\s*"([A-Z][A-Z_]+)"/g,
      /\?\s*"([A-Z][A-Z_]+)"/g,
      /:\s*"([A-Z][A-Z_]+)";/g,
    ])
      for (const match of source.matchAll(pattern))
        reasons.add(match[1] as string);
    // the positive control: the eight reasons of 2026-12-07 must be found, or the reading itself is broken
    for (const known of [
      "BUDGET",
      "CEILING",
      "NOTHING_NEW",
      "LIBRARY_END",
      "SCAN_LIMIT",
      "NOT_CONFIGURED",
      "NO_ALBUM",
      "ERROR",
    ])
      assert.ok(reasons.has(known), `the source reading missed ${known}`);
    for (const reason of reasons)
      assert.doesNotMatch(
        mediaTaggingStopReasonText(reason),
        /^Ismeretlen/,
        reason,
      );
  });
});

describe("a preview that is not made yet ages (task os-mediatar-elonezet-oregedes; barracuda 69699, acrobot 69711)", () => {
  it("asked every round for a day; after that only every NOT_READY_RETRY_MS, named once in the log; forgotten once it is made", async () => {
    assert.equal(NOT_READY_AGE_MS, 24 * 60 * 60_000);
    assert.equal(NOT_READY_RETRY_MS, 6 * 60 * 60_000);
    const { tags, service } = setup(3);
    let ready = false;
    tags.outcome = (assetId) => ({
      assetId,
      status: assetId === id(2) && !ready ? "SKIPPED" : "DONE",
      errorCode: assetId === id(2) && !ready ? "PREVIEW_NOT_READY" : null,
      tags: 0,
      droppedKeys: [],
      taxa: [],
      inputTokens: null,
      outputTokens: null,
      ms: null,
    });
    const warned: string[] = [];
    const original = Logger.prototype.warn;
    Logger.prototype.warn = function (message: unknown) {
      warned.push(String(message));
    };
    const start = new Date("2026-12-09T12:00:00Z").getTime();
    const HOUR = 60 * 60_000;
    const askedAt = async (hours: number) => {
      const before = tags.calls.filter(
        (c) => c.input.assetIds[0] === id(2),
      ).length;
      await service.runRound(200, new Date(start + hours * HOUR));
      return (
        tags.calls.filter((c) => c.input.assetIds[0] === id(2)).length > before
      );
    };
    try {
      const pattern: [number, boolean][] = [
        [0, true], // the first time
        [23, true], // under a day: every round
        [25, false], // a day passed, asked 2 hours ago
        [29, true], // 6 hours after the last ask: asked, and named
        [30, false],
        [35, true],
      ];
      for (const [hours, asked] of pattern)
        assert.equal(await askedAt(hours), asked, `${hours} h`);
      assert.equal(warned.length, 1, warned.join(" | "));
      assert.match(
        warned[0]!,
        new RegExp(`the preview of ${id(2)} has not been made for 29 hours`),
      );
      // the other pictures are asked every round meanwhile
      assert.equal(
        tags.calls.filter((c) => c.input.assetIds[0] === id(1)).length,
        pattern.length,
      );
      // made at last: the next round asks it, and it is forgotten (asked again at once after, no waiting)
      ready = true;
      assert.equal(await askedAt(41), true);
      ready = false;
      assert.equal(
        await askedAt(42),
        true,
        "forgotten: a new not-ready starts a new day",
      );
      // a remembered one would be a day old and asked an hour ago: left alone; a forgotten one is under a day: asked
      assert.equal(
        await askedAt(43),
        true,
        "a new day: asked every round again",
      );
    } finally {
      Logger.prototype.warn = original;
    }
  });
});

/*
  SEVERAL SWITCHED-ON ALBUMS (task os-mediatar-cimkezes-albumok; barracuda 70400, acrobot 70402). RED when: a big first album takes the whole
  day and the second is never reached; an album's unused share is not passed on; a library error in one album stops the others; an erased
  picture of any switched-on album goes out; the round still searches an album that is not switched on.
*/
describe("several switched-on albums share the round", () => {
  const SECOND = "00000000-0000-4000-9000-0000000000a2";
  /** Each album its own pictures: album a1 ids from 1, album a2 ids from 100001; an album id in `failing` answers a library error. */
  class AlbumLibrary {
    searches: MediaLibrarySearchQuery[] = [];
    failing = new Set<string>();
    constructor(private readonly totals: Record<string, number>) {}
    search(query: MediaLibrarySearchQuery) {
      this.searches.push(query);
      const album = query.albumIds?.[0] ?? "";
      if (this.failing.has(album))
        return Promise.reject(new ImmichApiError("unreachable", "down"));
      const total = this.totals[album] ?? 0;
      const base = album === SECOND ? 100000 : 0;
      const page = query.page ?? 1;
      const size = query.size ?? 50;
      const start = (page - 1) * size;
      const items = Array.from(
        { length: Math.max(0, Math.min(size, total - start)) },
        (_, i) => asset(base + start + i + 1),
      );
      const last = start + size >= total;
      return Promise.resolve({
        items,
        total: start + items.length,
        totalIsExact: last,
        page,
        nextPage: last ? null : page + 1,
      });
    }
  }
  const build = (
    totals: Record<string, number>,
    client?: (inner: ImmichClient) => ImmichClient,
  ) => {
    const repository = new FakeRepository();
    const library = new AlbumLibrary(totals);
    const tags = new FakeTags();
    tags.albumIds = [ALBUM, SECOND];
    const inner = library as unknown as ImmichClient;
    const service = new MediaTaggingBatchService(
      tags as unknown as MediaTagService,
      repository,
      client ? client(inner) : inner,
    );
    return { repository, library, tags, service };
  };
  const sentFrom = (tags: FakeTags, base: number) =>
    tags.calls.filter((c) => {
      const n = Number(c.input.assetIds[0]!.slice(-12));
      return base === 0 ? n < 100000 : n > 100000;
    }).length;

  it("a first album with 300 unprocessed pictures does not starve the second: both are sent from on the first round", async () => {
    const { tags, service } = build({ [ALBUM]: 300, [SECOND]: 40 });
    const batch = await service.runRound(200);
    const first = sentFrom(tags, 0);
    const second = sentFrom(tags, 100000);
    assert.equal(batch.sent, MAX_CALLS_PER_ROUND);
    assert.equal(first, Math.ceil(MAX_CALLS_PER_ROUND / 2));
    assert.equal(second, MAX_CALLS_PER_ROUND - first);
    assert.equal(batch.stopReason, "BUDGET");
  });

  it("an album's unused share goes to the next one", async () => {
    const { tags, service } = build({ [ALBUM]: 2, [SECOND]: 40 });
    const batch = await service.runRound(200);
    assert.equal(sentFrom(tags, 0), 2);
    assert.equal(sentFrom(tags, 100000), MAX_CALLS_PER_ROUND - 2);
    assert.equal(batch.sent, MAX_CALLS_PER_ROUND);
  });

  it("a library error in one album does not stop the next; only switched-on albums are searched", async () => {
    const { library, tags, service } = build({ [ALBUM]: 5, [SECOND]: 5 });
    library.failing.add(ALBUM);
    const batch = await service.runRound(200);
    assert.equal(sentFrom(tags, 100000), 5);
    assert.equal(batch.sent, 5);
    assert.deepEqual(
      [...new Set(library.searches.map((q) => q.albumIds?.[0]))].sort(),
      [ALBUM, SECOND].sort(),
    );
    assert.equal(batch.stopReason, "LIBRARY_END");
  });

  it("an erased picture of either switched-on album is never sent (the round reads through the erasure filter)", async () => {
    const erasedIds = new Set([id(1), id(100002)]);
    const registry = {
      ids: () => Promise.resolve(erasedIds),
      has: (assetId: string) => Promise.resolve(erasedIds.has(assetId)),
    } as unknown as MediaErasedRegistry;
    const { tags, service } = build(
      { [ALBUM]: 3, [SECOND]: 3 },
      (inner) => new ErasedFilteringImmichClient(inner, registry),
    );
    await service.runRound(200);
    const sent = tags.calls.map((c) => c.input.assetIds[0]);
    assert.equal(sent.length, 4);
    for (const erased of erasedIds) assert.ok(!sent.includes(erased), erased);
  });
});
