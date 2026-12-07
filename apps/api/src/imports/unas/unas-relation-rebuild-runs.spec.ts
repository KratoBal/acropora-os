import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { RequestMethod } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { PERMISSIONS, type UnasRelationRebuildRun } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { UnasSyncRunsQueryDto } from "./dto/unas-sync-runs-query.dto.js";
import { UnasRelationRebuildRunsController } from "./unas-relation-rebuild-runs.controller.js";
import { UnasRelationRebuildRunsRepository } from "./unas-relation-rebuild-runs.repository.js";
import {
  relationRebuildSchedulerStatus,
  UnasRelationRebuildRunsService,
} from "./unas-relation-rebuild-runs.service.js";

/*
  THE READ-ONLY RUN LIST OF THE RELATION REBUILD (task os-kapcsolat-ujraepites-futasok). What turns this red: a second route (a write) on the controller;
  the route open to anyone (no permission) or on another permission than the product sync's list beside it; the scheduler status disagreeing with the
  scheduler's own configuration (the switch, the quiet window), or an INVALID configuration reported as "switched off" (the to-do is opposite: fix the
  value, not decide); the limit not bounded.
*/
// Nest keeps the HTTP method of a route under this metadata key
const METHOD_METADATA = "method";
const run = (
  over: Partial<UnasRelationRebuildRun> = {},
): UnasRelationRebuildRun => ({
  id: "r1",
  startedAt: "2026-12-07T01:10:00.000Z",
  completedAt: "2026-12-07T01:10:09.000Z",
  applied: false,
  stopped: false,
  errorCode: null,
  rowsBefore: 100,
  rowsPlanned: 102,
  similarRelationsPlanned: 60,
  similarRelationsWritten: 0,
  similarRelationsRemoved: 0,
  similarReferencesUnresolved: 1,
  accessoryRelationsPlanned: 42,
  accessoryRelationsWritten: 0,
  accessoryRelationsRemoved: 0,
  accessoryReferencesUnresolved: 0,
  unreadableSnapshots: 0,
  withoutExternalId: 0,
  ...over,
});

describe("UnasRelationRebuildRunsController", () => {
  it("is ONE read route, gated by products.view like the product sync's run list", () => {
    const proto =
      UnasRelationRebuildRunsController.prototype as unknown as Record<
        string,
        unknown
      >;
    const routes = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor",
    );
    assert.deepEqual(routes, ["list"]);
    const handler = proto.list as object;
    assert.equal(
      Reflect.getMetadata(METHOD_METADATA, handler),
      RequestMethod.GET,
    );
    assert.deepEqual(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler), [
      PERMISSIONS.PRODUCTS_VIEW,
    ]);
    assert.equal(
      Reflect.getMetadata("path", UnasRelationRebuildRunsController),
      "integrations/unas/relation-rebuild-runs",
    );
  });

  it("the limit is bounded: 1 to 100, 20 by default", async () => {
    const check = async (limit: unknown) =>
      (await validate(plainToInstance(UnasSyncRunsQueryDto, { limit }))).map(
        (e) => e.property,
      );
    assert.deepEqual(await check("14"), []);
    assert.deepEqual(await check("0"), ["limit"]);
    assert.deepEqual(await check("101"), ["limit"]);
    assert.equal(plainToInstance(UnasSyncRunsQueryDto, {}).limit, 20);
  });
});

describe("relationRebuildSchedulerStatus: the scheduler's own configuration, read the same way", () => {
  it("switched off (or not set) is off, with no window", () => {
    const off = {
      enabled: false,
      configInvalid: false,
      windowStartHour: null,
      windowEndHour: null,
    };
    assert.deepEqual(relationRebuildSchedulerStatus({}), off);
    assert.deepEqual(
      relationRebuildSchedulerStatus({
        UNAS_RELATION_REBUILD_SCHEDULE_ENABLED: "false",
      }),
      off,
    );
    assert.deepEqual(
      relationRebuildSchedulerStatus({
        UNAS_RELATION_REBUILD_SCHEDULE_ENABLED: "TRUE",
      }),
      off,
    ); // only the exact word switches it on, as the scheduler reads it
  });

  it("switched on gives its quiet window: the default and a set one", () => {
    assert.deepEqual(
      relationRebuildSchedulerStatus({
        UNAS_RELATION_REBUILD_SCHEDULE_ENABLED: "true",
      }),
      {
        enabled: true,
        configInvalid: false,
        windowStartHour: 2,
        windowEndHour: 5,
      },
    );
    assert.deepEqual(
      relationRebuildSchedulerStatus({
        UNAS_RELATION_REBUILD_SCHEDULE_ENABLED: "true",
        UNAS_RELATION_REBUILD_SCHEDULE_WINDOW_START_HOUR: "1",
        UNAS_RELATION_REBUILD_SCHEDULE_WINDOW_END_HOUR: "4",
      }),
      {
        enabled: true,
        configInvalid: false,
        windowStartHour: 1,
        windowEndHour: 4,
      },
    );
  });

  it("an INVALID value is its own case: switched on, but the configuration is wrong (not 'switched off')", () => {
    assert.deepEqual(
      relationRebuildSchedulerStatus({
        UNAS_RELATION_REBUILD_SCHEDULE_ENABLED: "true",
        UNAS_RELATION_REBUILD_SCHEDULE_WINDOW_START_HOUR: "99",
      }),
      {
        enabled: true,
        configInvalid: true,
        windowStartHour: null,
        windowEndHour: null,
      },
    );
  });
});

describe("UnasRelationRebuildRunsService", () => {
  it("answers the runs the repository gives, newest first as given, with the scheduler status beside them; the limit goes to the repository", async () => {
    const asked: number[] = [];
    const repository = {
      list: async (limit: number) => {
        asked.push(limit);
        return [
          run({ id: "new" }),
          run({ id: "old", startedAt: "2026-12-06T01:10:00.000Z" }),
        ];
      },
    } as unknown as UnasRelationRebuildRunsRepository;
    const answer = await new UnasRelationRebuildRunsService(repository).list(
      14,
      { UNAS_RELATION_REBUILD_SCHEDULE_ENABLED: "true" },
    );
    assert.deepEqual(asked, [14]);
    assert.deepEqual(
      answer.runs.map((r) => r.id),
      ["new", "old"],
    );
    assert.equal(answer.scheduler.enabled, true);
  });

  it("an empty table still answers, with the scheduler status: the empty page's reason comes from it", async () => {
    const repository = {
      list: async () => [],
    } as unknown as UnasRelationRebuildRunsRepository;
    const answer = await new UnasRelationRebuildRunsService(repository).list(
      20,
      {},
    );
    assert.deepEqual(answer, {
      scheduler: {
        enabled: false,
        configInvalid: false,
        windowStartHour: null,
        windowEndHour: null,
      },
      runs: [],
    });
  });
});
