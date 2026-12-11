import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { MediaTagKind } from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient, type MediaLibraryImage } from "../immich.client.js";
import { MediaTagAddDto, MediaTaggingRunDto } from "./media-tag.dto.js";
import {
  MediaTaggingAlbumStore,
  MediaTaggingAlbums,
  type MediaTaggingAlbumRow,
} from "./media-tagging-albums.js";
import {
  MediaTagRepository,
  type MediaTagRow,
  type MediaTaggingRunRow,
} from "./media-tag.repository.js";
import {
  MEDIA_TAGGING_DAILY_CALL_LIMIT,
  MediaTagService,
  budapestDay,
} from "./media-tag.service.js";
import type {
  MediaTagger,
  MediaTaggerAnswer,
  MediaTaggerInput,
  TaggerTag,
} from "./media-tagger.js";

/*
  THE MEDIATAR'S TAG RULES (mediatar-ai-cimkezes). What turns this red: a key off the list becoming a tag; a taxon's level not the list's;
  a person's tag turned down or an AI tag deleted; a tag id of another picture changed through this one; a taxon search missing a
  species; a run without the AI service not saying so, or with more than one picture a request; a call past the daily ceiling; a picture tagged twice in the same size without
  `force`; a picture Immich does not have, or a kind the AI service does not read, sent to the model anyway; a run's tokens, time or
  keys not written; `apply: false` writing tags; one picture's failure stopping the others.
*/
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const GONE = "00000000-0000-4000-8000-0000000fffff";
/** A picture in another album only, with a thumbnail: everything but the album would let it go. */
const OUTSIDE = "00000000-0000-4000-8000-0000000000c1";
/** The tagging album, and another album the test pictures are also in. */
const ALBUM = "00000000-0000-4000-9000-0000000000a1";
const OTHER_ALBUM = "00000000-0000-4000-9000-0000000000a2";

class FakeTags extends MediaTagRepository {
  rows: MediaTagRow[] = [];
  runs: MediaTaggingRunRow[] = [];
  applied: { assetId: string; tags: TaggerTag[] }[] = [];
  override listByAsset(assetId: string) {
    return Promise.resolve(this.rows.filter((r) => r.assetId === assetId));
  }
  override findById(id: string) {
    return Promise.resolve(this.rows.find((r) => r.id === id) ?? null);
  }
  override addHuman(input: {
    assetId: string;
    kind: MediaTagKind;
    key: string;
    level: MediaTagRow["level"];
    createdById: string;
  }) {
    const same = this.rows.find(
      (r) =>
        r.assetId === input.assetId &&
        r.kind === input.kind &&
        r.key === input.key &&
        r.source === "HUMAN",
    );
    if (same) return Promise.resolve({ row: same, created: false });
    const row: MediaTagRow = {
      id: `t${this.rows.length + 1}`,
      assetId: input.assetId,
      kind: input.kind,
      key: input.key,
      level: input.level,
      confidence: null,
      source: "HUMAN",
      rejectedAt: null,
    };
    this.rows.push(row);
    return Promise.resolve({ row, created: true });
  }
  override setRejected(
    id: string,
    rejected: { at: Date; byId: string } | null,
  ) {
    const row = this.rows.find((r) => r.id === id)!;
    row.rejectedAt = rejected?.at ?? null;
    return Promise.resolve(row);
  }
  override removeHuman(id: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !(r.id === id && r.source === "HUMAN"));
    return Promise.resolve(this.rows.length < before);
  }
  override hasDoneRun(assetId: string, imageSize: string, detail: string) {
    return Promise.resolve(
      this.runs.some(
        (r) =>
          r.assetId === assetId &&
          r.imageSize === imageSize &&
          r.detail === detail &&
          r.status === "DONE",
      ),
    );
  }
  override saveRun(run: MediaTaggingRunRow) {
    this.runs.push(run);
    return Promise.resolve();
  }
  override applyAiTags(assetId: string, tags: TaggerTag[]) {
    this.applied.push({ assetId, tags });
    return Promise.resolve();
  }
  usage = new Map<
    string,
    { calls: number; inputTokens: number; outputTokens: number }
  >();
  override reserveCall(day: string, limit: number) {
    const row = this.usage.get(day) ?? {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
    this.usage.set(day, row);
    if (row.calls >= limit) return Promise.resolve(false);
    row.calls++;
    return Promise.resolve(true);
  }
  override releaseCall(day: string) {
    const row = this.usage.get(day);
    if (row && row.calls > 0) row.calls--;
    return Promise.resolve();
  }
  override addUsage(day: string, inputTokens: number, outputTokens: number) {
    const row = this.usage.get(day)!;
    row.inputTokens += inputTokens;
    row.outputTokens += outputTokens;
    return Promise.resolve();
  }
  override usageOf(day: string) {
    return Promise.resolve(
      this.usage.get(day) ?? { calls: 0, inputTokens: 0, outputTokens: 0 },
    );
  }
  /** As the real one: distinct pictures with a DONE or REFUSED run. */
  override processedCount() {
    const done = this.runs.filter(
      (r) => r.status === "DONE" || r.status === "REFUSED",
    );
    return Promise.resolve(new Set(done.map((r) => r.assetId)).size);
  }
}

class FakeImmich extends ImmichClient {
  images = new Map<string, MediaLibraryImage>([
    [A, { bytes: Buffer.from([0xff, 0xd8, 0xff]), contentType: "image/jpeg" }],
    [B, { bytes: Buffer.from("<svg/>"), contentType: "image/svg+xml" }],
    [
      OUTSIDE,
      { bytes: Buffer.from([0xff, 0xd8, 0xff]), contentType: "image/jpeg" },
    ],
  ]);
  asked: string[] = [];
  override status() {
    return Promise.reject(new Error("not used"));
  }
  override search() {
    return Promise.reject(new Error("not used"));
  }
  override asset() {
    return Promise.reject(new Error("not used"));
  }
  override original() {
    return Promise.reject(new Error("not used"));
  }
  override videoPlayback() {
    return Promise.reject(new Error("not used"));
  }
  override albums() {
    return Promise.reject(new Error("not used"));
  }
  /** The tagging album's size for the progress: a value, a library error, or (null) not asked for in that test. */
  albumAnswer: { name: string; assetCount: number } | ImmichApiError | null =
    null;
  albumAsked: string[] = [];
  override album(id: string) {
    this.albumAsked.push(id);
    const answer = this.albumAnswer;
    if (answer === null) return Promise.reject(new Error("not used"));
    if (answer instanceof ImmichApiError) return Promise.reject(answer);
    return Promise.resolve({
      id,
      description: null,
      updatedAt: null,
      ...answer,
    });
  }
  /**
   * The tagging album gate: A, B and GONE are in ALBUM (and in another one), OUTSIDE only in the other; anything else in none, as Immich
   * answers for an id it does not have. `albumError` makes the library fail to answer.
   */
  albumError: ImmichApiError | null = null;
  albumsAsked: string[] = [];
  override albumsOfAsset(id: string) {
    this.albumsAsked.push(id);
    if (this.albumError) return Promise.reject(this.albumError);
    if ([A, B, GONE].includes(id)) return Promise.resolve([OTHER_ALBUM, ALBUM]);
    if (id === OUTSIDE) return Promise.resolve([OTHER_ALBUM]);
    return Promise.resolve([]);
  }
  override createSharedLink() {
    return Promise.reject(new Error("not used"));
  }
  override deleteSharedLink() {
    return Promise.reject(new Error("not used"));
  }
  override searchByPath() {
    return Promise.reject(new Error("not used"));
  }
  override assetSource() {
    return Promise.reject(new Error("not used"));
  }
  /** The library's status for a missing thumbnail, by picture: 404 is "not made yet" (acrobot 69676), 400 "not for this key". */
  thumbnailStatus = new Map<string, number>();
  override thumbnail(id: string, size: "thumbnail" | "preview") {
    this.asked.push(`${id}:${size}`);
    const image = this.images.get(id);
    return image
      ? Promise.resolve(image)
      : Promise.reject(
          new ImmichApiError("not_found", "gone", this.thumbnailStatus.get(id)),
        );
  }
}

const TAGS: TaggerTag[] = [
  { kind: "TAXON", key: "ACROPORA", level: "GENUS", confidence: "HIGH" },
  { kind: "SCENE", key: "CLOSE_UP", level: null, confidence: "MEDIUM" },
];

class FakeTagger implements MediaTagger {
  calls: MediaTaggerInput[] = [];
  answer: MediaTaggerAnswer = {
    kind: "ANSWER",
    tags: TAGS,
    dropped: 1,
    droppedKeys: ["taxa:NOT_ON_LIST:ZEBRASOMA_KITALALT"],
    model: "gpt-5.1",
    promptVersion: "media-tags/v1",
    usage: { inputTokens: 812, outputTokens: 95 },
  };
  tag(input: MediaTaggerInput) {
    this.calls.push(input);
    return Promise.resolve(this.answer);
  }
}

const setup = (
  tagger: MediaTagger | null = new FakeTagger(),
  albumId: string | null = ALBUM,
) => {
  const tags = new FakeTags();
  const immich = new FakeImmich();
  return {
    tags,
    immich,
    tagger,
    service: new MediaTagService(tags, immich, tagger, albumId),
  };
};

describe("MediaTagService: a person's tags and the turned-down AI tags", () => {
  it("adds a person's tag from the list, with the taxon's level from the list; twice is one; a key off the list is a 400", async () => {
    const { service } = setup();
    const first = await service.add(
      A,
      { kind: "TAXON", key: "ACROPORA_TENUIS" },
      "u1",
    );
    assert.deepEqual(first, {
      tag: {
        id: "t1",
        kind: "TAXON",
        key: "ACROPORA_TENUIS",
        level: "SPECIES",
        confidence: null,
        source: "HUMAN",
        rejected: false,
      },
      created: true,
    });
    assert.equal(
      (await service.add(A, { kind: "TAXON", key: "ACROPORA_TENUIS" }, "u1"))
        .created,
      false,
    );
    assert.equal(
      (await service.add(A, { kind: "EQUIPMENT", key: "LEHABZO" }, "u1")).tag
        .level,
      null,
    );
    await assert.rejects(
      service.add(A, { kind: "TAXON", key: "ACROPORA_KITALALT" }, "u1"),
      BadRequestException,
    );
    await assert.rejects(
      service.add(A, { kind: "EQUIPMENT", key: "ACROPORA" }, "u1"),
      BadRequestException,
    );
  });

  it("an AI tag is turned down and restored, never deleted; a person's tag is deleted, never turned down", async () => {
    const { service, tags } = setup();
    tags.rows.push({
      id: "ai1",
      assetId: A,
      kind: "TAXON",
      key: "ACROPORA",
      level: "GENUS",
      confidence: "HIGH",
      source: "AI",
      rejectedAt: null,
    });
    const { tag } = await service.add(A, { kind: "SCENE", key: "SHOP" }, "u1");
    assert.equal(
      (await service.setRejected(A, "ai1", true, "u1")).rejected,
      true,
    );
    assert.equal(
      (await service.forAsset(A)).find((t) => t.id === "ai1")?.rejected,
      true,
    );
    assert.equal(
      (await service.setRejected(A, "ai1", false, "u1")).rejected,
      false,
    );
    await assert.rejects(
      service.setRejected(A, tag.id, true, "u1"),
      BadRequestException,
    );
    await assert.rejects(service.remove(A, "ai1"), BadRequestException);
    await service.remove(A, tag.id);
    assert.deepEqual(
      (await service.forAsset(A)).map((t) => t.id),
      ["ai1"],
    );
  });

  it("a tag id of another picture is a 404 here, and changes nothing there", async () => {
    const { service, tags } = setup();
    tags.rows.push({
      id: "ai1",
      assetId: A,
      kind: "TAXON",
      key: "ACROPORA",
      level: "GENUS",
      confidence: "HIGH",
      source: "AI",
      rejectedAt: null,
    });
    await assert.rejects(
      service.setRejected(B, "ai1", true, "u1"),
      NotFoundException,
    );
    await assert.rejects(service.remove(B, "ai1"), NotFoundException);
    assert.equal(tags.rows[0]!.rejectedAt, null);
  });
});

describe("MediaTagService.run", () => {
  const RUN = {
    assetIds: [A],
    imageSize: "preview" as const,
    detail: "low" as const,
  };

  it("without the AI service it says so (503), and more than one picture a request is a 400", async () => {
    await assert.rejects(
      setup(null).service.run(RUN, "u1"),
      ServiceUnavailableException,
    );
    const ids = Array.from(
      { length: 2 },
      (_, i) => `00000000-0000-4000-8000-00000000000${i}`,
    );
    await assert.rejects(
      setup().service.run({ ...RUN, assetIds: ids }, "u1"),
      BadRequestException,
    );
  });

  it("droppedKeys: the run row and the run item carry what the answer dropped, and nothing of it is applied as a tag; a refused or failed call has none", async () => {
    const { service, tags } = setup();
    const result = await service.run(RUN, "u1");
    assert.deepEqual(result.items[0]!.droppedKeys, [
      "taxa:NOT_ON_LIST:ZEBRASOMA_KITALALT",
    ]);
    assert.deepEqual(tags.runs[0]!.droppedKeys, [
      "taxa:NOT_ON_LIST:ZEBRASOMA_KITALALT",
    ]);
    assert.deepEqual(tags.applied, [{ assetId: A, tags: TAGS }]);
    assert.ok(!JSON.stringify(tags.applied).includes("KITALALT"));
    const refused = setup();
    (refused.tagger as FakeTagger).answer = {
      kind: "REFUSED",
      refusal: "NOT_JSON",
      model: "gpt-5.1",
      promptVersion: "media-tags/v1",
      usage: null,
    };
    const out = await refused.service.run(RUN, "u1");
    assert.deepEqual(
      [out.items[0]!.droppedKeys, refused.tags.runs[0]!.droppedKeys],
      [[], []],
    );
  });

  it("taxa: the run item carries THIS call's taxon tags with their confidence, applied or not; a refused call has none (card ce7a1796)", async () => {
    const dry = setup();
    const out = await dry.service.run({ ...RUN, apply: false }, "u1");
    assert.deepEqual(
      out.items[0]!.taxa,
      TAGS.filter((t) => t.kind === "TAXON").map((t) => ({
        key: t.key,
        level: t.level,
        confidence: t.confidence,
      })),
    );
    assert.ok(out.items[0]!.taxa.length > 0);
    assert.deepEqual(dry.tags.applied, []); // a dry run applied nothing, and the item still has the answer's taxa
    const refused = setup();
    (refused.tagger as FakeTagger).answer = {
      kind: "REFUSED",
      refusal: "NOT_JSON",
      model: "gpt-5.1",
      promptVersion: "media-tags/v1",
      usage: null,
    };
    assert.deepEqual((await refused.service.run(RUN, "u1")).items[0]!.taxa, []);
  });

  it("the run's promptVariant reaches the tagger, and a run without one sends none (card ce7a1796)", async () => {
    const plain = setup();
    await plain.service.run(RUN, "u1");
    const v2 = setup();
    await v2.service.run({ ...RUN, promptVariant: "v2" }, "u1");
    assert.deepEqual(
      [
        (plain.tagger as FakeTagger).calls.map((c) => c.promptVariant),
        (v2.tagger as FakeTagger).calls.map((c) => c.promptVariant),
      ],
      [[undefined], ["v2"]],
    );
  });

  it("DONE: the picture in the asked size goes to the tagger, the tags are applied, the run row has tokens, time and keys", async () => {
    const { service, tags, immich, tagger } = setup();
    const result = await service.run(RUN, "u1");
    assert.deepEqual(immich.asked, [`${A}:preview`]);
    assert.deepEqual(
      (tagger as FakeTagger).calls.map((c) => [c.contentType, c.detail]),
      [["image/jpeg", "low"]],
    );
    assert.deepEqual(tags.applied, [{ assetId: A, tags: TAGS }]);
    assert.equal(tags.runs.length, 1);
    const run = tags.runs[0]!;
    assert.deepEqual(
      [
        run.status,
        run.model,
        run.promptVersion,
        run.imageSize,
        run.detail,
        run.inputTokens,
        run.outputTokens,
        run.applied,
        run.errorCode,
        run.answerKeys,
        run.createdById,
      ],
      [
        "DONE",
        "gpt-5.1",
        "media-tags/v1",
        "preview",
        "low",
        812,
        95,
        true,
        "DROPPED_1",
        ["TAXON:ACROPORA", "SCENE:CLOSE_UP"],
        "u1",
      ],
    );
    assert.ok(typeof run.ms === "number" && run.ms >= 0);
    assert.deepEqual(
      [
        result.model,
        result.items[0]!.status,
        result.items[0]!.tags,
        result.items[0]!.inputTokens,
      ],
      ["gpt-5.1", "DONE", 2, 812],
    );
  });

  it("the same size and detail again is SKIPPED without a call; force calls again; another size is its own run", async () => {
    const { service, tagger } = setup();
    await service.run(RUN, "u1");
    const again = await service.run(RUN, "u1");
    assert.deepEqual(
      [again.items[0]!.status, again.items[0]!.errorCode],
      ["SKIPPED", "ALREADY_TAGGED"],
    );
    assert.equal((tagger as FakeTagger).calls.length, 1);
    await service.run({ ...RUN, force: true }, "u1");
    await service.run({ ...RUN, imageSize: "thumbnail" }, "u1");
    assert.equal((tagger as FakeTagger).calls.length, 3);
  });

  it("apply: false records the answer on the run row and writes no tag", async () => {
    const { service, tags } = setup();
    await service.run({ ...RUN, apply: false }, "u1");
    assert.deepEqual(tags.applied, []);
    assert.deepEqual(
      [tags.runs[0]!.applied, tags.runs[0]!.answerKeys.length],
      [false, 2],
    );
  });

  it("a picture Immich does not have and one the AI does not read are SKIPPED without a call, and cost nothing of the ceiling", async () => {
    const { service, tagger } = setup();
    const result = {
      items: [
        ...(await service.run({ ...RUN, assetIds: [GONE] }, "u1")).items,
        ...(await service.run({ ...RUN, assetIds: [B] }, "u1")).items,
        ...(await service.run({ ...RUN, assetIds: [A] }, "u1")).items,
      ],
    };
    assert.deepEqual(
      result.items.map((i) => [i.status, i.errorCode]),
      [
        ["SKIPPED", "IMMICH_NOT_FOUND"],
        ["SKIPPED", "UNSUPPORTED_IMAGE"],
        ["DONE", null],
      ],
    );
    assert.equal((tagger as FakeTagger).calls.length, 1);
  });

  it("PREVIEW_NOT_READY (acrobot 69676): a picture of the tagging album whose thumbnail the library answers with 404 is skipped as not ready, with no run row and no call; a 400 stays IMMICH_NOT_FOUND", async () => {
    const { service, tagger, tags, immich } = setup();
    (immich as FakeImmich).thumbnailStatus.set(GONE, 404);
    const notReady = await service.run({ ...RUN, assetIds: [GONE] }, "u1");
    assert.deepEqual(
      notReady.items.map((i) => [i.status, i.errorCode]),
      [["SKIPPED", "PREVIEW_NOT_READY"]],
    );
    (immich as FakeImmich).thumbnailStatus.set(GONE, 400);
    const denied = await service.run({ ...RUN, assetIds: [GONE] }, "u1");
    assert.deepEqual(
      denied.items.map((i) => [i.status, i.errorCode]),
      [["SKIPPED", "IMMICH_NOT_FOUND"]],
    );
    assert.equal((tagger as FakeTagger).calls.length, 0);
    assert.equal(
      tags.runs.length,
      0,
      "no run row: the next round sends it again",
    );
  });

  it("THE ALBUM GATE (os-mediatar-cimkezes-arc-szuro): a picture outside the tagging album is SKIPPED as NOT_IN_TAGGING_ALBUM, even forced; no thumbnail is fetched, no call is made, nothing is written", async () => {
    const { service, tagger, tags, immich } = setup();
    for (const force of [false, true]) {
      const { items } = await service.run(
        { ...RUN, assetIds: [OUTSIDE], force },
        "u1",
      );
      assert.deepEqual(
        items.map((i) => [i.status, i.errorCode]),
        [["SKIPPED", "NOT_IN_TAGGING_ALBUM"]],
      );
    }
    assert.equal((tagger as FakeTagger).calls.length, 0);
    assert.deepEqual(immich.asked, []);
    assert.deepEqual([tags.runs.length, tags.applied.length], [0, 0]);
    // and the same picture goes once it is in the album: the gate is the album, nothing else
    const { items } = await service.run({ ...RUN, assetIds: [A] }, "u1");
    assert.equal(items[0]!.status, "DONE");
  });

  it("fail-closed: a library that cannot say which albums a picture is in sends nothing; that picture is SKIPPED with the library's code", async () => {
    const { service, tagger, immich } = setup();
    immich.albumError = new ImmichApiError("unreachable", "down");
    const { items } = await service.run({ ...RUN, assetIds: [A] }, "u1");
    assert.deepEqual(
      items.map((i) => [i.status, i.errorCode]),
      [["SKIPPED", "IMMICH_UNREACHABLE"]],
    );
    assert.equal((tagger as FakeTagger).calls.length, 0);
    assert.deepEqual(immich.asked, []);
  });

  it("no tagging album set: a run is refused as 503 no_tagging_album before any picture is looked at", async () => {
    const { service, tagger, immich } = setup(new FakeTagger(), null);
    await assert.rejects(
      service.run(RUN, "u1"),
      (e: Error) =>
        e instanceof ServiceUnavailableException &&
        (e.getResponse() as { code: string }).code === "no_tagging_album",
    );
    assert.equal((tagger as FakeTagger).calls.length, 0);
    assert.deepEqual([immich.asked, immich.albumsAsked], [[], []]);
  });

  it("a refusal and an unavailable AI are their pictures' rows, with what is known of the cost", async () => {
    const tagger = new FakeTagger();
    const { service, tags } = setup(tagger);
    tagger.answer = {
      kind: "REFUSED",
      refusal: "NOT_JSON",
      model: "gpt-5.1",
      promptVersion: "media-tags/v1",
      usage: { inputTokens: 800, outputTokens: 4 },
    };
    const refused = await service.run(RUN, "u1");
    tagger.answer = {
      kind: "UNAVAILABLE",
      reason: "HTTP 502 provider 400 invalid_request_error",
    };
    const failed = await service.run({ ...RUN, imageSize: "thumbnail" }, "u1");
    assert.deepEqual(
      [
        refused.items[0]!.status,
        refused.items[0]!.errorCode,
        refused.items[0]!.inputTokens,
      ],
      ["REFUSED", "NOT_JSON", 800],
    );
    assert.deepEqual(
      [failed.items[0]!.status, failed.items[0]!.errorCode],
      ["FAILED", "HTTP 502 provider 400 invalid_request_error"],
    );
    assert.deepEqual(
      tags.runs.map((r) => [r.status, r.model, r.applied]),
      [
        ["REFUSED", "gpt-5.1", false],
        ["FAILED", "unknown", false],
      ],
    );
    assert.deepEqual(tags.applied, []);
  });
});

describe("MediaTagService: the daily ceiling", () => {
  const RUN = {
    assetIds: [A],
    imageSize: "preview" as const,
    detail: "low" as const,
  };

  it("RATE-LIMITED (card 9fdd6c73): the AI service's per-minute 429 gives the day's call back, writes no run row (the picture's failures do not grow) and is a 429 ai_rate_limited to the caller", async () => {
    const tagger = new FakeTagger();
    const { service, tags } = setup(tagger);
    const day = budapestDay(new Date());
    tags.usage.set(day, { calls: 5, inputTokens: 0, outputTokens: 0 });
    tagger.answer = { kind: "RATE_LIMITED", retryAfterSeconds: 60 };
    await assert.rejects(service.run(RUN, "u1"), (error: unknown) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), 429);
      assert.deepEqual(
        (error.getResponse() as { code: string; retryAfterSeconds: number })
          .code,
        "ai_rate_limited",
      );
      assert.equal(
        (error.getResponse() as { retryAfterSeconds: number })
          .retryAfterSeconds,
        60,
      );
      return true;
    });
    assert.equal(tagger.calls.length, 1, "the service was asked once");
    assert.deepEqual(tags.runs, [], "no run row: no FAILED, no failures");
    assert.equal(tags.usage.get(day)!.calls, 5, "the call was given back");
  });

  it("CEILING: a call is counted before it is made; at the ceiling the next is a 429 daily_limit and no call goes out", async () => {
    const { service, tags, tagger } = setup();
    const day = budapestDay(new Date());
    tags.usage.set(day, {
      calls: MEDIA_TAGGING_DAILY_CALL_LIMIT - 1,
      inputTokens: 0,
      outputTokens: 0,
    });
    await service.run(RUN, "u1");
    assert.deepEqual(tags.usage.get(day), {
      calls: MEDIA_TAGGING_DAILY_CALL_LIMIT,
      inputTokens: 812,
      outputTokens: 95,
    });
    await assert.rejects(
      service.run({ ...RUN, force: true }, "u1"),
      (error: unknown) => {
        assert.ok(error instanceof HttpException);
        assert.equal(error.getStatus(), 429);
        assert.equal(
          (error.getResponse() as { code: string }).code,
          "daily_limit",
        );
        return true;
      },
    );
    assert.equal((tagger as FakeTagger).calls.length, 1);
    assert.deepEqual(await service.usageToday(new Date(), {}), {
      calls: MEDIA_TAGGING_DAILY_CALL_LIMIT,
      inputTokens: 812,
      outputTokens: 95,
      day,
      limit: MEDIA_TAGGING_DAILY_CALL_LIMIT,
      scheduledDaily: null,
    });
  });

  it("the scheduled rounds' share is said beside the ceiling: the env's number when the schedule is on, 50 when empty, null when off", async () => {
    const { service } = setup();
    const share = async (env: NodeJS.ProcessEnv) =>
      (await service.usageToday(new Date(), env)).scheduledDaily;
    assert.equal(
      await share({
        MEDIA_TAGGING_ENABLED: "true",
        MEDIA_TAGGING_DAILY_IMAGES: "100",
      }),
      100,
    );
    assert.equal(await share({ MEDIA_TAGGING_ENABLED: "true" }), 50);
    assert.equal(
      await share({
        MEDIA_TAGGING_ENABLED: "false",
        MEDIA_TAGGING_DAILY_IMAGES: "100",
      }),
      null,
    );
    assert.equal(
      await share({
        MEDIA_TAGGING_ENABLED: "true",
        MEDIA_TAGGING_DAILY_IMAGES: "5000",
      }),
      null,
    );
  });

  it("the day is Budapest's: 23:30 UTC on a winter day is already the next day there", () => {
    assert.equal(budapestDay(new Date("2026-12-07T22:59:00Z")), "2026-12-07");
    assert.equal(budapestDay(new Date("2026-12-07T23:30:00Z")), "2026-12-08");
  });
});

describe("the tag DTOs", () => {
  const errors = async (cls: new () => object, body: object) =>
    (await validate(plainToInstance(cls, body))).length;

  it("a key is UPPER_SNAKE and the kind one of five; a run is one to five UUIDs, a known size and detail", async () => {
    assert.equal(
      await errors(MediaTagAddDto, { kind: "TAXON", key: "ACROPORA" }),
      0,
    );
    assert.ok(
      (await errors(MediaTagAddDto, { kind: "TAXON", key: "acropora" })) > 0,
    );
    assert.ok(
      (await errors(MediaTagAddDto, { kind: "PRODUCT", key: "X" })) > 0,
    );
    assert.equal(
      await errors(MediaTaggingRunDto, {
        assetIds: [A],
        imageSize: "preview",
        detail: "low",
      }),
      0,
    );
    assert.ok(
      (await errors(MediaTaggingRunDto, {
        assetIds: [],
        imageSize: "preview",
        detail: "low",
      })) > 0,
    );
    assert.ok(
      (await errors(MediaTaggingRunDto, {
        assetIds: ["nem-uuid"],
        imageSize: "preview",
        detail: "low",
      })) > 0,
    );
    assert.ok(
      (await errors(MediaTaggingRunDto, {
        assetIds: [A],
        imageSize: "fullsize",
        detail: "low",
      })) > 0,
    );
    assert.ok(
      (await errors(MediaTaggingRunDto, {
        assetIds: Array(6).fill(A),
        imageSize: "preview",
        detail: "auto",
      })) > 0,
    );
    // the instruction variant (card ce7a1796): v1 and v2 or none; anything else is refused
    const withVariant = (promptVariant: unknown) =>
      errors(MediaTaggingRunDto, {
        assetIds: [A],
        imageSize: "preview",
        detail: "low",
        promptVariant,
      });
    assert.deepEqual(
      [
        await withVariant("v1"),
        await withVariant("v2"),
        await withVariant(undefined),
      ],
      [0, 0, 0],
    );
    for (const bad of ["v3", "V2", "", 2, ["v2"]])
      assert.ok((await withVariant(bad)) > 0, JSON.stringify(bad));
    // null is absence for @IsOptional: the run then sends no variant, which is the default
    assert.equal(await withVariant(null), 0);
  });
});

describe("MediaTagService.progress (task mediatar-cimkezes-allapot)", () => {
  const run = (assetId: string, status: string) =>
    ({
      assetId,
      status,
      imageSize: "preview",
      detail: "low",
    }) as unknown as MediaTaggingRunRow;

  it("the album's size minus the distinct pictures the AI finished with (DONE or REFUSED, any size); a FAILED one is not done", async () => {
    const { service, tags, immich } = setup();
    tags.runs.push(
      run(A, "DONE"),
      run(A, "REFUSED"),
      run(B, "REFUSED"),
      run(GONE, "FAILED"),
    );
    immich.albumAnswer = { name: "Címkézésre", assetCount: 120 };
    assert.deepEqual(await service.progress(), {
      albumSet: true,
      albumName: "Címkézésre",
      albumAssetCount: 120,
      processed: 2,
      remaining: 118,
      libraryError: null,
      albums: [{ albumId: ALBUM, name: "Címkézésre", assetCount: 120 }],
    });
    assert.deepEqual(immich.albumAsked, [ALBUM]);
  });

  it("never a negative remainder (pictures taken out of the album after their run)", async () => {
    const { service, tags, immich } = setup();
    tags.runs.push(run(A, "DONE"), run(B, "DONE"));
    immich.albumAnswer = { name: "x", assetCount: 1 };
    const progress = await service.progress();
    assert.equal(progress.albumSet && progress.remaining, 0);
  });

  it("a library that cannot answer gives its code and no count; no album set asks the library nothing", async () => {
    const failing = setup();
    failing.immich.albumAnswer = new ImmichApiError("unreachable", "down");
    assert.deepEqual(await failing.service.progress(), {
      albumSet: true,
      albumName: null,
      albumAssetCount: null,
      processed: 0,
      remaining: null,
      libraryError: "unreachable",
      albums: [{ albumId: ALBUM, name: null, assetCount: null }],
    });
    const none = setup(new FakeTagger(), null);
    assert.deepEqual(await none.service.progress(), {
      albumSet: false,
      processed: 0,
    });
    assert.deepEqual(none.immich.albumAsked, []);
  });
});

/*
  THE GATE ON SEVERAL ALBUMS (task os-mediatar-cimkezes-albumok). RED when: a picture of a switched-on second album is refused; a picture of a
  switched-off album is sent, or is called "not in a tagging album" instead of "switched off"; an album switched off mid-run still sends
  its next picture; the default album stops counting as ON once another album is switched.
*/
describe("MediaTagService: the gate on the switched-on albums", () => {
  const RUN = {
    assetIds: [A],
    imageSize: "preview" as const,
    detail: "low" as const,
  };
  class MemoryStore extends MediaTaggingAlbumStore {
    rows: MediaTaggingAlbumRow[] = [];
    list() {
      return Promise.resolve(this.rows.map((r) => ({ ...r })));
    }
    set(row: Omit<MediaTaggingAlbumRow, "changedAt">) {
      const saved = { ...row, changedAt: new Date("2026-12-11T11:00:00Z") };
      this.rows = [
        ...this.rows.filter((r) => r.albumId !== row.albumId),
        saved,
      ];
      return Promise.resolve(saved);
    }
  }
  const switched = (
    albumId: string,
    enabled: boolean,
  ): MediaTaggingAlbumRow => ({
    albumId,
    enabled,
    albumName: null,
    changedById: "u1",
    reason: "proba",
    changedAt: new Date("2026-12-11T10:00:00Z"),
  });
  const build = (rows: MediaTaggingAlbumRow[]) => {
    const tags = new FakeTags();
    const immich = new FakeImmich();
    const tagger = new FakeTagger();
    const store = new MemoryStore();
    store.rows = rows;
    const albums = new MediaTaggingAlbums(store, immich, {
      defaultAlbumId: ALBUM,
      uploadAlbumId: OTHER_ALBUM,
    });
    return {
      tags,
      immich,
      tagger,
      store,
      service: new MediaTagService(tags, immich, tagger, ALBUM, albums),
    };
  };

  it("a picture of a switched-on second album goes; the default album stays ON beside it", async () => {
    const { service } = build([switched(OTHER_ALBUM, true)]);
    const statuses = [];
    for (const assetId of [OUTSIDE, A])
      statuses.push(
        (await service.run({ ...RUN, assetIds: [assetId] }, "u1")).items[0]!
          .status,
      );
    assert.deepEqual(statuses, ["DONE", "DONE"]);
  });

  it("a picture only in a switched-off album is SKIPPED as TAGGING_ALBUM_OFF, one in no switched album as NOT_IN_TAGGING_ALBUM", async () => {
    const { service, tagger } = build([switched(OTHER_ALBUM, false)]);
    const { items } = await service.run({ ...RUN, assetIds: [OUTSIDE] }, "u1");
    assert.deepEqual(
      items.map((i) => [i.status, i.errorCode]),
      [["SKIPPED", "TAGGING_ALBUM_OFF"]],
    );
    const off = build([]);
    const none = await off.service.run({ ...RUN, assetIds: [OUTSIDE] }, "u1");
    assert.deepEqual(
      none.items.map((i) => [i.status, i.errorCode]),
      [["SKIPPED", "NOT_IN_TAGGING_ALBUM"]],
    );
    assert.equal(tagger.calls.length, 0);
  });

  it("the default album switched off: its pictures stop, and with nothing ON a run is refused", async () => {
    const { service } = build([switched(ALBUM, false)]);
    await assert.rejects(
      service.run({ ...RUN, assetIds: [A] }, "u1"),
      (e: Error) =>
        e instanceof ServiceUnavailableException &&
        (e.getResponse() as { code: string }).code === "no_tagging_album",
    );
  });

  it("an album switched off between two pictures stops the next one (the gate reads the switches at every send; the round runs one picture a run)", async () => {
    const built = build([switched(OTHER_ALBUM, true)]);
    const first = await built.service.run({ ...RUN, assetIds: [A] }, "u1");
    built.store.rows = [switched(OTHER_ALBUM, true), switched(ALBUM, false)];
    // A is in ALBUM (now off) and OTHER_ALBUM (on): it still goes (forced: it was done a moment ago); OUTSIDE is only in OTHER_ALBUM
    const second = await built.service.run(
      { ...RUN, assetIds: [A], force: true },
      "u1",
    );
    built.store.rows = [switched(OTHER_ALBUM, false), switched(ALBUM, false)];
    await assert.rejects(
      built.service.run({ ...RUN, assetIds: [OUTSIDE] }, "u1"),
      (e: Error) => e instanceof ServiceUnavailableException,
    );
    built.store.rows = [switched(OTHER_ALBUM, false)];
    const third = await built.service.run(
      { ...RUN, assetIds: [OUTSIDE] },
      "u1",
    );
    assert.deepEqual(
      [first, second, third].map((r) => [
        r.items[0]!.status,
        r.items[0]!.errorCode,
      ]),
      [
        ["DONE", null],
        ["DONE", null],
        ["SKIPPED", "TAGGING_ALBUM_OFF"],
      ],
    );
  });
});
