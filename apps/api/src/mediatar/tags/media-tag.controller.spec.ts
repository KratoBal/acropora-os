import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { MediaTagController } from "./media-tag.controller.js";

/*
  THE TAG ROUTES' RIGHTS (mediatar-ai-cimkezes; barracuda on #3272). The screen only hides a button; the server is the guard. What
  turns this red: a writing route (add, reject, restore, remove, run) without `mediatar.tag`; a reading route asking more than
  `mediatar.view`; a new route on this controller with no line here.
*/
describe("MediaTagController: the right of every route", () => {
  it("reading needs mediatar.view; every writing route and the paid run need mediatar.tag too", () => {
    const proto = MediaTagController.prototype as unknown as Record<
      string,
      unknown
    >;
    const expected: Record<string, string[]> = {
      vocabulary: [PERMISSIONS.MEDIATAR_VIEW],
      tagsOf: [PERMISSIONS.MEDIATAR_VIEW],
      runsOf: [PERMISSIONS.MEDIATAR_VIEW],
      usage: [PERMISSIONS.MEDIATAR_VIEW],
      batches: [PERMISSIONS.MEDIATAR_VIEW],
      progress: [PERMISSIONS.MEDIATAR_VIEW],
      add: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG],
      reject: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG],
      restore: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG],
      remove: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG],
      run: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG],
      taggingAlbums: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_TAG],
      setTaggingAlbum: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.SETTINGS_MANAGE],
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
