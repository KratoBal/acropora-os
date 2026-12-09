import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { MediaProjectController } from "./media-project.controller.js";
import type { MediaProjectService } from "./media-project.service.js";

/*
  THE VIDEO PROJECT ROUTES' RIGHTS (task mediatar-projektek-s1; acrobot 69139: whoever has the Mediatár may make a project). What turns this
  red: a route asking more or less than `mediatar.view`; a new route on this controller with no line here.
*/
describe("MediaProjectController: the right of every route", () => {
  it("every route needs mediatar.view, and only that", () => {
    const proto = MediaProjectController.prototype as unknown as Record<
      string,
      unknown
    >;
    const view = [PERMISSIONS.MEDIATAR_VIEW];
    const expected: Record<string, string[]> = {
      list: view,
      create: view,
      get: view,
      update: view,
      assets: view,
      ofAsset: view,
      nasFolder: view,
      makeNasFolder: view,
    };
    const routes = Object.getOwnPropertyNames(proto).filter(
      (n) => n !== "constructor",
    );
    assert.deepEqual(routes.sort(), Object.keys(expected).sort());
    for (const name of routes)
      assert.deepEqual(
        Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[name] as object),
        expected[name],
        name,
      );
  });

  it("a project made answers 201 (Nest's own), one that was there answers 200", async () => {
    const staff = {
      id: "u1",
      role: "ADMIN",
      customerId: null,
      supplierId: null,
      permissions: [PERMISSIONS.MEDIATAR_VIEW],
    } as never;
    for (const created of [true, false]) {
      const codes: number[] = [];
      const controller = new MediaProjectController({
        create: async () => ({ created, project: {} }),
      } as unknown as MediaProjectService);
      const result = await controller.create(
        { title: "t", month: "2026-12" },
        staff,
        { status: (code: number) => codes.push(code) },
      );
      assert.equal(result.created, created);
      assert.deepEqual(codes, created ? [] : [200]);
    }
  });
});
