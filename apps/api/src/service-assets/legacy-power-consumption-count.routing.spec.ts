import "reflect-metadata";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Module, NotFoundException } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";

import { LegacyPowerConsumptionCountController } from "./legacy-power-consumption-count.controller.js";
import {
  LegacyPowerConsumptionCountSource,
  type LegacyPowerConsumptionCountRead,
} from "./legacy-power-consumption-count.source.js";
import { ServiceAssetsController } from "./service-assets.controller.js";
import { ServiceAssetsService } from "./service-assets.service.js";

/*
  THE COUNT'S ROUTE REACHES ITS CONTROLLER (kanban b9191d3a). The first version lived at `service/assets/legacy-power-consumption-count`, and on the stage (2026-12-09) it
  answered "Az eszköz nem található": the asset controller's `@Get(":id")`, registered first, took it. A unit spec of the summary could not see that. This boots both
  controllers in the module's order and asks. What turns it red: the count's path under `service/assets/` (or any path a `:id` route takes), a partner or supplier let in, the
  window parameter not reaching the reader. The POSITIVE CONTROL is the old path: here it IS shadowed (404 from the asset controller), so the test is able to see the failure it guards.
*/
const fakeRead = (since: Date): LegacyPowerConsumptionCountRead => {
  seenSince.push(since);
  return {
    rows: [],
    truncated: false,
    allActionRowsInWindow: 10,
    assetFamilyRowsInWindow: 4,
    newestAuditRowAt: new Date(),
  };
};
const seenSince: Date[] = [];
let user: Record<string, unknown> = {
  id: "u1",
  customerId: null,
  supplierId: null,
};

@Module({
  controllers: [ServiceAssetsController, LegacyPowerConsumptionCountController],
  providers: [
    {
      provide: ServiceAssetsService,
      useValue: {
        detail: () => {
          throw new NotFoundException("Az eszköz nem található.");
        },
      },
    },
    {
      provide: LegacyPowerConsumptionCountSource,
      useValue: { read: async (since: Date) => fakeRead(since) },
    },
  ],
})
class RoutingModule {}

describe("the drop count's route", () => {
  let app: INestApplication;
  let base: string;
  before(async () => {
    app = await NestFactory.create(RoutingModule, { logger: false });
    app.use(
      (request: { user?: unknown }, _response: unknown, next: () => void) => {
        request.user = user;
        next();
      },
    );
    await app.listen(0, "127.0.0.1");
    base = (await app.getUrl()).replace("[::1]", "127.0.0.1");
  });
  after(async () => {
    await app.close();
  });

  it("GET audit-counts/legacy-power-consumption reaches the count, with the window from `days`", async () => {
    seenSince.length = 0;
    const response = await fetch(
      `${base}/audit-counts/legacy-power-consumption?days=7`,
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      action: string;
      windowDays: number;
      control: { assetFamilyRowsInWindow: number };
      reading: string;
    };
    assert.equal(body.action, "asset.legacy-power-consumption-dropped");
    assert.equal(body.windowDays, 7);
    assert.equal(body.control.assetFamilyRowsInWindow, 4);
    assert.match(body.reading, /ERVENYES/);
    assert.equal(seenSince.length, 1);
    const days = (Date.now() - seenSince[0]!.getTime()) / 86_400_000;
    assert.ok(days > 6.99 && days < 7.01, String(days));
  });

  it("a day count that is not a whole number from 1 to 400 falls back to 30", async () => {
    for (const bad of ["0", "401", "abc", "1.5", ""]) {
      const body = (await (
        await fetch(`${base}/audit-counts/legacy-power-consumption?days=${bad}`)
      ).json()) as { windowDays: number };
      assert.equal(body.windowDays, 30, bad);
    }
  });

  it("POSITIVE CONTROL: the OLD path under service/assets/ IS taken by the asset controller's :id route (404 from it), which is why the count has a path of its own", async () => {
    const response = await fetch(
      `${base}/service/assets/legacy-power-consumption-count`,
    );
    assert.equal(response.status, 404);
    assert.match(
      JSON.stringify(await response.json()),
      /Az eszköz nem található/,
    );
  });

  it("a partner or supplier account is refused (403)", async () => {
    const before = user;
    for (const bound of [{ customerId: "c1" }, { supplierId: "s1" }]) {
      user = { ...before, ...bound };
      assert.equal(
        (await fetch(`${base}/audit-counts/legacy-power-consumption`)).status,
        403,
        JSON.stringify(bound),
      );
    }
    user = before;
  });
});
