import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { Logger } from "@nestjs/common";

import { ImmichApiError } from "./immich-api.error.js";
import {
  ImmichHttpClient,
  searchRequest,
  toMediaAsset,
} from "./immich-http.client.js";

const KEY = "sup3r-secret-key-value";
const CONFIG = {
  apiUrl: "http://immich.internal:2283/api",
  apiKey: KEY,
  timeoutMs: 5000,
};
const ID = "0b6f3b8e-1c2d-4e5f-8a9b-0123456789ab";

/** An asset shaped like Immich's AssetResponseDto (v3.4.2): the required fields, and the exif block `withExif` brings. */
const asset = (over: Record<string, unknown> = {}) => ({
  id: ID,
  checksum: "x",
  createdAt: "2026-11-01T10:00:00.000Z",
  duration: null,
  fileCreatedAt: "2026-11-01T10:00:00.000Z",
  fileModifiedAt: "2026-11-01T10:00:00.000Z",
  hasMetadata: true,
  height: 3024,
  isArchived: false,
  isEdited: false,
  isFavorite: true,
  isOffline: false,
  isTrashed: false,
  localDateTime: "2026-11-01T11:00:00.000Z",
  originalFileName: "Acropora_001.jpg",
  originalPath: "/usr/src/app/upload/secret/path.jpg",
  ownerId: ID,
  thumbhash: "abc",
  type: "IMAGE",
  updatedAt: "2026-11-01T10:00:00.000Z",
  visibility: "timeline",
  width: 4032,
  exifInfo: {
    city: "Budapest",
    country: "Magyarorszag",
    description: "frag",
    fileSizeInByte: 4_100_000,
  },
  ...over,
});

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fake(
  responses: Array<{ status?: number; json?: unknown; text?: string } | Error>,
) {
  const calls: Call[] = [];
  let n = 0;
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: String(init.method),
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const r = responses[Math.min(n++, responses.length - 1)]!;
    if (r instanceof Error) throw r;
    const status = r.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (r.text !== undefined) throw new SyntaxError("not json");
        return r.json;
      },
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const page = (items: unknown[], over: Record<string, unknown> = {}) => ({
  json: {
    albums: { count: 0, facets: [], items: [], total: 0 },
    assets: {
      count: items.length,
      facets: [],
      items,
      nextCursor: "",
      nextPage: null,
      total: items.length,
      ...over,
    },
  },
});

describe("searchRequest: the exact property names of Immich's SmartSearchDto and MetadataSearchDto", () => {
  it("a text search is a smart search with query, page, size and withExif", () => {
    const r = searchRequest({ text: "  acropora  ", page: 2, size: 20 });
    assert.equal(r.path, "/search/smart");
    assert.deepEqual(r.body, {
      page: 2,
      size: 20,
      withExif: true,
      query: "acropora",
    });
  });

  it("without a text it is a metadata search, newest first, with the file name and the filters under Immich's names", () => {
    const r = searchRequest({
      fileName: " IMG_1 ",
      type: "VIDEO",
      takenAfter: "2026-01-01T00:00:00Z",
      takenBefore: "2026-02-01",
      city: " Szeged ",
      country: "Magyarorszag",
      albumIds: [ID],
    });
    assert.equal(r.path, "/search/metadata");
    assert.deepEqual(r.body, {
      page: 1,
      size: 50,
      withExif: true,
      type: "VIDEO",
      takenAfter: "2026-01-01T00:00:00.000Z",
      takenBefore: "2026-02-01T00:00:00.000Z",
      city: "Szeged",
      country: "Magyarorszag",
      albumIds: [ID],
      originalFileName: "IMG_1",
      order: "desc",
    });
  });

  it("an empty text is not a smart search; empty filters are dropped, not sent as empty strings", () => {
    const r = searchRequest({ text: "   ", city: "  ", fileName: "" });
    assert.equal(r.path, "/search/metadata");
    assert.ok(
      !("city" in r.body) &&
        !("originalFileName" in r.body) &&
        !("query" in r.body),
    );
  });

  it("a bad page, size, type, date or album id is INVALID_QUERY, never a silently dropped filter", () => {
    const bad = [
      { page: 0 },
      { page: 1.5 },
      { size: 0 },
      { size: 201 },
      { type: "PICTURE" as never },
      { takenAfter: "last week" },
      { takenBefore: "2026-13-45" },
      { albumIds: ["not-a-uuid"] },
    ];
    for (const q of bad) {
      assert.throws(
        () => searchRequest(q),
        (e: Error) => e instanceof ImmichApiError && e.code === "INVALID_QUERY",
        JSON.stringify(q),
      );
    }
  });
});

describe("toMediaAsset: only what the Mediatar keeps", () => {
  it("maps the fields, with the exif block, and does not carry the NAS path or the owner", () => {
    const a = toMediaAsset(asset({ type: "VIDEO", duration: 12500 }));
    assert.deepEqual(a, {
      id: ID,
      type: "VIDEO",
      fileName: "Acropora_001.jpg",
      takenLocal: "2026-11-01T11:00:00.000Z",
      width: 4032,
      height: 3024,
      durationMs: 12500,
      fileSizeBytes: 4_100_000,
      city: "Budapest",
      country: "Magyarorszag",
      description: "frag",
      isFavorite: true,
      isOffline: false,
    });
    assert.ok(!JSON.stringify(a).includes("/usr/src/app"));
  });

  it("a missing exif block gives nulls, not a failure", () => {
    const a = toMediaAsset(
      asset({ exifInfo: undefined, width: null, height: null }),
    );
    assert.deepEqual(
      [a.city, a.country, a.description, a.fileSizeBytes, a.width, a.height],
      [null, null, null, null, null, null],
    );
  });

  it("an asset without a valid id, a name, a known type or a time is RESPONSE_INVALID", () => {
    for (const over of [
      { id: "x" },
      { id: undefined },
      { originalFileName: "" },
      { type: "GIF" },
      { type: undefined },
      { localDateTime: undefined },
    ])
      assert.throws(
        () => toMediaAsset(asset(over)),
        (e: Error) =>
          e instanceof ImmichApiError && e.code === "RESPONSE_INVALID",
        JSON.stringify(over),
      );
    assert.throws(() => toMediaAsset(null), ImmichApiError);
    assert.throws(() => toMediaAsset([]), ImmichApiError);
  });
});

describe("ImmichHttpClient.search", () => {
  it("posts to the smart search with the key in x-api-key and the body as JSON, and maps the answer", async () => {
    const f = fake([page([asset()], { nextPage: "2", total: 120 })]);
    const result = await new ImmichHttpClient(CONFIG, f.impl).search({
      text: "acropora",
      page: 1,
      size: 1,
    });
    assert.equal(f.calls.length, 1);
    assert.equal(
      f.calls[0]!.url,
      "http://immich.internal:2283/api/search/smart",
    );
    assert.equal(f.calls[0]!.method, "POST");
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
    assert.equal(f.calls[0]!.headers["content-type"], "application/json");
    assert.deepEqual(f.calls[0]!.body, {
      page: 1,
      size: 1,
      withExif: true,
      query: "acropora",
    });
    assert.equal(result.items.length, 1);
    assert.deepEqual([result.total, result.page, result.nextPage], [120, 1, 2]);
  });

  it("the last page has nextPage null (Immich sends null or an empty text)", async () => {
    for (const nextPage of [null, "", "abc"]) {
      const f = fake([page([asset()], { nextPage })]);
      const r = await new ImmichHttpClient(CONFIG, f.impl).search({});
      assert.equal(r.nextPage, null, String(nextPage));
    }
  });

  it("an answer without assets.items or assets.total is RESPONSE_INVALID", async () => {
    for (const json of [
      {},
      { assets: {} },
      { assets: { items: [] } },
      { assets: { items: "x", total: 1 } },
      null,
      "x",
    ]) {
      const f = fake([{ json }]);
      await assert.rejects(
        new ImmichHttpClient(CONFIG, f.impl).search({}),
        (e: Error) =>
          e instanceof ImmichApiError && e.code === "RESPONSE_INVALID",
      );
    }
  });

  it("maps HTTP and transport failures to codes, and none of the messages carries the key", async () => {
    const cases: Array<[Parameters<typeof fake>[0][number], string]> = [
      [{ status: 401, json: {} }, "UNAUTHORIZED"],
      [{ status: 403, json: {} }, "FORBIDDEN"],
      [{ status: 400, json: {} }, "HTTP_4XX"],
      [{ status: 404, json: {} }, "HTTP_4XX"],
      [{ status: 500, json: {} }, "HTTP_5XX"],
      [{ status: 503, json: {} }, "HTTP_5XX"],
      [new TypeError("fetch failed"), "NETWORK_FAILED"],
      [
        Object.assign(new Error("The operation was aborted due to timeout"), {
          name: "TimeoutError",
        }),
        "TIMEOUT",
      ],
      [{ text: "<html>" }, "RESPONSE_INVALID"],
    ];
    for (const [response, expected] of cases) {
      const f = fake([response]);
      await assert.rejects(
        new ImmichHttpClient(CONFIG, f.impl).search({}),
        (e: Error) => {
          assert.ok(e instanceof ImmichApiError);
          assert.equal(e.code, expected);
          assert.ok(
            !e.message.includes(KEY) && !String(e.detail).includes(KEY),
            "the key must not be in the error",
          );
          return true;
        },
        expected,
      );
    }
  });

  it("the log lines of a failure do not carry the key either", async () => {
    const warn = mock.method(Logger.prototype, "warn", () => undefined);
    try {
      await assert.rejects(
        new ImmichHttpClient(
          CONFIG,
          fake([{ status: 403, json: {} }]).impl,
        ).search({}),
      );
      await assert.rejects(
        new ImmichHttpClient(
          CONFIG,
          fake([new TypeError("fetch failed " + KEY)]).impl,
        ).search({}),
      );
      assert.ok(warn.mock.calls.length >= 2);
      for (const c of warn.mock.calls)
        assert.ok(!JSON.stringify(c.arguments).includes(KEY));
    } finally {
      warn.mock.restore();
    }
  });

  it("an invalid query never reaches the network", async () => {
    const f = fake([page([])]);
    await assert.rejects(
      new ImmichHttpClient(CONFIG, f.impl).search({ size: 999 }),
      (e: Error) => e instanceof ImmichApiError && e.code === "INVALID_QUERY",
    );
    assert.equal(f.calls.length, 0);
  });
});

describe("ImmichHttpClient.status: an unreachable library is an answer", () => {
  it("pings and reads the version WITHOUT the key (both calls are open in Immich's spec), and reports major.minor.patch", async () => {
    const f = fake([
      { json: { res: "pong" } },
      {
        json: { major: 3, minor: 4, patch: 2, prerelease: 0, featureLevel: 3 },
      },
    ]);
    const s = await new ImmichHttpClient(CONFIG, f.impl).status();
    assert.deepEqual(s, { reachable: true, version: "3.4.2", mode: "live" });
    assert.deepEqual(
      f.calls.map((c) => c.url),
      [
        "http://immich.internal:2283/api/server/ping",
        "http://immich.internal:2283/api/server/version",
      ],
    );
    assert.ok(
      f.calls.every((c) => c.method === "GET" && !("x-api-key" in c.headers)),
    );
  });

  it("a network failure, a server error, a wrong answer: reachable false with the code, no throw", async () => {
    const cases: Array<[Parameters<typeof fake>[0], string]> = [
      [[new TypeError("fetch failed")], "NETWORK_FAILED"],
      [[{ status: 502, json: {} }], "HTTP_5XX"],
      [[{ json: { res: "ping" } }], "RESPONSE_INVALID"],
      [[{ json: { res: "pong" } }, { json: { major: 3 } }], "RESPONSE_INVALID"],
    ];
    for (const [responses, expected] of cases) {
      const s = await new ImmichHttpClient(
        CONFIG,
        fake(responses).impl,
      ).status();
      assert.deepEqual(
        [s.reachable, s.error, s.mode],
        [false, expected, "live"],
      );
    }
  });
});
