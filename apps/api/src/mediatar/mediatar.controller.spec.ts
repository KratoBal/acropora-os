import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PassThrough } from "node:stream";
import type { ServerResponse } from "node:http";

import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  StreamableFile,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import {
  REQUIRED_ANY_PERMISSIONS_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from "../auth/decorators/require-permissions.decorator.js";
import { ImmichApiError } from "./immich-api.error.js";
import { ImmichStubClient } from "./immich-stub.client.js";
import { MediaLinkService } from "./media-link.service.js";
import { MediaLinkRepository } from "./media-link.repository.js";
import type { MediaPreviewVolume } from "./media-preview-volume.js";
import type { MediaDownloadService } from "./media-download.service.js";
import {
  MediatarController,
  isPlaybackStart,
  sendVideo,
  singleByteRange,
  videoSizeOf,
} from "./mediatar.controller.js";
import { MediatarSearchQueryDto } from "./mediatar.dto.js";
import { MediatarService, httpFor } from "./mediatar.service.js";
import type { MediaTagService } from "./tags/media-tag.service.js";
import { ImmichClient, type MediaLibraryVideoStream } from "./immich.client.js";

// these specs never search by tag (that is media-tag-search.spec.ts): a tag service that is not there must not be asked
const noTags = {} as MediaTagService;
const ID = "00000000-0000-4000-8000-000000000001";
/** An internal colleague: the partner gate is pinned in mediatar-internal-gate.spec.ts. */
const STAFF = {
  id: "u1",
  email: "u@example.invalid",
  displayName: "U",
  role: "MANAGER",
  customerId: null,
  supplierId: null,
  permissions: [PERMISSIONS.MEDIATAR_VIEW],
} as unknown as AuthenticatedUser;
const noted: string[] = [];
const previews = {
  note: (userId: string) => {
    noted.push(userId);
    return noted.length;
  },
} as unknown as MediaPreviewVolume;
/** The download log's side of a playback (task os-mediatar-video-lejatszas): what the route asked it to note, or a log that fails. */
const playbacks: { assetId: string; userId: string; bytes: number }[] = [];
let playbackLogFails = false;
const downloads = {
  notePlayback: (assetId: string, userId: string, bytes: number) => {
    if (playbackLogFails) return Promise.reject(new Error("log down"));
    playbacks.push({ assetId, userId, bytes });
    return Promise.resolve(true);
  },
} as unknown as MediaDownloadService;
const controller = (client: ImmichClient = new ImmichStubClient()) =>
  new MediatarController(
    new MediatarService(client, noTags),
    new MediaLinkService(new MediaLinkRepository(), client),
    previews,
    downloads,
  );

describe("MediatarController: every route needs mediatar.view", () => {
  it("every route carries its gate, and nothing else is exposed: the library routes need mediatar.view; the routes that serve links by the record's kind let EITHER the library right or the service right in (the service then decides by the kind: media-link-access.ts)", () => {
    const proto = MediatarController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routes = Object.getOwnPropertyNames(proto).filter(
      (n) => n !== "constructor",
    );
    assert.deepEqual(routes.sort(), [
      "albums",
      "createLink",
      "linkThumbnail",
      "linksOf",
      "linksOfAsset",
      "removeLink",
      "search",
      "status",
      "thumbnail",
      "video",
    ]);
    const anyOf: Record<string, string[]> = {
      linksOf: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.SERVICE_VIEW],
      linkThumbnail: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.SERVICE_VIEW],
      removeLink: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.SERVICE_MANAGE],
    };
    for (const name of routes) {
      const target = proto[name] as object;
      if (anyOf[name]) {
        assert.deepEqual(
          Reflect.getMetadata(REQUIRED_ANY_PERMISSIONS_KEY, target),
          anyOf[name],
          name,
        );
        assert.equal(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, target),
          undefined,
          `${name}: an any-of route has no all-of gate besides`,
        );
      } else
        assert.deepEqual(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, target),
          [PERMISSIONS.MEDIATAR_VIEW],
          name,
        );
    }
  });
});

describe("MediatarController: the answers", () => {
  it("status and search come from the client (the stub here), a search is filtered and paged", async () => {
    const c = controller();
    assert.equal((await c.status(STAFF)).mode, "stub");
    const r = await c.search(
      {
        type: "VIDEO",
        size: 5,
      } as MediatarSearchQueryDto,
      STAFF,
    );
    assert.ok(
      r.items.length > 0 &&
        r.items.length <= 5 &&
        r.items.every((a) => a.type === "VIDEO"),
    );
  });

  it("the thumbnail is the picture itself with its type and length; the size defaults to thumbnail and only thumbnail or preview are accepted", async () => {
    const c = controller();
    const file = await c.thumbnail(ID, STAFF);
    assert.ok(file instanceof StreamableFile);
    assert.equal(file.getHeaders().type, "image/svg+xml");
    assert.ok((file.getHeaders().length ?? 0) > 0);
    await c.thumbnail(ID, STAFF, "preview");
    for (const bad of ["original", "fullsize", "", "THUMBNAIL", "../x"])
      await assert.rejects(
        c.thumbnail(ID, STAFF, bad),
        (e: Error) => e instanceof BadRequestException,
        bad,
      );
  });

  it("an asset the library does not have is 404", async () => {
    await assert.rejects(
      controller().thumbnail("00000000-0000-4000-8000-0000000fffff", STAFF),
      (e: Error) => e instanceof NotFoundException,
    );
  });
});

describe("MediatarController: the picture through a link", () => {
  const ANY = {
    id: "u1",
    email: "u@example.invalid",
    displayName: "U",
    role: "MANAGER",
    customerId: null,
    supplierId: null,
    permissions: [PERMISSIONS.MEDIATAR_VIEW],
  } as unknown as AuthenticatedUser;

  it("only a PREVIEW is counted towards the person's volume (barracuda's P3, card 312cc583): a thumbnail, a refused size and a picture the library does not have are not", async () => {
    noted.length = 0;
    const c = controller();
    await c.thumbnail(ID, STAFF);
    await c.thumbnail(ID, STAFF, "thumbnail");
    assert.deepEqual(noted, []);
    await assert.rejects(c.thumbnail(ID, STAFF, "original"));
    await assert.rejects(
      controller().thumbnail(
        "00000000-0000-4000-8000-0000000fffff",
        STAFF,
        "preview",
      ),
    );
    assert.deepEqual(noted, [], "a refused or missing picture served nothing");
    await c.thumbnail(ID, STAFF, "preview");
    assert.deepEqual(noted, [STAFF.id]);
  });

  it("a size other than thumbnail or preview is 400 before the link is even looked up (the answers for a link are the service's: media-link.service.spec.ts)", async () => {
    for (const bad of ["original", "fullsize", "", "THUMBNAIL", "../x"])
      await assert.rejects(
        controller().linkThumbnail("any-link", ANY, bad),
        (e: Error) => e instanceof BadRequestException,
        bad,
      );
  });
});

describe("httpFor: the library's failures as the OS's HTTP answers, each with its code and never the library's text", () => {
  it("maps each code", () => {
    const cases: Array<
      [
        ConstructorParameters<typeof ImmichApiError>[0],
        new (...a: never[]) => Error,
      ]
    > = [
      ["invalid_query", BadRequestException],
      ["not_found", NotFoundException],
      ["album_not_found", NotFoundException],
      ["not_configured", ServiceUnavailableException],
      ["unauthorized", BadGatewayException],
      ["forbidden", BadGatewayException],
      ["upstream_error", BadGatewayException],
      ["unreachable", BadGatewayException],
      ["timeout", BadGatewayException],
      ["bad_response", BadGatewayException],
    ];
    for (const [code, type] of cases) {
      const e = httpFor(new ImmichApiError(code, "detail"));
      assert.ok(e instanceof type, code);
      assert.equal((e.getResponse() as { code: string }).code, code);
    }
  });

  it("the service turns a client failure into that answer, and passes any other error through", async () => {
    const failing = (error: Error) =>
      Object.assign(new ImmichStubClient(), {
        search: () => Promise.reject(error),
      }) as ImmichClient;
    await assert.rejects(
      new MediatarService(
        failing(new ImmichApiError("unauthorized")),
        noTags,
      ).search({}),
      BadGatewayException,
    );
    const other = new TypeError("not ours");
    await assert.rejects(
      new MediatarService(failing(other), noTags).search({}),
      (e: Error) => e === other,
    );
  });
});

describe("MediatarSearchQueryDto: the query is bounded before it reaches the library", () => {
  const check = async (q: Record<string, unknown>) =>
    (await validate(plainToInstance(MediatarSearchQueryDto, q))).map(
      (e) => e.property,
    );

  it("accepts a normal query, with page and size as the numbers a query string carries", async () => {
    assert.deepEqual(
      await check({
        text: "acropora",
        type: "IMAGE",
        takenAfter: "2026-01-01",
        takenBefore: "2026-12-31T23:59:59Z",
        city: "Szeged",
        page: "2",
        size: "50",
      }),
      [],
    );
    assert.deepEqual(await check({}), []);
  });

  it("refuses an unknown type, a text over 200 characters, a bad date, a page of 0 and a size over 200", async () => {
    assert.deepEqual(await check({ type: "GIF" }), ["type"]);
    assert.deepEqual(await check({ text: "x".repeat(201) }), ["text"]);
    assert.deepEqual(await check({ takenAfter: "last week" }), ["takenAfter"]);
    assert.deepEqual(await check({ page: "0" }), ["page"]);
    assert.deepEqual(await check({ size: "201" }), ["size"]);
    assert.deepEqual(await check({ size: "abc" }), ["size"]);
  });
});

/** A response the route writes into: the status, the headers and the bytes it piped, and a close the test can send. */
function sink() {
  const out = new PassThrough();
  const headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  out.on("data", (c: Buffer) => chunks.push(c));
  const response = Object.assign(out, {
    statusCode: 0,
    setHeader: (name: string, value: string) => {
      headers[name.toLowerCase()] = value;
    },
  });
  const done = new Promise<void>((resolve) => out.on("end", () => resolve()));
  return {
    response: response as unknown as ServerResponse,
    headers,
    body: () => Buffer.concat(chunks).toString(),
    done,
    raw: out,
  };
}

/** A library that answers one video, as the live one does: the given type, the range echoed back. */
function videoLibrary(contentType: string) {
  const asked: (string | null)[] = [];
  let cancelled = 0;
  const client = new ImmichStubClient();
  client.videoPlayback = (
    _id: string,
    range: string | null,
  ): Promise<MediaLibraryVideoStream> => {
    asked.push(range);
    return Promise.resolve({
      status: range ? 206 : 200,
      contentType,
      contentLength: 4,
      contentRange: range ? "bytes 0-3/1000" : null,
      body: new Response("abcd").body!,
      cancel: () => {
        cancelled++;
      },
    });
  };
  return { client, asked, cancelled: () => cancelled };
}

/*
  THE VIDEO ROUTE (task os-mediatar-video-lejatszas). What turns this red: a type a browser does not play (an original ProRes .mov, a BRAW,
  a file not transcoded yet) passed on instead of a 409 video_not_transcoded with the library's answer stopped; the browser's range not
  passed, or more than one range or another unit passed; a 206 written as 200, or the range, type or length lost; the library's answer
  left running when the viewer leaves.
*/
describe("MediatarController: a video to play", () => {
  it("passes on ONE byte range only; anything else asks for the whole video", () => {
    for (const ok of ["bytes=0-", "bytes=100-199", "bytes=-500", " bytes=0-1 "])
      assert.equal(singleByteRange(ok), ok.trim(), ok);
    for (const bad of [
      undefined,
      "",
      "bytes=0-1,5-9",
      "items=0-1",
      "bytes=a-b",
      "bytes=-",
    ])
      assert.equal(singleByteRange(bad), null, String(bad));
  });

  it("a range: 206 with the library's range, type and length, the bytes streamed, and the browser's range passed to the library", async () => {
    const lib = videoLibrary("video/mp4");
    const out = sink();
    await controller(lib.client).video(ID, STAFF, "bytes=0-3", out.response);
    await out.done;
    assert.deepEqual(lib.asked, ["bytes=0-3"]);
    assert.equal(
      (out.response as unknown as { statusCode: number }).statusCode,
      206,
    );
    assert.deepEqual(
      [
        out.headers["content-type"],
        out.headers["content-length"],
        out.headers["content-range"],
        out.headers["accept-ranges"],
      ],
      ["video/mp4", "4", "bytes 0-3/1000", "bytes"],
    );
    assert.equal(out.headers["x-content-type-options"], "nosniff");
    assert.match(out.headers["content-security-policy"] ?? "", /sandbox/);
    assert.equal(out.body(), "abcd");
  });

  it("a type a browser does not play (an original .mov, a BRAW, octet-stream) is a 409 video_not_transcoded, nothing is written and the library's answer is stopped", async () => {
    for (const type of [
      "video/quicktime",
      "application/octet-stream",
      "video/x-braw",
      "",
    ]) {
      const lib = videoLibrary(type);
      const out = sink();
      await assert.rejects(
        controller(lib.client).video(ID, STAFF, undefined, out.response),
        (e: Error) => {
          assert.ok(e instanceof ConflictException, type);
          assert.equal(
            ((e as ConflictException).getResponse() as { code: string }).code,
            "video_not_transcoded",
          );
          return true;
        },
      );
      assert.equal(lib.cancelled(), 1, `${type}: stopped`);
      assert.equal(
        (out.response as unknown as { statusCode: number }).statusCode,
        0,
        `${type}: nothing written`,
      );
    }
  });

  it("the demo library's videos have no playable copy (a 409, the screen's line); a photo is a 404", async () => {
    const stub = new ImmichStubClient();
    const page = await stub.search({ type: "VIDEO", size: 1 });
    const photo = await stub.search({ type: "IMAGE", size: 1 });
    await assert.rejects(
      controller(stub).video(
        page.items[0]!.id,
        STAFF,
        undefined,
        sink().response,
      ),
      ConflictException,
    );
    await assert.rejects(
      controller(stub).video(
        photo.items[0]!.id,
        STAFF,
        undefined,
        sink().response,
      ),
      NotFoundException,
    );
  });

  it("the viewer leaving stops the library's answer", () => {
    const lib = videoLibrary("video/mp4");
    let cancelled = 0;
    const out = sink();
    sendVideo(out.response, {
      status: 200,
      contentType: "video/mp4",
      contentLength: null,
      contentRange: null,
      body: new ReadableStream<Uint8Array>({ start() {} }),
      cancel: () => {
        cancelled++;
      },
    });
    out.raw.destroy();
    return new Promise<void>((resolve) =>
      setImmediate(() => {
        assert.equal(cancelled, 1);
        assert.equal(lib.cancelled(), 0);
        resolve();
      }),
    );
  });
});

/*
  THE PLAYBACK IS LOGGED (barracuda on #3358, acrobot's decision). What turns this red: a browser-playable ORIGINAL (an h264 .mp4 Immich
  never transcodes) refused or changed instead of passed as it is; a playback start not logged, or a seek logged; a log that fails leaving
  the video running (it must stop it, as a download that cannot be logged is not handed out).
*/
describe("MediatarController: a video's playback start is a row of the download log", () => {
  it("a browser-playable ORIGINAL (video/mp4, never transcoded) goes out unchanged, and its start is logged with the whole size", async () => {
    playbacks.length = 0;
    const lib = videoLibrary("video/mp4");
    const out = sink();
    await controller(lib.client).video(ID, STAFF, undefined, out.response);
    await out.done;
    assert.equal(
      (out.response as unknown as { statusCode: number }).statusCode,
      200,
    );
    assert.equal(out.body(), "abcd", "the bytes as the library sent them");
    assert.deepEqual(playbacks, [{ assetId: ID, userId: "u1", bytes: 4 }]);
  });

  it("the player's first range (bytes=0-) and the screen's two-byte check are starts; seeking elsewhere is not", async () => {
    playbacks.length = 0;
    for (const range of [
      "bytes=0-",
      "bytes=0-1",
      "bytes=5000-",
      "bytes=-500",
    ]) {
      const lib = videoLibrary("video/mp4");
      const out = sink();
      await controller(lib.client).video(ID, STAFF, range, out.response);
      await out.done;
    }
    assert.equal(playbacks.length, 2);
    assert.deepEqual(
      playbacks.map((p) => p.bytes),
      [1000, 1000],
      "the total of Content-Range",
    );
    assert.deepEqual(
      [
        isPlaybackStart(null),
        isPlaybackStart("bytes=0-"),
        isPlaybackStart("bytes=0-1"),
        isPlaybackStart("bytes=10-"),
      ],
      [true, true, true, false],
    );
    assert.deepEqual(
      [
        videoSizeOf({
          status: 206,
          contentRange: "bytes 0-1/1000",
          contentLength: 2,
        }),
        videoSizeOf({ status: 200, contentRange: null, contentLength: 4 }),
        videoSizeOf({ status: 200, contentRange: null, contentLength: null }),
      ],
      [1000, 4, 0],
    );
  });

  it("a log that cannot be written stops the video: nothing is written and the library's answer is stopped", async () => {
    playbackLogFails = true;
    try {
      const lib = videoLibrary("video/mp4");
      const out = sink();
      await assert.rejects(
        controller(lib.client).video(ID, STAFF, undefined, out.response),
        /log down/,
      );
      assert.equal(lib.cancelled(), 1);
      assert.equal(
        (out.response as unknown as { statusCode: number }).statusCode,
        0,
      );
    } finally {
      playbackLogFails = false;
    }
  });
});
