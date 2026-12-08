import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { MediaMissingController } from "./media-missing.controller.js";

/*
  THE MISSING-PICTURE CLEANUP'S RIGHTS (os-mediatar-eltunt-kepek PR 2b; acrobot 69025, barracuda on #3329). A cleanup deletes across many
  pictures at once, so both its dry run and the cleanup are at the share level (OWNER, ADMIN), not the tagging level. What turns this red:
  either route without `mediatar.share`; a new route on this controller with no line here.
*/
describe("MediaMissingController: the right of every route", () => {
  it("the dry run and the cleanup need mediatar.view, mediatar.tag and mediatar.share", () => {
    const proto = MediaMissingController.prototype as unknown as Record<
      string,
      unknown
    >;
    const share = [
      PERMISSIONS.MEDIATAR_VIEW,
      PERMISSIONS.MEDIATAR_TAG,
      PERMISSIONS.MEDIATAR_SHARE,
    ];
    const expected: Record<string, string[]> = { dryRun: share, clean: share };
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
