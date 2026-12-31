import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { IcpReportsController } from "./icp-reports.controller.js";

/**
 * WHAT TURNS THIS RED: a route of the ICP menu without the `icp.view` right (the menu entry is gated by it, the data must be too), a
 * write that does not ask for `aquariums.manage`, or a route nobody planned. The only writes are the laboratory's letter (card
 * d9f9761f): the re-read of a report lives on the aquarium page.
 */
describe("IcpReportsController jogkörei", () => {
  const prototype = IcpReportsController.prototype as unknown as Record<
    string,
    object
  >;
  const rights = (method: string) =>
    Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, prototype[method]!);
  // RequestMethod: GET 0, POST 1, PUT 2, DELETE 3, PATCH 4
  const verb = (method: string) =>
    Reflect.getMetadata("method", prototype[method]!);

  it("a két olvasó icp.view-t ÉS aquariums.view-t kér (mindkettőt, nem bármelyiket)", () => {
    for (const method of ["list", "detail"]) {
      assert.deepEqual(
        rights(method),
        [PERMISSIONS.ICP_VIEW, PERMISSIONS.AQUARIUMS_VIEW],
        method,
      );
      assert.equal(verb(method), 0, method);
    }
  });

  it("a levél három írása icp.view-t ÉS aquariums.manage-t kér, és más végpont nincs", () => {
    const writes = { requestLetter: 1, saveLetter: 4, approveLetter: 1 };
    for (const [method, expected] of Object.entries(writes)) {
      assert.deepEqual(
        rights(method),
        [PERMISSIONS.ICP_VIEW, PERMISSIONS.AQUARIUMS_MANAGE],
        method,
      );
      assert.equal(verb(method), expected, method);
    }
    assert.deepEqual(
      Object.getOwnPropertyNames(IcpReportsController.prototype)
        .filter((name) => name !== "constructor")
        .sort(),
      ["detail", "list", ...Object.keys(writes)].sort(),
    );
  });
});
