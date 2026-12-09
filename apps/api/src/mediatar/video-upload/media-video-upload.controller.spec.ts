import "reflect-metadata";

import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { describe, it } from "node:test";

import { ForbiddenException } from "@nestjs/common";
import {
  MEDIA_VIDEO_UPLOAD_LIMITS,
  PERMISSIONS,
  type AuthenticatedUser,
  type UserRole,
} from "@acropora/types";
import { validate } from "class-validator";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import {
  MediaVideoUploadController,
  MediaVideoUploadInitDto,
} from "./media-video-upload.controller.js";
import type { MediaVideoUploadService } from "./media-video-upload.service.js";

/*
  THE VIDEO UPLOAD'S ROUTES (card 3c51d89f). What turns this red: a route without mediatar.view AND mediatar.upload; a new route with no line here; a
  partner account (a customer or supplier bound one, whatever its role) reaching the service; the caller's id not being what the service is asked with
  (the person comes from the session, never from the path or the body); an init body that is not a whole number of bytes in range, or a kind that is
  not mp4 or mov, getting through validation.
*/
const ID = "00000000-0000-4000-8000-000000000001";
const user = (role: UserRole, over: Partial<AuthenticatedUser> = {}) =>
  ({
    id: "u1",
    email: "u@example.invalid",
    displayName: "U",
    role,
    customerId: null,
    supplierId: null,
    permissions: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD],
    ...over,
  }) as unknown as AuthenticatedUser;

function recorder() {
  const asked: { name: string; args: unknown[] }[] = [];
  const service = new Proxy(
    {},
    {
      get:
        (_t, name) =>
        (...args: unknown[]) => {
          asked.push({ name: String(name), args });
          return Promise.resolve({});
        },
    },
  ) as unknown as MediaVideoUploadService;
  return { asked, controller: new MediaVideoUploadController(service) };
}

describe("MediaVideoUploadController", () => {
  it("every route needs mediatar.view AND mediatar.upload, and nothing else is exposed", () => {
    const proto = MediaVideoUploadController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routes = Object.getOwnPropertyNames(proto).filter(
      (n) => n !== "constructor",
    );
    assert.deepEqual(routes.sort(), [
      "abort",
      "chunk",
      "complete",
      "get",
      "init",
      "status",
    ]);
    for (const name of routes)
      assert.deepEqual(
        Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[name] as object),
        [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD],
        name,
      );
  });

  it("a partner account is refused on every route before the service is asked", async () => {
    for (const partner of [
      user("PARTNER_SERVICE", { customerId: "c1" }),
      user("PARTNER_SERVICE", { supplierId: "s1" }),
      user("MANAGER", { customerId: "c1" }),
    ]) {
      const { asked, controller } = recorder();
      const calls: Array<() => unknown> = [
        () => controller.status(partner),
        () => controller.init({ sizeBytes: 1000, extension: "mp4" }, partner),
        () => controller.get(ID, partner),
        () => controller.chunk(ID, 0, Readable.from([]), partner),
        () => controller.complete(ID, partner),
        () => controller.abort(ID, partner),
      ];
      for (const call of calls)
        await assert.rejects(Promise.resolve().then(call), ForbiddenException);
      assert.deepEqual(asked, []);
    }
  });

  it("the service is asked with the caller's id from the session and the path's ids, in the order the service reads them", async () => {
    const { asked, controller } = recorder();
    const me = user("MANAGER", { id: "session-user" });
    const body = Readable.from([]);
    await controller.status(me);
    await controller.init(
      { sizeBytes: 1000, extension: "mov", lastModified: "1" },
      me,
    );
    await controller.get(ID, me);
    await controller.chunk(ID, 3, body, me);
    await controller.complete(ID, me);
    await controller.abort(ID, me);
    assert.deepEqual(
      asked.map((a) => [a.name, a.args[0]]),
      [
        ["status", "session-user"],
        ["init", "session-user"],
        ["get", "session-user"],
        ["putChunk", "session-user"],
        ["complete", "session-user"],
        ["abort", "session-user"],
      ],
    );
    assert.deepEqual(asked[3]!.args.slice(1, 3), [ID, 3]);
    assert.equal(
      asked[3]!.args[3],
      body,
      "the raw request body goes to the disk as it is, parsed by nobody",
    );
  });

  it("the init body: a whole number of bytes in range and mp4 or mov only", async () => {
    const check = async (over: Record<string, unknown>) => {
      const dto = Object.assign(
        new MediaVideoUploadInitDto(),
        { sizeBytes: 1000, extension: "mp4" },
        over,
      );
      return (await validate(dto)).length;
    };
    assert.equal(await check({}), 0);
    assert.equal(
      await check({ extension: "mov", lastModified: "1764000000000" }),
      0,
    );
    assert.equal(
      await check({ sizeBytes: MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes }),
      0,
    );
    for (const bad of [
      { sizeBytes: 0 },
      { sizeBytes: -5 },
      { sizeBytes: 1.5 },
      { sizeBytes: "1000" },
      { sizeBytes: MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes + 1 },
      { extension: "mkv" },
      { extension: "" },
      { extension: "MP4" },
      { lastModified: "x".repeat(33) },
    ])
      assert.ok((await check(bad)) > 0, JSON.stringify(bad));
  });
});
