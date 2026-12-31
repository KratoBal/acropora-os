import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ServerResponse } from "node:http";
import { PassThrough } from "node:stream";

import { ForbiddenException } from "@nestjs/common";
import {
  PERMISSIONS,
  type AuthenticatedUser,
  type UserRole,
} from "@acropora/types";

import { MediaCollectionController } from "./media-collection.controller.js";
import { MediaCollectionShareController } from "./media-collection-share.controller.js";
import type { MediaCollectionShareService } from "./media-collection-share.service.js";
import type { MediaCollectionService } from "./media-collection.service.js";
import { MediaProjectController } from "./media-project.controller.js";
import type { MediaProjectService } from "./media-project.service.js";
import { MediaShareLogController } from "./media-share-log.controller.js";
import type { MediaShareLogService } from "./media-share-log.service.js";
import { MediaShareController } from "./media-share.controller.js";
import type { MediaShareService } from "./media-share.service.js";
import type { MediaLinkService } from "./media-link.service.js";
import type { MediaPreviewVolume } from "./media-preview-volume.js";
import type { MediaDownloadService } from "./media-download.service.js";
import { MediatarController } from "./mediatar.controller.js";
import type { MediatarService } from "./mediatar.service.js";
import { MediaErasureController } from "./erased/media-erasure.controller.js";
import type { MediaErasureService } from "./erased/media-erasure.service.js";
import { MediaMissingController } from "./missing/media-missing.controller.js";
import type { MediaMissingCleanupService } from "./missing/media-missing-cleanup.service.js";
import { MediaTaggingAlbums } from "./tags/media-tagging-albums.js";
import { MediaTagController } from "./tags/media-tag.controller.js";
import type {
  MediaTagAddDto,
  MediaTaggingRunDto,
} from "./tags/media-tag.dto.js";
import type { MediaTagService } from "./tags/media-tag.service.js";

/**
 * THE LIBRARY IS FOR THE COMPANY'S OWN STAFF (task os-mediatar-belsos-kapu, barracuda 68309 point 1): a partner account given the
 * Mediatár rights by hand is refused on every route that opens the library, before any service is asked; an internal OWNER, ADMIN or
 * MANAGER gets through as before. The rights each route needs are pinned by the controllers' own specs; this one pins the partner gate.
 */
const ID = "00000000-0000-4000-8000-000000000001";
const ALL_MEDIATAR = [
  PERMISSIONS.MEDIATAR_VIEW,
  PERMISSIONS.MEDIATAR_TAG,
  PERMISSIONS.MEDIATAR_SHARE,
];
const user = (
  role: UserRole,
  over: Partial<AuthenticatedUser> = {},
): AuthenticatedUser =>
  ({
    id: "u1",
    email: "u@example.invalid",
    displayName: "U",
    role,
    customerId: null,
    supplierId: null,
    permissions: ALL_MEDIATAR,
    ...over,
  }) as unknown as AuthenticatedUser;

const PARTNERS = [
  user("PARTNER_SERVICE", { customerId: "c1" }),
  user("PARTNER_SERVICE", { supplierId: "s1" }),
  // a partner role is not what decides: an internal-looking role bound to a customer is a partner all the same
  user("MANAGER", { customerId: "c1" }),
];
const STAFF = (["OWNER", "ADMIN", "MANAGER"] as const).map((role) =>
  user(role),
);

/** A service that records which method was asked, and answers with something every handler can return. */
/** A playable video answer for the route's own writing (task os-mediatar-video-lejatszas). */
function videoAnswer() {
  return {
    status: 200,
    contentType: "video/mp4",
    contentLength: 1,
    contentRange: null,
    body: new Response("x").body,
    cancel: () => undefined,
  };
}

/** A response the video route can write into. */
function videoSink(): ServerResponse {
  const out = new PassThrough();
  out.resume();
  return Object.assign(out, {
    statusCode: 0,
    setHeader: () => undefined,
  }) as unknown as ServerResponse;
}

function recorder() {
  const asked: string[] = [];
  const answer = {
    bytes: Buffer.from("x"),
    contentType: "image/png",
    view: {},
    created: true,
  };
  const service = new Proxy(
    {},
    {
      get:
        (_t, name) =>
        (..._args: unknown[]) => {
          asked.push(String(name));
          // the video route streams its answer: a fresh playable one for each call
          return Promise.resolve(name === "video" ? videoAnswer() : answer);
        },
    },
  );
  return { asked, service };
}

type Route = {
  name: string;
  call: (u: AuthenticatedUser) => unknown;
};
type Surface = {
  controller: string;
  proto: object;
  /** routes that decide by the record's kind instead (media-link-access.ts): every kind is internal-only there */
  byKind: string[];
  routes: (services: ReturnType<typeof recorder>["service"]) => Route[];
};

const SURFACES: Surface[] = [
  {
    controller: "MediatarController",
    proto: MediatarController.prototype,
    byKind: ["linksOf", "linkThumbnail", "removeLink"],
    routes: (s) => {
      const c = new MediatarController(
        s as MediatarService,
        s as MediaLinkService,
        s as MediaPreviewVolume,
        s as MediaDownloadService,
      );
      return [
        { name: "status", call: (u) => c.status(u) },
        { name: "albums", call: (u) => c.albums(u) },
        { name: "search", call: (u) => c.search({}, u) },
        { name: "thumbnail", call: (u) => c.thumbnail(ID, u) },
        {
          name: "video",
          // a seek (not a start), so the route asks the service once, as every other route: the playback log is pinned in mediatar.controller.spec.ts
          call: (u) => c.video(ID, u, "bytes=10-", videoSink()),
        },
        { name: "linksOfAsset", call: (u) => c.linksOfAsset(ID, u) },
        {
          name: "createLink",
          call: (u) =>
            c.createLink(
              { assetId: ID, subjectType: "PRODUCT", subjectId: "p1" },
              u,
            ),
        },
      ];
    },
  },
  {
    controller: "MediaShareController",
    proto: MediaShareController.prototype,
    byKind: [],
    routes: (s) => {
      const c = new MediaShareController(s as MediaShareService);
      return [
        { name: "list", call: (u) => c.list({}, u) },
        { name: "create", call: (u) => c.create({ assetIds: [ID] }, u) },
        { name: "revoke", call: (u) => c.revoke("s1", u) },
      ];
    },
  },
  {
    controller: "MediaShareLogController",
    proto: MediaShareLogController.prototype,
    byKind: [],
    routes: (s) => {
      const c = new MediaShareLogController(s as MediaShareLogService);
      return [
        { name: "page", call: (u) => c.page({}, u) },
        { name: "actors", call: (u) => c.actors(u) },
      ];
    },
  },
  {
    controller: "MediaProjectController",
    proto: MediaProjectController.prototype,
    byKind: [],
    routes: (s) => {
      const c = new MediaProjectController(s as MediaProjectService);
      return [
        { name: "list", call: (u) => c.list({}, u) },
        {
          name: "create",
          call: (u) => c.create({ title: "t", month: "2026-12" }, u),
        },
        { name: "get", call: (u) => c.get("p1", u) },
        { name: "update", call: (u) => c.update("p1", { cutDone: true }, u) },
        {
          name: "assets",
          call: (u) => c.assets("p1", { folder: "08_render" }, u),
        },
        { name: "ofAsset", call: (u) => c.ofAsset(ID, u) },
        { name: "nasFolder", call: (u) => c.nasFolder("p1", u) },
        { name: "makeNasFolder", call: (u) => c.makeNasFolder("p1", u) },
      ];
    },
  },
  {
    controller: "MediaCollectionController",
    proto: MediaCollectionController.prototype,
    byKind: [],
    routes: (s) => {
      const c = new MediaCollectionController(s as MediaCollectionService);
      return [
        { name: "list", call: (u) => c.list(u) },
        {
          name: "create",
          call: (u) =>
            c.create(
              {
                name: "n",
                expression: { match: "any", terms: [] },
              },
              u,
            ),
        },
        { name: "get", call: (u) => c.get("c1", u) },
        { name: "update", call: (u) => c.update("c1", { name: "n" }, u) },
        { name: "remove", call: (u) => c.remove("c1", u) },
        { name: "assets", call: (u) => c.assets("c1", {}, u) },
        { name: "ofAsset", call: (u) => c.ofAsset(ID, u) },
        {
          name: "setMember",
          call: (u) => c.setMember("c1", ID, { mode: "INCLUDE" }, u),
        },
        { name: "clearMember", call: (u) => c.clearMember("c1", ID, u) },
      ];
    },
  },
  {
    controller: "MediaCollectionShareController",
    proto: MediaCollectionShareController.prototype,
    byKind: [],
    routes: (s) => {
      const c = new MediaCollectionShareController(
        s as MediaCollectionShareService,
      );
      return [{ name: "share", call: (u) => c.share("c1", {}, u) }];
    },
  },
  {
    controller: "MediaTagController",
    proto: MediaTagController.prototype,
    byKind: [],
    routes: (s) => {
      // the album switches answer from their own service: the same counting stand-in serves both
      const c = new MediaTagController(
        s as MediaTagService,
        s as unknown as MediaTaggingAlbums,
      );
      return [
        { name: "vocabulary", call: (u) => c.vocabulary(u) },
        { name: "tagsOf", call: (u) => c.tagsOf(ID, u) },
        { name: "add", call: (u) => c.add(ID, {} as MediaTagAddDto, u) },
        { name: "reject", call: (u) => c.reject(ID, "t1", u) },
        { name: "restore", call: (u) => c.restore(ID, "t1", u) },
        { name: "remove", call: (u) => c.remove(ID, "t1", u) },
        { name: "runsOf", call: (u) => c.runsOf(ID, u) },
        { name: "usage", call: (u) => c.usage(u) },
        { name: "batches", call: (u) => c.batches(u) },
        { name: "progress", call: (u) => c.progress(u) },
        { name: "run", call: (u) => c.run({} as MediaTaggingRunDto, u) },
        { name: "taggingAlbums", call: (u) => c.taggingAlbums(u) },
        {
          name: "setTaggingAlbum",
          call: (u) =>
            c.setTaggingAlbum(ID, { enabled: true, reason: "proba" }, u),
        },
      ];
    },
  },
  {
    controller: "MediaMissingController",
    proto: MediaMissingController.prototype,
    byKind: [],
    routes: (s) => {
      const c = new MediaMissingController(s as MediaMissingCleanupService);
      return [
        { name: "dryRun", call: (u) => c.dryRun(u) },
        {
          name: "clean",
          call: (u) => c.clean({ planHash: "0".repeat(64) }, u),
        },
      ];
    },
  },
  {
    controller: "MediaErasureController",
    proto: MediaErasureController.prototype,
    byKind: [],
    routes: (s) => {
      const c = new MediaErasureController(s as MediaErasureService);
      return [
        { name: "preview", call: (u) => c.preview({ assetIds: [ID] }, u) },
        {
          name: "request",
          call: (u) =>
            c.request(
              { assetIds: [ID], reference: "T-1", confirmHash: "a".repeat(64) },
              u,
            ),
        },
        { name: "list", call: (u) => c.list(u) },
        { name: "get", call: (u) => c.get("r1", u) },
        { name: "immichDone", call: (u) => c.immichDone("r1", u) },
      ];
    },
  },
];

/** A sync throw and a rejected promise are the same refusal to the caller. */
async function outcome(call: () => unknown): Promise<unknown> {
  try {
    await call();
    return "ok";
  } catch (error) {
    return error;
  }
}

describe("Mediatár: the library is internal only", () => {
  for (const surface of SURFACES) {
    it(`${surface.controller}: every route is either gated here or decides by kind, so a new route needs a decision`, () => {
      const own = Object.getOwnPropertyNames(surface.proto)
        .filter((n) => n !== "constructor")
        .sort();
      const gated = surface.routes(recorder().service).map((r) => r.name);
      assert.deepEqual([...gated, ...surface.byKind].sort(), own);
    });

    it(`${surface.controller}: a partner with every Mediatár right is refused (403) on each library route, and no service is asked`, async () => {
      for (const partner of PARTNERS) {
        const { asked, service } = recorder();
        for (const route of surface.routes(service)) {
          const result = await outcome(() => route.call(partner));
          assert.ok(
            result instanceof ForbiddenException,
            `${route.name}: ${String(result)}`,
          );
          assert.match(
            (result as ForbiddenException).message,
            /^A Mediatár könyvtára belsős lépés/,
            route.name,
          );
        }
        assert.deepEqual(asked, []);
      }
    });

    it(`${surface.controller}: OWNER, ADMIN and MANAGER get through as before (the service is asked once per route)`, async () => {
      for (const staff of STAFF) {
        const { asked, service } = recorder();
        const routes = surface.routes(service);
        for (const route of routes)
          assert.equal(
            await outcome(() => route.call(staff)),
            "ok",
            `${staff.role} ${route.name}`,
          );
        assert.equal(asked.length, routes.length, staff.role);
      }
    });
  }
});
