import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { MediaErasureController } from "./media-erasure.controller.js";

/*
  THE ERASURE REQUEST'S RIGHT (os-mediatar-eltunt-kepek PR 3b). It deletes for good, so it is at the share level (OWNER, ADMIN), as the
  cleanup. What turns this red: the route without `mediatar.share`; a new route on this controller with no line here.
*/
describe("MediaErasureController: the right of every route", () => {
  it("every route needs mediatar.view, mediatar.tag and mediatar.share", () => {
    const proto = MediaErasureController.prototype as unknown as Record<
      string,
      unknown
    >;
    const expected: Record<string, string[]> = {
      preview: [
        PERMISSIONS.MEDIATAR_VIEW,
        PERMISSIONS.MEDIATAR_TAG,
        PERMISSIONS.MEDIATAR_SHARE,
      ],
      request: [
        PERMISSIONS.MEDIATAR_VIEW,
        PERMISSIONS.MEDIATAR_TAG,
        PERMISSIONS.MEDIATAR_SHARE,
      ],
      list: [
        PERMISSIONS.MEDIATAR_VIEW,
        PERMISSIONS.MEDIATAR_TAG,
        PERMISSIONS.MEDIATAR_SHARE,
      ],
      get: [
        PERMISSIONS.MEDIATAR_VIEW,
        PERMISSIONS.MEDIATAR_TAG,
        PERMISSIONS.MEDIATAR_SHARE,
      ],
      immichDone: [
        PERMISSIONS.MEDIATAR_VIEW,
        PERMISSIONS.MEDIATAR_TAG,
        PERMISSIONS.MEDIATAR_SHARE,
      ],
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
