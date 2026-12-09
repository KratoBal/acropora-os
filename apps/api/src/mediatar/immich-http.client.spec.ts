import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { Logger } from "@nestjs/common";

import { ImmichApiError } from "./immich-api.error.js";
import {
  ImmichHttpClient,
  searchRequest,
  toMediaLibraryAlbum,
  toMediaLibraryAsset,
} from "./immich-http.client.js";

const KEY = "sup3r-secret-key-value";
const CONFIG = {
  apiUrl: "http://immich.internal:2283/api",
  apiKey: KEY,
  timeoutMs: 5000,
  smartSearch: true,
};
const NO_SMART = { ...CONFIG, smartSearch: false };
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
  originalMimeType: "image/jpeg",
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
    const r = searchRequest({ text: "  acropora  ", page: 2, size: 20 }, true);
    assert.equal(r.path, "/search/smart");
    assert.deepEqual(r.body, {
      page: 2,
      size: 20,
      withExif: true,
      query: "acropora",
    });
  });

  it("without a text it is a metadata search, newest first, with the file name and the filters under Immich's names", () => {
    const r = searchRequest(
      {
        fileName: " IMG_1 ",
        description: " frag ",
        type: "VIDEO",
        takenAfter: "2026-01-01T00:00:00Z",
        takenBefore: "2026-02-01",
        city: " Szeged ",
        country: "Magyarorszag",
        albumIds: [ID],
      },
      true,
    );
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
      description: "frag",
      order: "desc",
    });
  });

  it("with smart search OFF (a server without machine learning) a text is searched in the file name, never sent to the smart search", () => {
    const r = searchRequest({ text: " Acropora " }, false);
    assert.equal(r.path, "/search/metadata");
    assert.equal(r.body.originalFileName, "Acropora");
    assert.ok(!("query" in r.body));
    // an explicit file name wins over the text
    assert.equal(
      searchRequest({ text: "x", fileName: "y" }, false).body.originalFileName,
      "y",
    );
  });

  it("a smart text search cannot carry a file name or a description filter (SmartSearchDto has neither): INVALID_QUERY, not a dropped filter", () => {
    for (const q of [
      { text: "coral", fileName: "a" },
      { text: "coral", description: "b" },
    ])
      assert.throws(
        () => searchRequest(q, true),
        (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
      );
  });

  it("an empty text is not a smart search; empty filters are dropped, not sent as empty strings", () => {
    const r = searchRequest({ text: "   ", city: "  ", fileName: "" }, true);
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
        () => searchRequest(q, true),
        (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
        JSON.stringify(q),
      );
    }
  });
});

describe("searchRequest: the date order (card 5fe0bd74)", () => {
  it("the metadata search takes asc or desc, newest first by default; anything else is invalid_query", () => {
    assert.equal(searchRequest({}, false).body.order, "desc");
    assert.equal(searchRequest({ order: "asc" }, false).body.order, "asc");
    assert.equal(searchRequest({ order: "desc" }, true).body.order, "desc");
    assert.throws(
      () => searchRequest({ order: "up" as "asc" }, false),
      (error) =>
        error instanceof ImmichApiError && error.code === "invalid_query",
    );
  });

  it("a smart text search keeps its own order: an asked one is refused, not dropped", () => {
    assert.throws(
      () => searchRequest({ text: "acropora", order: "asc" }, true),
      (error) =>
        error instanceof ImmichApiError && error.code === "invalid_query",
    );
    assert.equal(
      searchRequest({ text: "acropora" }, true).path,
      "/search/smart",
    );
  });
});

describe("toMediaLibraryAsset: only what the Mediatar keeps", () => {
  it("maps the fields, with the exif block, and does not carry the NAS path or the owner", () => {
    const a = toMediaLibraryAsset(asset({ type: "VIDEO", duration: 12500 }));
    assert.deepEqual(a, {
      id: ID,
      type: "VIDEO",
      fileName: "Acropora_001.jpg",
      mimeType: "image/jpeg",
      takenAt: "2026-11-01T11:00:00.000Z",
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
    const a = toMediaLibraryAsset(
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
        () => toMediaLibraryAsset(asset(over)),
        (e: Error) => e instanceof ImmichApiError && e.code === "bad_response",
        JSON.stringify(over),
      );
    assert.throws(() => toMediaLibraryAsset(null), ImmichApiError);
    assert.throws(() => toMediaLibraryAsset([]), ImmichApiError);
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
    // assets.total says 120 here, but it is the count of THIS page in the real Immich: the answer's count is what the pages show
    assert.deepEqual(
      [result.total, result.totalIsExact, result.page, result.nextPage],
      [1, false, 1, 2],
    );
  });

  it("the count is the full pages before this one plus this page, exact only on the last page, whatever assets.total says", async () => {
    // the stage, 12 pictures, size 5: Immich's assets.total was 5, 5, 2
    const five = [1, 2, 3, 4, 5].map(() => asset());
    const cases: Array<[number, unknown[], unknown, number, boolean]> = [
      [1, five, "2", 5, false],
      [2, five, "3", 10, false],
      [3, [asset(), asset()], null, 12, true],
      [9, [], null, 0, true],
    ];
    for (const [pageNo, items, nextPage, total, exact] of cases) {
      const f = fake([page(items, { nextPage, total: 999 })]);
      const r = await new ImmichHttpClient(CONFIG, f.impl).search({
        page: pageNo,
        size: 5,
      });
      assert.deepEqual(
        [r.total, r.totalIsExact],
        [total, exact],
        String(pageNo),
      );
    }
  });

  it("the last page has nextPage null (Immich sends null or an empty text)", async () => {
    for (const nextPage of [null, "", "abc"]) {
      const f = fake([page([asset()], { nextPage })]);
      const r = await new ImmichHttpClient(CONFIG, f.impl).search({});
      assert.equal(r.nextPage, null, String(nextPage));
    }
  });

  it("an answer without assets.items is RESPONSE_INVALID", async () => {
    for (const json of [
      {},
      { assets: {} },
      { assets: { total: 1 } },
      { assets: { items: "x", total: 1 } },
      null,
      "x",
    ]) {
      const f = fake([{ json }]);
      await assert.rejects(
        new ImmichHttpClient(CONFIG, f.impl).search({}),
        (e: Error) => e instanceof ImmichApiError && e.code === "bad_response",
      );
    }
  });

  it("a 400 on a search INSIDE an album is album_not_found (the library does not have it or the key may not read it); a 400 elsewhere stays upstream_error, and the library status is kept", async () => {
    // measured on the live OS 2026-12-07: an unknown album answers 400, which read as "the library answered with an error, try again" (502)
    const inAlbum = new ImmichHttpClient(
      CONFIG,
      fake([{ status: 400, json: {} }]).impl,
    );
    await assert.rejects(
      inAlbum.search({ albumIds: [ID] }),
      (e: Error) =>
        e instanceof ImmichApiError &&
        e.code === "album_not_found" &&
        e.httpStatus === 400,
    );
    const plain = new ImmichHttpClient(
      CONFIG,
      fake([{ status: 400, json: {} }]).impl,
    );
    await assert.rejects(
      plain.search({}),
      (e: Error) =>
        e instanceof ImmichApiError &&
        e.code === "upstream_error" &&
        e.httpStatus === 400,
    );
    // another failure inside an album is still the library's, not "no such album"
    for (const [status, code] of [
      [500, "upstream_error"],
      [403, "forbidden"],
      [401, "unauthorized"],
    ] as const)
      await assert.rejects(
        new ImmichHttpClient(CONFIG, fake([{ status, json: {} }]).impl).search({
          albumIds: [ID],
        }),
        (e: Error) => e instanceof ImmichApiError && e.code === code,
        `${status}`,
      );
  });

  it("maps HTTP and transport failures to codes, and none of the messages carries the key", async () => {
    const cases: Array<[Parameters<typeof fake>[0][number], string]> = [
      [{ status: 401, json: {} }, "unauthorized"],
      [{ status: 403, json: {} }, "forbidden"],
      [{ status: 400, json: {} }, "upstream_error"],
      [{ status: 404, json: {} }, "upstream_error"],
      [{ status: 500, json: {} }, "upstream_error"],
      [{ status: 503, json: {} }, "upstream_error"],
      [new TypeError("fetch failed"), "unreachable"],
      [
        Object.assign(new Error("The operation was aborted due to timeout"), {
          name: "TimeoutError",
        }),
        "timeout",
      ],
      [{ text: "<html>" }, "bad_response"],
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
      (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
    );
    assert.equal(f.calls.length, 0);
  });
});

describe("ImmichHttpClient.status: ok only when the server answered AND the key was accepted", () => {
  const VERSION = {
    json: { major: 3, minor: 4, patch: 2, prerelease: 0, featureLevel: 3 },
  };

  it("reads the version WITHOUT the key, then proves the key with a one-item search, and reports major.minor.patch", async () => {
    const f = fake([VERSION, page([asset()])]);
    const s = await new ImmichHttpClient(CONFIG, f.impl).status();
    assert.deepEqual(s, {
      ok: true,
      version: "3.4.2",
      errorCode: null,
      mode: "live",
      smartSearch: true,
    });
    assert.deepEqual(
      f.calls.map((c) => `${c.method} ${c.url}`),
      [
        "GET http://immich.internal:2283/api/server/version",
        "POST http://immich.internal:2283/api/search/metadata",
      ],
    );
    assert.ok(
      !("x-api-key" in f.calls[0]!.headers),
      "the version call is open: no key",
    );
    assert.equal(f.calls[1]!.headers["x-api-key"], KEY);
    assert.deepEqual(f.calls[1]!.body, { page: 1, size: 1 });
  });

  it("a revoked or refused key is NOT ok even though the server is up (the ping alone would have read as healthy)", async () => {
    for (const [status, code] of [
      [401, "unauthorized"],
      [403, "forbidden"],
    ] as const) {
      const s = await new ImmichHttpClient(
        CONFIG,
        fake([VERSION, { status, json: {} }]).impl,
      ).status();
      assert.deepEqual([s.ok, s.version, s.errorCode], [false, "3.4.2", code]);
    }
  });

  it("a network failure, a server error, a wrong answer: ok false with the code, no throw", async () => {
    const cases: Array<[Parameters<typeof fake>[0], string, string | null]> = [
      [[new TypeError("fetch failed")], "unreachable", null],
      [[{ status: 502, json: {} }], "upstream_error", null],
      [[{ json: { major: 3 } }], "bad_response", null],
      [[VERSION, { json: { nothing: true } }], "bad_response", "3.4.2"],
      [[VERSION, new TypeError("fetch failed")], "unreachable", "3.4.2"],
    ];
    for (const [responses, code, version] of cases) {
      const s = await new ImmichHttpClient(
        CONFIG,
        fake(responses).impl,
      ).status();
      assert.deepEqual(
        [s.ok, s.errorCode, s.version, s.mode, s.smartSearch],
        [false, code, version, "live", true],
      );
    }
  });
});

describe("ImmichHttpClient.search with smart search off", () => {
  it("a text goes to the metadata search as the file name (nothing is sent to /search/smart)", async () => {
    const f = fake([page([asset()])]);
    await new ImmichHttpClient(NO_SMART, f.impl).search({ text: "acropora" });
    assert.equal(
      f.calls[0]!.url,
      "http://immich.internal:2283/api/search/metadata",
    );
    assert.deepEqual(f.calls[0]!.body, {
      page: 1,
      size: 50,
      withExif: true,
      originalFileName: "acropora",
      order: "desc",
    });
  });
});

describe("ImmichHttpClient.thumbnail", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const image = (over: Record<string, unknown> = {}) =>
    fakeBinary({ status: 200, type: "image/jpeg", bytes: png, ...over });

  it("asks for the size with the key and an image accept header, and returns the bytes and the type", async () => {
    const f = image();
    const r = await new ImmichHttpClient(CONFIG, f.impl).thumbnail(
      ID,
      "preview",
    );
    assert.equal(
      f.calls[0]!.url,
      `http://immich.internal:2283/api/assets/${ID}/thumbnail?size=preview`,
    );
    assert.equal(f.calls[0]!.method, "GET");
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
    assert.equal(f.calls[0]!.headers.accept, "image/*");
    assert.equal(r.contentType, "image/jpeg");
    assert.deepEqual([...r.bytes], [...png]);
  });

  it("a 404 is not_found (the asset was deleted), 401 and 403 are the key, other statuses upstream_error", async () => {
    for (const [status, code] of [
      [404, "not_found"],
      // the real Immich answer for an id it does not have (measured on the stage, 2026-12-07)
      [400, "not_found"],
      [401, "unauthorized"],
      [403, "forbidden"],
      [500, "upstream_error"],
    ] as const)
      await assert.rejects(
        new ImmichHttpClient(CONFIG, image({ status }).impl).thumbnail(
          ID,
          "thumbnail",
        ),
        (e: Error) =>
          e instanceof ImmichApiError &&
          e.code === code &&
          !e.message.includes(KEY),
        String(status),
      );
  });

  it("a missing thumbnail carries the library's status: 404 (the file not made yet) and 400 (not for this key) apart (acrobot 69676)", async () => {
    for (const status of [404, 400])
      await assert.rejects(
        new ImmichHttpClient(CONFIG, image({ status }).impl).thumbnail(
          ID,
          "preview",
        ),
        (e: Error) =>
          e instanceof ImmichApiError &&
          e.code === "not_found" &&
          e.httpStatus === status,
        String(status),
      );
  });

  it("an answer that is not a plain image, is empty or is over 10 MB is bad_response", async () => {
    for (const over of [
      { type: "text/html" },
      { type: "image/svg+xml" },
      { type: "" },
      { bytes: Buffer.alloc(0) },
      { bytes: Buffer.alloc(10 * 1024 * 1024 + 1) },
    ])
      await assert.rejects(
        new ImmichHttpClient(CONFIG, image(over).impl).thumbnail(
          ID,
          "thumbnail",
        ),
        (e: Error) => e instanceof ImmichApiError && e.code === "bad_response",
        JSON.stringify(Object.keys(over)),
      );
  });

  it("an answer that DECLARES more than 10 MB is refused before its body is read", async () => {
    let bodyRead = false;
    const impl = (async () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({
          "content-type": "image/jpeg",
          "content-length": String(10 * 1024 * 1024 + 1),
        }),
        arrayBuffer: async () => {
          bodyRead = true;
          return new ArrayBuffer(8);
        },
      }) as unknown as Response) as unknown as typeof fetch;
    await assert.rejects(
      new ImmichHttpClient(CONFIG, impl).thumbnail(ID, "thumbnail"),
      (e: Error) => e instanceof ImmichApiError && e.code === "bad_response",
    );
    assert.equal(bodyRead, false);
  });

  it("an id that is not a UUID or a size other than thumbnail and preview never reaches the network", async () => {
    const f = image();
    const c = new ImmichHttpClient(CONFIG, f.impl);
    await assert.rejects(
      c.thumbnail("../../server/ping", "thumbnail"),
      (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
    );
    await assert.rejects(
      c.thumbnail(ID, "original" as never),
      (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
    );
    assert.equal(f.calls.length, 0);
  });

  it("a network failure is unreachable", async () => {
    const f = fakeBinary(new TypeError("fetch failed"));
    await assert.rejects(
      new ImmichHttpClient(CONFIG, f.impl).thumbnail(ID, "thumbnail"),
      (e: Error) => e instanceof ImmichApiError && e.code === "unreachable",
    );
  });
});

describe("ImmichHttpClient.videoPlayback (task os-mediatar-video-lejatszas)", () => {
  /** A real Response, so the headers and the streamed body are the platform's own; the signal is kept to see what the client did with it. */
  const live = (
    status: number,
    headers: Record<string, string>,
    body: string | null,
  ) => {
    const calls: {
      url: string;
      headers: Record<string, string>;
      signal: AbortSignal;
    }[] = [];
    const impl = (async (url: string, init: RequestInit) => {
      calls.push({
        url,
        headers: init.headers as Record<string, string>,
        signal: init.signal as AbortSignal,
      });
      return new Response(body, { status, headers });
    }) as unknown as typeof fetch;
    return { calls, impl };
  };

  it("asks GET /assets/<id>/video/playback with the key and the browser's range, and hands on the status, type, length, range and the body as a stream", async () => {
    const f = live(
      206,
      {
        "content-type": "video/mp4",
        "content-length": "4",
        "content-range": "bytes 0-3/1000",
      },
      "abcd",
    );
    const r = await new ImmichHttpClient(CONFIG, f.impl).videoPlayback(
      ID,
      "bytes=0-3",
    );
    assert.equal(
      f.calls[0]!.url,
      `http://immich.internal:2283/api/assets/${ID}/video/playback`,
    );
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
    assert.equal(f.calls[0]!.headers.range, "bytes=0-3");
    assert.deepEqual(
      [r.status, r.contentType, r.contentLength, r.contentRange],
      [206, "video/mp4", 4, "bytes 0-3/1000"],
    );
    assert.equal(await new Response(r.body).text(), "abcd");
    // no range: none is sent
    const whole = live(200, { "content-type": "video/mp4" }, "x");
    const w = await new ImmichHttpClient(CONFIG, whole.impl).videoPlayback(
      ID,
      null,
    );
    assert.equal("range" in whole.calls[0]!.headers, false);
    assert.deepEqual([w.status, w.contentLength], [200, null]);
  });

  it("the timer covers only the wait for the headers: a body read after the timeout still arrives, and cancel stops the library's answer", async () => {
    const f = live(200, { "content-type": "video/mp4" }, "long video");
    const r = await new ImmichHttpClient(
      { ...CONFIG, timeoutMs: 5 },
      f.impl,
    ).videoPlayback(ID, null);
    await new Promise((done) => setTimeout(done, 30));
    assert.equal(
      f.calls[0]!.signal.aborted,
      false,
      "not aborted by the header timer",
    );
    assert.equal(await new Response(r.body).text(), "long video");
    r.cancel();
    assert.equal(f.calls[0]!.signal.aborted, true);
  });

  it("a picture or an asset the library does not have is not_found (404, 400); a range outside the video is invalid_query; another error keeps its code; the answer is stopped each time", async () => {
    for (const [status, code] of [
      [404, "not_found"],
      [400, "not_found"],
      [416, "invalid_query"],
      [403, "forbidden"],
      [500, "upstream_error"],
    ] as const) {
      const f = live(status, { "content-type": "application/json" }, "{}");
      await assert.rejects(
        new ImmichHttpClient(CONFIG, f.impl).videoPlayback(ID, "bytes=0-"),
        (e: Error) =>
          e instanceof ImmichApiError &&
          e.code === code &&
          !e.message.includes(KEY),
        `${status}`,
      );
      assert.equal(f.calls[0]!.signal.aborted, true, `${status}: stopped`);
    }
  });
});

describe("ImmichHttpClient.original (card 39bb3232)", () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 1, 2, 3, 4]);

  it("asks GET /assets/<id>/original with the key and any content type, and returns the bytes and the type as the library says them", async () => {
    const f = fakeBinary({
      status: 200,
      type: "image/jpeg; charset=x",
      bytes: JPEG,
    });
    const r = await new ImmichHttpClient(CONFIG, f.impl).original(ID);
    assert.equal(
      f.calls[0]!.url,
      `http://immich.internal:2283/api/assets/${ID}/original`,
    );
    assert.equal(f.calls[0]!.method, "GET");
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
    assert.equal(f.calls[0]!.headers.accept, "*/*");
    assert.ok(r.bytes.equals(JPEG));
    assert.equal(r.contentType, "image/jpeg");
    // no content type: the library did not say, the OS does not guess
    const none = fakeBinary({ status: 200, type: "", bytes: JPEG });
    assert.equal(
      (await new ImmichHttpClient(CONFIG, none.impl).original(ID)).contentType,
      "application/octet-stream",
    );
  });

  it("a picture the library does not have is not_found (404 and 400), another error status is its own code, and nothing leaks the key", async () => {
    for (const [status, code] of [
      [404, "not_found"],
      [400, "not_found"],
      [401, "unauthorized"],
      [403, "forbidden"],
      [500, "upstream_error"],
    ] as const) {
      const f = fakeBinary({
        status,
        type: "application/json",
        bytes: Buffer.from("{}"),
      });
      await assert.rejects(
        new ImmichHttpClient(CONFIG, f.impl).original(ID),
        (e: Error) =>
          e instanceof ImmichApiError &&
          e.code === code &&
          !e.message.includes(KEY),
        `${status}`,
      );
    }
  });

  it("an answer that DECLARES more than 50 MB is refused before its body is read, an empty body and a body over 50 MB are bad_response, a network failure is unreachable", async () => {
    let bodyRead = false;
    const declared = (async () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({
          "content-length": String(50 * 1024 * 1024 + 1),
        }),
        arrayBuffer: async () => {
          bodyRead = true;
          return new ArrayBuffer(8);
        },
      }) as unknown as Response) as unknown as typeof fetch;
    await assert.rejects(
      new ImmichHttpClient(CONFIG, declared).original(ID),
      (e: Error) => e instanceof ImmichApiError && e.code === "bad_response",
    );
    assert.equal(bodyRead, false);
    for (const bytes of [Buffer.alloc(0), Buffer.alloc(50 * 1024 * 1024 + 1)])
      await assert.rejects(
        new ImmichHttpClient(
          CONFIG,
          fakeBinary({ status: 200, type: "image/jpeg", bytes }).impl,
        ).original(ID),
        (e: Error) => e instanceof ImmichApiError && e.code === "bad_response",
        String(bytes.length),
      );
    await assert.rejects(
      new ImmichHttpClient(
        CONFIG,
        fakeBinary(new TypeError("fetch failed")).impl,
      ).original(ID),
      (e: Error) => e instanceof ImmichApiError && e.code === "unreachable",
    );
  });

  it("an id that is not a UUID never reaches the network", async () => {
    const f = fakeBinary({ status: 200, type: "image/jpeg", bytes: JPEG });
    await assert.rejects(
      new ImmichHttpClient(CONFIG, f.impl).original("../../server/ping"),
      (e: Error) => e instanceof ImmichApiError && e.code === "invalid_query",
    );
    assert.equal(f.calls.length, 0);
  });
});

/** A fake fetch for a binary answer. */
function fakeBinary(
  r: { status: number; type: string; bytes: Buffer } | Error,
) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: String(init.method),
      headers: init.headers as Record<string, string>,
      body: undefined,
    });
    if (r instanceof Error) throw r;
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: new Headers(r.type ? { "content-type": r.type } : {}),
      arrayBuffer: async () =>
        r.bytes.buffer.slice(
          r.bytes.byteOffset,
          r.bytes.byteOffset + r.bytes.byteLength,
        ),
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("ImmichHttpClient.asset", () => {
  it("asks GET /assets/{id} with the key and maps the answer like a search item", async () => {
    const f = fake([{ json: asset() }]);
    const a = await new ImmichHttpClient(CONFIG, f.impl).asset(ID);
    assert.equal(
      f.calls[0]!.url,
      `http://immich.internal:2283/api/assets/${ID}`,
    );
    assert.equal(f.calls[0]!.method, "GET");
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
    assert.equal(a.id, ID);
    assert.equal(a.fileName, "Acropora_001.jpg");
    assert.equal(a.city, "Budapest");
    assert.ok(!JSON.stringify(a).includes("secret/path"));
  });

  it("an id Immich does not have is not_found: its real answer is 400 (measured on the stage), 404 is accepted too", async () => {
    for (const status of [400, 404])
      await assert.rejects(
        new ImmichHttpClient(
          CONFIG,
          fake([
            {
              status,
              json: {
                message: "Not found or no asset.read access",
                error: "Bad Request",
                statusCode: status,
              },
            },
          ]).impl,
        ).asset(ID),
        (e: ImmichApiError) => e.code === "not_found",
        String(status),
      );
  });

  it("a 404 is not_found, a refused key is unauthorized, an id that is not a UUID is invalid_query and never sent", async () => {
    await assert.rejects(
      new ImmichHttpClient(
        CONFIG,
        fake([{ status: 404, json: {} }]).impl,
      ).asset(ID),
      (e: ImmichApiError) => e.code === "not_found",
    );
    await assert.rejects(
      new ImmichHttpClient(
        CONFIG,
        fake([{ status: 401, json: {} }]).impl,
      ).asset(ID),
      (e: ImmichApiError) => e.code === "unauthorized",
    );
    const f = fake([{ json: asset() }]);
    await assert.rejects(
      new ImmichHttpClient(CONFIG, f.impl).asset("../server/about"),
      (e: ImmichApiError) => e.code === "invalid_query",
    );
    assert.equal(f.calls.length, 0);
  });

  it("an answer for another asset, a body that is not JSON, or a record that does not fit is bad_response", async () => {
    const other = "11111111-1c2d-4e5f-8a9b-0123456789ab";
    for (const response of [
      { json: asset({ id: other }) },
      { text: "<html>" },
      { json: { id: ID } },
    ])
      await assert.rejects(
        new ImmichHttpClient(CONFIG, fake([response]).impl).asset(ID),
        (e: ImmichApiError) => e.code === "bad_response",
      );
  });

  it("the key never reaches the error text", async () => {
    await assert.rejects(
      new ImmichHttpClient(
        CONFIG,
        fake([{ status: 500, json: {} }]).impl,
      ).asset(ID),
      (e: Error) => !e.message.includes(KEY),
    );
  });
});

describe("ImmichHttpClient.createSharedLink: the rules are the OS's, not the caller's", () => {
  const LINK = "5b2f6c1e-1c2d-4e5f-8a9b-0123456789ab";
  const KEYVAL = "abcDEF123_-xyzABC987654";
  const request = {
    assetIds: [ID],
    expiresAt: "2026-12-14T10:00:00.000Z",
  };

  it("posts an INDIVIDUAL link with the expiry, no upload, and NEVER the pictures' metadata, with the key in the header; the answer's id and key come back", async () => {
    const f = fake([{ status: 201, json: { id: LINK, key: KEYVAL } }]);
    const r = await new ImmichHttpClient(CONFIG, f.impl).createSharedLink(
      request,
    );
    assert.deepEqual(r, { id: LINK, key: KEYVAL });
    assert.equal(
      f.calls[0]!.url,
      "http://immich.internal:2283/api/shared-links",
    );
    assert.equal(f.calls[0]!.method, "POST");
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
    assert.deepEqual(f.calls[0]!.body, {
      type: "INDIVIDUAL",
      assetIds: [ID],
      expiresAt: "2026-12-14T10:00:00.000Z",
      allowDownload: false,
      allowUpload: false,
      showMetadata: false,
    });
  });

  // THE DOWNLOAD IS NOT THE CALLER'S TO SET (card ebb63729, barracuda's survey 2026-12-08): the library hands a link's download out as the
  // ORIGINAL file with its EXIF, and `showMetadata: false` does not take that out. A request that carries the field anyway (a caller
  // that predates this rule, a cast) still goes out with `false`, whatever the value.
  it("the library call says allowDownload: false even when the request object carries true (the field is not read)", async () => {
    for (const value of [true, "true", 1, undefined]) {
      const f = fake([{ status: 201, json: { id: LINK, key: KEYVAL } }]);
      await new ImmichHttpClient(CONFIG, f.impl).createSharedLink({
        ...request,
        allowDownload: value,
      } as never);
      assert.equal(
        (f.calls[0]!.body as Record<string, unknown>).allowDownload,
        false,
        `requested ${String(value)}`,
      );
    }
  });

  it("the password and the description are sent only when there are some, and downloads are off", async () => {
    const f = fake([{ status: 201, json: { id: LINK, key: KEYVAL } }]);
    await new ImmichHttpClient(CONFIG, f.impl).createSharedLink({
      ...request,
      password: "titok-szo",
      description: "Lehabzó",
    });
    const body = f.calls[0]!.body as Record<string, unknown>;
    assert.equal(body.password, "titok-szo");
    assert.equal(body.description, "Lehabzó");
    assert.equal(body.allowDownload, false);
    assert.equal(body.showMetadata, false);
    assert.equal(body.allowUpload, false);
    const f2 = fake([{ status: 201, json: { id: LINK, key: KEYVAL } }]);
    await new ImmichHttpClient(CONFIG, f2.impl).createSharedLink(request);
    assert.ok(!("password" in (f2.calls[0]!.body as object)));
    assert.ok(!("description" in (f2.calls[0]!.body as object)));
  });

  it("an answer without a valid id or a base64url key is bad_response, never a half-made address", async () => {
    for (const json of [
      {},
      { id: LINK },
      { key: KEYVAL },
      { id: "nem-uuid", key: KEYVAL },
      { id: LINK, key: "rövid" },
      { id: LINK, key: "has space and / slash" },
      null,
      "x",
    ])
      await assert.rejects(
        new ImmichHttpClient(
          CONFIG,
          fake([{ status: 201, json }]).impl,
        ).createSharedLink(request),
        (e: ImmichApiError) => e.code === "bad_response",
        JSON.stringify(json),
      );
  });

  it("a refused key and a missing right are the key's code, never the library's text, and the secrets stay out of the error", async () => {
    for (const [status, code] of [
      [401, "unauthorized"],
      [403, "forbidden"],
      [500, "upstream_error"],
    ] as const)
      await assert.rejects(
        new ImmichHttpClient(
          CONFIG,
          fake([{ status, json: {} }]).impl,
        ).createSharedLink({
          ...request,
          password: "titok-szo",
        }),
        (e: Error) =>
          e instanceof ImmichApiError &&
          e.code === code &&
          !e.message.includes(KEY) &&
          !e.message.includes("titok-szo"),
        String(status),
      );
  });
});

describe("ImmichHttpClient.deleteSharedLink: one link by its id", () => {
  const LINK = "5b2f6c1e-1c2d-4e5f-8a9b-0123456789ab";

  it("sends DELETE /shared-links/{id} with the key and answers nothing on success", async () => {
    const f = fake([{ status: 204, json: null }]);
    assert.equal(
      await new ImmichHttpClient(CONFIG, f.impl).deleteSharedLink(LINK),
      undefined,
    );
    assert.equal(
      f.calls[0]!.url,
      `http://immich.internal:2283/api/shared-links/${LINK}`,
    );
    assert.equal(f.calls[0]!.method, "DELETE");
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
  });

  it("an id the library does not have (400 or 404) is not_found, a refused key is unauthorized, and an id that is not a UUID is never sent", async () => {
    for (const status of [400, 404])
      await assert.rejects(
        new ImmichHttpClient(
          CONFIG,
          fake([{ status, json: {} }]).impl,
        ).deleteSharedLink(LINK),
        (e: ImmichApiError) => e.code === "not_found",
        String(status),
      );
    await assert.rejects(
      new ImmichHttpClient(
        CONFIG,
        fake([{ status: 401, json: {} }]).impl,
      ).deleteSharedLink(LINK),
      (e: ImmichApiError) => e.code === "unauthorized",
    );
    const f = fake([{ status: 204, json: null }]);
    await assert.rejects(
      new ImmichHttpClient(CONFIG, f.impl).deleteSharedLink("../shared-links"),
      (e: ImmichApiError) => e.code === "invalid_query",
    );
    assert.equal(f.calls.length, 0);
  });
});

describe("ImmichHttpClient: albums and album links", () => {
  const ALBUM = "7a1c0b0e-1c2d-4e5f-8a9b-0123456789ab";
  const album = (over: Record<string, unknown> = {}) => ({
    id: ALBUM,
    albumName: "Korallok",
    albumThumbnailAssetId: null,
    albumUsers: [],
    assetCount: 12,
    createdAt: "2026-11-01T10:00:00.000Z",
    description: "",
    hasSharedLink: false,
    isActivityEnabled: false,
    shared: false,
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...over,
  });

  it("maps an album to what the picker needs (id, name, count, description, update), and a record without an id or a name is bad_response", () => {
    assert.deepEqual(toMediaLibraryAlbum(album({ description: "Szép" })), {
      id: ALBUM,
      name: "Korallok",
      description: "Szép",
      assetCount: 12,
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    assert.equal(toMediaLibraryAlbum(album()).description, null);
    for (const bad of [
      null,
      "x",
      {},
      album({ id: "nem-uuid" }),
      album({ albumName: "" }),
    ])
      assert.throws(() => toMediaLibraryAlbum(bad), ImmichApiError);
  });

  it("lists GET /albums with the key, the newest change first; a body that is not a list is bad_response", async () => {
    const f = fake([
      {
        json: [
          album({
            id: "11111111-1c2d-4e5f-8a9b-0123456789ab",
            albumName: "Régi",
            updatedAt: "2026-01-01T00:00:00.000Z",
          }),
          album(),
        ],
      },
    ]);
    const r = await new ImmichHttpClient(CONFIG, f.impl).albums();
    assert.deepEqual(
      r.map((a) => a.name),
      ["Korallok", "Régi"],
    );
    assert.equal(f.calls[0]!.url, "http://immich.internal:2283/api/albums");
    assert.equal(f.calls[0]!.method, "GET");
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
    await assert.rejects(
      new ImmichHttpClient(
        CONFIG,
        fake([{ json: { albums: [] } }]).impl,
      ).albums(),
      (e: ImmichApiError) => e.code === "bad_response",
    );
  });

  it("reads one album by id; an id the library does not have (400 or 404) is not_found, an answer for another album is bad_response, a non-UUID is never sent", async () => {
    const f = fake([{ json: album() }]);
    assert.equal(
      (await new ImmichHttpClient(CONFIG, f.impl).album(ALBUM)).name,
      "Korallok",
    );
    assert.equal(
      f.calls[0]!.url,
      `http://immich.internal:2283/api/albums/${ALBUM}`,
    );
    for (const status of [400, 404])
      await assert.rejects(
        new ImmichHttpClient(CONFIG, fake([{ status, json: {} }]).impl).album(
          ALBUM,
        ),
        (e: ImmichApiError) => e.code === "not_found",
        String(status),
      );
    await assert.rejects(
      new ImmichHttpClient(
        CONFIG,
        fake([{ json: album({ id: "22222222-1c2d-4e5f-8a9b-0123456789ab" }) }])
          .impl,
      ).album(ALBUM),
      (e: ImmichApiError) => e.code === "bad_response",
    );
    const g = fake([{ json: album() }]);
    await assert.rejects(
      new ImmichHttpClient(CONFIG, g.impl).album("../albums"),
      (e: ImmichApiError) => e.code === "invalid_query",
    );
    assert.equal(g.calls.length, 0);
  });

  it("albumsOfAsset: GET /albums?assetId= with the key, only the album ids kept; a body that is not a list is bad_response, a non-UUID is never sent (os-mediatar-cimkezes-arc-szuro)", async () => {
    const OTHER = "33333333-1c2d-4e5f-8a9b-0123456789ab";
    const f = fake([{ json: [album(), album({ id: OTHER })] }]);
    assert.deepEqual(
      await new ImmichHttpClient(CONFIG, f.impl).albumsOfAsset(ID),
      [ALBUM, OTHER],
    );
    assert.equal(
      f.calls[0]!.url,
      `http://immich.internal:2283/api/albums?assetId=${ID}`,
    );
    assert.equal(f.calls[0]!.method, "GET");
    assert.equal(f.calls[0]!.headers["x-api-key"], KEY);
    assert.deepEqual(
      await new ImmichHttpClient(
        CONFIG,
        fake([{ json: [] }]).impl,
      ).albumsOfAsset(ID),
      [],
    );
    await assert.rejects(
      new ImmichHttpClient(CONFIG, fake([{ json: {} }]).impl).albumsOfAsset(ID),
      (e: ImmichApiError) => e.code === "bad_response",
    );
    const g = fake([{ json: [] }]);
    await assert.rejects(
      new ImmichHttpClient(CONFIG, g.impl).albumsOfAsset("x&assetId=y"),
      (e: ImmichApiError) => e.code === "invalid_query",
    );
    assert.equal(g.calls.length, 0);
  });

  it("an album link posts type ALBUM with the album id and NO picture list, with the same fixed rules (no upload, no metadata), and a request naming both or neither is refused before it is sent", async () => {
    const LINK = "5b2f6c1e-1c2d-4e5f-8a9b-0123456789ab";
    const f = fake([
      { status: 201, json: { id: LINK, key: "abcDEF123_-xyzABC987654" } },
    ]);
    await new ImmichHttpClient(CONFIG, f.impl).createSharedLink({
      albumId: ALBUM,
      expiresAt: "2026-12-14T10:00:00.000Z",
    });
    assert.deepEqual(f.calls[0]!.body, {
      type: "ALBUM",
      albumId: ALBUM,
      expiresAt: "2026-12-14T10:00:00.000Z",
      allowDownload: false,
      allowUpload: false,
      showMetadata: false,
    });
    const g = fake([
      { status: 201, json: { id: LINK, key: "abcDEF123_-xyzABC987654" } },
    ]);
    for (const request of [
      { albumId: ALBUM, assetIds: [ID] },
      {},
      { assetIds: [] },
    ])
      await assert.rejects(
        new ImmichHttpClient(CONFIG, g.impl).createSharedLink({
          ...request,
          expiresAt: "2026-12-14T10:00:00.000Z",
        }),
        (e: ImmichApiError) => e.code === "invalid_query",
        JSON.stringify(request),
      );
    assert.equal(g.calls.length, 0);
  });
});

describe("the path search and an asset's source (mediatar-projektek-s3)", () => {
  const LIB = "5c3e1d2a-7b6f-4e8d-9a0b-1c2d3e4f5a6b";
  const IN =
    "/mnt/nas/projektek/2026/2026-12-kalcium-alapok/08_render/k_v003.mp4";

  it("posts the flat originalPath to the metadata search, newest first, and keeps each item's path and library", async () => {
    const f = fake([
      page([asset({ originalPath: IN, libraryId: LIB })], { nextPage: "2" }),
    ]);
    const result = await new ImmichHttpClient(CONFIG, f.impl).searchByPath(
      "/2026/2026-12-kalcium-alapok/08_render/",
      1,
      1,
    );
    assert.equal(
      f.calls[0]!.url,
      "http://immich.internal:2283/api/search/metadata",
    );
    assert.deepEqual(f.calls[0]!.body, {
      page: 1,
      size: 1,
      withExif: true,
      originalPath: "/2026/2026-12-kalcium-alapok/08_render/",
      order: "desc",
    });
    assert.equal(result.items.length, 1);
    assert.deepEqual(
      [result.items[0]!.originalPath, result.items[0]!.libraryId],
      [IN, LIB],
    );
    assert.equal(result.items[0]!.asset.id, ID);
    assert.deepEqual(
      [result.total, result.totalIsExact, result.nextPage],
      [1, false, 2],
    );
  });

  it("an upload (no libraryId) has a null library; a library that is not a UUID, or no path, is bad_response", async () => {
    const f = fake([page([asset()])]);
    const r = await new ImmichHttpClient(CONFIG, f.impl).searchByPath(
      "/x/",
      1,
      5,
    );
    assert.equal(r.items[0]!.libraryId, null);
    for (const over of [{ libraryId: "nem-uuid" }, { originalPath: "" }])
      await assert.rejects(
        new ImmichHttpClient(
          CONFIG,
          fake([page([asset(over)])]).impl,
        ).searchByPath("/x/", 1, 5),
        (e: unknown) =>
          e instanceof ImmichApiError && e.code === "bad_response",
        JSON.stringify(over),
      );
  });

  it("an empty path part or a bad page never reaches the network", async () => {
    for (const [part, pg, size] of [
      ["  ", 1, 5],
      ["/x/", 0, 5],
      ["/x/", 1, 999],
    ] as const) {
      const f = fake([page([])]);
      await assert.rejects(
        new ImmichHttpClient(CONFIG, f.impl).searchByPath(part, pg, size),
        (e: unknown) =>
          e instanceof ImmichApiError && e.code === "invalid_query",
      );
      assert.equal(f.calls.length, 0);
    }
  });

  it("an asset's source is GET /assets/{id} with its path and library; another asset's answer is bad_response", async () => {
    const f = fake([{ json: asset({ originalPath: IN, libraryId: LIB }) }]);
    const source = await new ImmichHttpClient(CONFIG, f.impl).assetSource(ID);
    assert.equal(
      f.calls[0]!.url,
      `http://immich.internal:2283/api/assets/${ID}`,
    );
    assert.deepEqual([source.originalPath, source.libraryId], [IN, LIB]);
    const other = "1b6f3b8e-1c2d-4e5f-8a9b-0123456789ab";
    await assert.rejects(
      new ImmichHttpClient(
        CONFIG,
        fake([{ json: asset({ id: other }) }]).impl,
      ).assetSource(ID),
      (e: unknown) => e instanceof ImmichApiError && e.code === "bad_response",
    );
  });
});
