import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { IS_PUBLIC_KEY } from "../../auth/decorators/public.decorator.js";
import { ContentAgentGuard } from "../../content/content-agent.guard.js";
import type { MediaDownloadService } from "../media-download.service.js";
import type { MediaPreviewVolume } from "../media-preview-volume.js";
import type { MediatarService } from "../mediatar.service.js";
import { AgentMediatarController } from "./agent-mediatar.controller.js";

/*
  THE CONTENT AGENT'S READ-ONLY DOOR (card fd0ef709, acrobot 72285). What turns this red: the guard taken off (with `@Public()` the
  route would be open to anyone); a fifth route or a write verb; the original download or the place in the search answer; the
  `mediatar.view` check left out (the `PermissionGuard` is stepped aside with the global guard, so nothing else would ask).
*/
const ID = "00000000-0000-4000-8000-000000000001";

const AGENT = {
  id: "u-agent",
  email: "agent@example.invalid",
  displayName: "agent",
  role: "CONTENT_AGENT",
  customerId: null,
  supplierId: null,
} as AuthenticatedUser;

// the same account with a per-user deviation that takes `mediatar.view` away: the door must close for it
const AGENT_WITHOUT_VIEW = {
  ...AGENT,
  permissions: [PERMISSIONS.CONTENT_VIEW, PERMISSIONS.CONTENT_MANAGE],
} as AuthenticatedUser;

function controller() {
  const calls: Array<[string, unknown[]]> = [];
  const note =
    (name: string, answer: unknown) =>
    async (...args: unknown[]) => {
      calls.push([name, args]);
      return answer;
    };
  const image = { bytes: Buffer.from("x"), contentType: "image/jpeg" };
  const c = new AgentMediatarController(
    {
      albums: note("albums", []),
      search: note("search", { items: [] }),
      thumbnail: note("thumbnail", image),
    } as unknown as MediatarService,
    {
      note: (...args: unknown[]) => calls.push(["preview", args]),
    } as unknown as MediaPreviewVolume,
    {
      download: note("download", { ...image, fileName: "a.jpg" }),
    } as unknown as MediaDownloadService,
  );
  return { c, calls };
}

const methods = Object.getOwnPropertyNames(
  AgentMediatarController.prototype,
).filter((name) => name !== "constructor");

describe("AgentMediatarController", () => {
  it("public only to the global guard, guarded by the content agent guard", () => {
    assert.equal(
      Reflect.getMetadata(IS_PUBLIC_KEY, AgentMediatarController),
      true,
    );
    assert.deepEqual(
      Reflect.getMetadata("__guards__", AgentMediatarController),
      [ContentAgentGuard],
    );
    assert.equal(
      Reflect.getMetadata("path", AgentMediatarController),
      "agent-mediatar",
    );
  });

  it("four routes, all GET", () => {
    assert.deepEqual(methods.sort(), [
      "albums",
      "cleaned",
      "search",
      "thumbnail",
    ]);
    const proto = AgentMediatarController.prototype as unknown as Record<
      string,
      object
    >;
    // Nest's RequestMethod.GET is 0
    for (const name of methods)
      assert.equal(Reflect.getMetadata("method", proto[name]!), 0, name);
  });

  it("the search leaves the place out, and the download is the cleaned copy", async () => {
    const { c, calls } = controller();
    await c.albums(AGENT);
    await c.search({} as never, AGENT);
    await c.cleaned(ID, AGENT);
    assert.deepEqual(calls, [
      ["albums", []],
      ["search", [{}, { place: false }]],
      ["download", [ID, "CLEANED", AGENT.id]],
    ]);
  });

  it("thumbnail or preview, nothing else", async () => {
    const { c, calls } = controller();
    await c.thumbnail(ID, AGENT);
    await c.thumbnail(ID, AGENT, "preview");
    await assert.rejects(
      () => c.thumbnail(ID, AGENT, "original"),
      BadRequestException,
    );
    assert.deepEqual(
      calls.map(([name]) => name),
      ["thumbnail", "thumbnail", "preview"],
    );
  });

  it("without mediatar.view every route is 403, and the service is not called", async () => {
    const { c, calls } = controller();
    const routes = [
      () => c.albums(AGENT_WITHOUT_VIEW),
      () => c.search({} as never, AGENT_WITHOUT_VIEW),
      () => c.thumbnail(ID, AGENT_WITHOUT_VIEW),
      () => c.cleaned(ID, AGENT_WITHOUT_VIEW),
    ];
    assert.equal(routes.length, methods.length);
    for (const route of routes)
      await assert.rejects(async () => route(), ForbiddenException);
    assert.deepEqual(calls, []);
  });
});
