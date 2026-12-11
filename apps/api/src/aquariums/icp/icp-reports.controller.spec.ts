import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { IcpReportsController } from "./icp-reports.controller.js";

/**
 * WHAT TURNS THIS RED: a route of the ICP menu without the `icp.view` right (the menu entry is gated by it, the data must be too), a
 * route that is not a read (the menu has no write: the re-read lives on the aquarium page), or a third route nobody planned.
 */
describe("IcpReportsController jogkörei", () => {
  const methodsOf = () =>
    Object.getOwnPropertyNames(IcpReportsController.prototype).filter(
      (name) => name !== "constructor",
    );

  it("mindkét végpont icp.view-t ÉS aquariums.view-t kér (mindkettőt, nem bármelyiket)", () => {
    for (const method of ["list", "detail"] as const)
      assert.deepEqual(
        Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          IcpReportsController.prototype[method],
        ),
        [PERMISSIONS.ICP_VIEW, PERMISSIONS.AQUARIUMS_VIEW],
        method,
      );
  });

  it("csak két olvasó végpont van, írás nincs", () => {
    assert.deepEqual(methodsOf().sort(), ["detail", "list"]);
    for (const name of methodsOf())
      assert.equal(
        // RequestMethod: GET 0, POST 1, PUT 2, DELETE 3, PATCH 4
        Reflect.getMetadata(
          "method",
          (IcpReportsController.prototype as unknown as Record<string, object>)[
            name
          ]!,
        ),
        0,
        name,
      );
  });
});
