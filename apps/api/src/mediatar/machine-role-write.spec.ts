import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AuthenticatedUser, UserRole } from "@acropora/types";

import { PermissionGuard } from "../auth/guards/permission.guard.js";
import { TeleprompterScriptsController } from "../teleprompter-scripts/teleprompter-scripts.controller.js";
import type { TeleprompterScriptsService } from "../teleprompter-scripts/teleprompter-scripts.service.js";
import { MediaDownloadController } from "./media-download.controller.js";
import type { MediaDownloadService } from "./media-download.service.js";
import type { MediaLinkService } from "./media-link.service.js";
import type { MediaPreviewVolume } from "./media-preview-volume.js";
import { MediaProjectController } from "./media-project.controller.js";
import type { MediaProjectService } from "./media-project.service.js";
import { MediatarController } from "./mediatar.controller.js";
import type { MediatarService } from "./mediatar.service.js";

/*
  THE CONTENT AGENT ONLY READS THE MEDIATAR (card fd0ef709; acrobot 72277, barracuda 72280). Its role carries `mediatar.view`, and
  these eight writes ask for that one right: a signed-in machine account would reach them. What turns this red: a write without
  `refuseMachineWriter`, or the check moved after the service call. The second block holds the other direction: the viewing, the
  browsing and the cleaned download stay open to the same role.
*/
const user = (role: UserRole): AuthenticatedUser =>
  ({
    id: `u-${role}`,
    email: `${role.toLowerCase()}@example.invalid`,
    displayName: role,
    role,
    // no `permissions`: the role's template decides, as for a real account without deviations
    customerId: null,
    supplierId: null,
  }) as AuthenticatedUser;

const AGENT = user("CONTENT_AGENT");
const ADMIN = user("ADMIN");

function recorder() {
  const calls: string[] = [];
  const fake = new Proxy(
    {},
    {
      get: (_target, name) => async () => {
        calls.push(String(name));
        return { created: true, project: {}, view: {} };
      },
    },
  );
  return { calls, fake };
}

type Write = (actor: AuthenticatedUser) => unknown;

function writes(fake: object): Record<string, Write> {
  const projects = new MediaProjectController(
    fake as unknown as MediaProjectService,
  );
  const library = new MediatarController(
    fake as unknown as MediatarService,
    fake as unknown as MediaLinkService,
    fake as unknown as MediaPreviewVolume,
    fake as unknown as MediaDownloadService,
  );
  const scripts = new TeleprompterScriptsController(
    fake as unknown as TeleprompterScriptsService,
  );
  const id = "00000000-0000-4000-8000-000000000001";
  return {
    "POST /mediatar/projects": (a) =>
      projects.create({ title: "t", month: "2026-12" } as never, a),
    "PATCH /mediatar/projects/:id": (a) =>
      projects.update(id, { title: "t" } as never, a),
    "POST /mediatar/projects/:id/nas-folder": (a) =>
      projects.makeNasFolder(id, a),
    "POST /mediatar/links": (a) => library.createLink({} as never, a),
    "DELETE /mediatar/links/:id": (a) => library.removeLink(id, a),
    "POST /teleprompter-scripts": (a) => scripts.create({} as never, a),
    "PUT /teleprompter-scripts/:id": (a) => scripts.update(id, {} as never, a),
    "DELETE /teleprompter-scripts/:id": (a) => scripts.remove(id, a),
  };
}

describe("a gépi fiók a Mediatárba nem ír", () => {
  for (const route of Object.keys(writes({}))) {
    it(`${route}: CONTENT_AGENT 403, a szolgáltatás nem hívódik`, async () => {
      const { calls, fake } = recorder();
      await assert.rejects(
        async () => writes(fake)[route]!(AGENT),
        (error: unknown) => {
          assert.ok(error instanceof ForbiddenException);
          assert.match(
            String(error.message),
            /gépi fiók a Mediatárban csak olvashat/,
          );
          return true;
        },
      );
      assert.deepEqual(calls, []);
    });

    // POSITIVE CONTROL: the same call with a person goes through, so the 403 above is the role's, not a broken fake
    it(`${route}: ADMIN átmegy`, async () => {
      const { calls, fake } = recorder();
      await writes(fake)[route]!(ADMIN);
      assert.equal(calls.length, 1);
    });
  }
});

describe("a nézés, a böngészés és a tisztított letöltés nyitva marad", () => {
  const guard = new PermissionGuard(new Reflector());
  const passes = (
    handler: (...args: never[]) => unknown,
    cls: object,
    actor = AGENT,
  ) =>
    guard.canActivate({
      getHandler: () => handler,
      getClass: () => cls,
      switchToHttp: () => ({ getRequest: () => ({ user: actor }) }),
    } as unknown as ExecutionContext);

  it("a jogosultság-őr átengedi a CONTENT_AGENT szerepet a négy olvasó útra", () => {
    const p = MediatarController.prototype;
    assert.equal(passes(p.albums, MediatarController), true);
    assert.equal(passes(p.search, MediatarController), true);
    assert.equal(passes(p.thumbnail, MediatarController), true);
    assert.equal(
      passes(
        MediaDownloadController.prototype.cleaned,
        MediaDownloadController,
      ),
      true,
    );
  });

  it("az eredeti letöltést nem (az a megosztási jogé)", () => {
    assert.throws(
      () =>
        passes(
          MediaDownloadController.prototype.original,
          MediaDownloadController,
        ),
      ForbiddenException,
    );
  });

  it("a keresés és a tisztított letöltés a szolgáltatásig jut", async () => {
    const { calls, fake } = recorder();
    const library = new MediatarController(
      fake as unknown as MediatarService,
      fake as unknown as MediaLinkService,
      fake as unknown as MediaPreviewVolume,
      fake as unknown as MediaDownloadService,
    );
    await library.search({} as never, AGENT);
    const downloads = new MediaDownloadController({
      download: async () => {
        calls.push("download");
        return {
          bytes: Buffer.from("x"),
          contentType: "image/jpeg",
          fileName: "a.jpg",
        };
      },
    } as unknown as MediaDownloadService);
    await downloads.cleaned("00000000-0000-4000-8000-000000000001", AGENT);
    assert.deepEqual(calls, ["search", "download"]);
  });
});
