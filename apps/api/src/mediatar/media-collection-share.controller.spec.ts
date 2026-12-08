import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { MediaCollectionShareController } from "./media-collection-share.controller.js";

/*
  THE RIGHTS OF A LINK FROM A COLLECTION (card 93949ded). The address in the answer is the secret that opens the pictures, so the route
  needs the share links' narrow right (mediatar.share) next to mediatar.view, NOT the tag right the collections' own writes ask. What
  turns this red: the route on mediatar.view or mediatar.tag only; a new route on this controller with no line here.
*/
describe("MediaCollectionShareController: the right of every route", () => {
  it("making a link needs mediatar.view and mediatar.share", () => {
    const proto = MediaCollectionShareController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routes = Object.getOwnPropertyNames(proto).filter(
      (n) => n !== "constructor",
    );
    assert.deepEqual(routes, ["share"]);
    assert.deepEqual(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto.share as object),
      [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE],
    );
  });
});
