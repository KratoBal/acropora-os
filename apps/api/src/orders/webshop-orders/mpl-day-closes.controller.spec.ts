import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";
import { PATH_METADATA } from "@nestjs/common/constants.js";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { MplDayClosesController } from "./mpl-day-closes.controller.js";

/** RED WHEN: a handover list (it names the recipients) can be read without `orders.manage`, or the paths move from under the page. */
describe("MplDayClosesController", () => {
  it("is behind orders.manage on both paths", () => {
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, MplDayClosesController),
      "webshop-orders/mpl/day-closes",
    );
    const paths: Record<string, unknown> = {};
    for (const name of ["list", "manifest"] as const) {
      const handler = MplDayClosesController.prototype[name];
      assert.deepEqual(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler), [
        PERMISSIONS.ORDERS_MANAGE,
      ]);
      paths[name] = Reflect.getMetadata(PATH_METADATA, handler);
    }
    assert.deepEqual(paths, {
      list: "/",
      manifest: ":closeId/manifests/:manifestId",
    });
  });
});
