import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { MediaCollectionController } from "./media-collection.controller.js";

/*
  THE COLLECTION ROUTES' RIGHTS (card b4058c7e). The screen only hides a button; the server is the guard. What turns this red: a
  route that makes, changes or deletes a collection, or puts a picture in or takes it out by hand, without `mediatar.tag`; a reading
  route asking more than `mediatar.view`; a new route on this controller with no line here.
*/
describe("MediaCollectionController: the right of every route", () => {
  it("reading needs mediatar.view; every writing route needs mediatar.tag too", () => {
    const proto = MediaCollectionController.prototype as unknown as Record<
      string,
      unknown
    >;
    const view = [PERMISSIONS.MEDIATAR_VIEW];
    const write = [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG];
    const expected: Record<string, string[]> = {
      list: view,
      get: view,
      assets: view,
      ofAsset: view,
      create: write,
      update: write,
      remove: write,
      setMember: write,
      clearMember: write,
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
});
