import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";

import { NavIncomingInvoiceController } from "./nav-incoming-invoice.controller.js";

/**
 * WHAT TURNS THIS RED: a `:id` route declared above a static route of the same shape. Nest registers routes in declaration order, so
 * `GET integrations/nav/invoices/sync-runs` fell into `detail("sync-runs")` and answered 404 "A NAV számla nem található." (measured on the
 * test API 2026-12-01, card a09a22de): the runs list was unreachable.
 */
describe("NavIncomingInvoiceController route order", () => {
  const routes = Object.getOwnPropertyNames(
    NavIncomingInvoiceController.prototype,
  )
    .filter((name) => name !== "constructor")
    .map((name) => {
      const handler = (
        NavIncomingInvoiceController.prototype as unknown as Record<
          string,
          () => unknown
        >
      )[name]!;
      return {
        name,
        method: Reflect.getMetadata(METHOD_METADATA, handler) as number,
        path: Reflect.getMetadata(PATH_METADATA, handler) as string,
      };
    })
    .filter((route) => route.path !== undefined);

  it("declares every route the controller serves", () => {
    assert.deepEqual(
      routes.map((route) => route.path),
      ["/", "sync", "sync-runs/:runId", "sync-runs", ":id"],
    );
  });

  it("declares the static GET sync-runs routes before the GET :id route", () => {
    const at = (path: string) =>
      routes.findIndex((route) => route.path === path);
    assert.ok(at(":id") > at("sync-runs"), "sync-runs must come before :id");
    assert.ok(at(":id") > at("sync-runs/:runId"));
  });
});
