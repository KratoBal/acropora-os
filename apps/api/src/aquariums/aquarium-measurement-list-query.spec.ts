import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  RequestMethod,
  ValidationPipe,
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import type { AuthenticatedUser } from "@acropora/types";

import { AquariumMeasurementsService } from "./aquarium-measurements.service.js";
import { AquariumsController } from "./aquariums.controller.js";
import { AquariumMeasurementListQueryDto } from "./dto/aquarium-measurement.dto.js";

/*
  THE MEASUREMENT LIST'S QUERY, ITS ROUTE AND THE LATEST VALUES' GUARD (task os-meresnaplo-lapozas; barracuda 70742).
  WHAT TURNS IT RED:
  - the query: a bad source, a time that is not ISO, a limit outside 1..5000 (an empty one included) or an unknown key passing;
    a good one refused, or its limit not turned into a number. Measured through the app's own pipe options; run it COMPILED
    (`pnpm test`): under tsx the decorator metadata is missing, and a pipe spec can be green there without validating;
  - the route: GET /aquariums/x/measurements/latest landing on another handler (an `:occasionId` route declared before it);
  - the guard: the latest values asking the aquarium guard for something else than the list does (a private ReefClub aquarium would
    then answer differently, or a shared one's read would not be logged the same way).
*/
const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});
const check = (value: Record<string, string>) =>
  pipe.transform(value, {
    type: "query",
    metatype: AquariumMeasurementListQueryDto,
  });

describe("the measurement list's query", () => {
  it("takes no key, and a full good query with the limit as a number", async () => {
    // no key: every option stays undefined (the class declares its fields), so the list runs today's query
    assert.deepEqual(
      Object.values(await check({})).filter((v) => v !== undefined),
      [],
    );
    const q = await check({
      source: "manual",
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-12-01T00:00:00.000Z",
      before: "2026-11-20T08:00:00.000Z",
      limit: "20",
    });
    assert.equal(q.limit, 20);
    assert.equal(q.source, "manual");
  });

  for (const [name, bad] of [
    ["an unknown source", { source: "robot" }],
    ["a time that is not ISO", { from: "tegnap" }],
    ["a cursor that is not ISO", { before: "123" }],
    ["a zero limit", { limit: "0" }],
    ["an empty limit", { limit: "" }],
    ["a limit over 5000", { limit: "5001" }],
    ["a fractional limit", { limit: "2.5" }],
    ["an unknown key", { page: "2" }],
  ] as const)
    it(`refuses ${name}`, async () => {
      await assert.rejects(() => check({ ...bad }), BadRequestException);
    });
});

describe("the latest values' route", () => {
  it("GET /aquariums/x/measurements/latest lands on the latest handler, before any :occasionId route", () => {
    const proto = AquariumsController.prototype as unknown as Record<
      string,
      unknown
    >;
    const gets = Object.getOwnPropertyNames(AquariumsController.prototype)
      .filter(
        (name) => typeof proto[name] === "function" && name !== "constructor",
      )
      .filter(
        (name) =>
          Reflect.getMetadata(METHOD_METADATA, proto[name] as object) ===
          RequestMethod.GET,
      )
      .map((name) => ({
        name,
        path: String(Reflect.getMetadata(PATH_METADATA, proto[name] as object)),
      }));
    const matches = (pattern: string, path: string) =>
      new RegExp(
        `^${pattern.replace(/:[A-Za-z]+/g, "[^/]+").replace(/\./g, "\\.")}$`,
      ).test(path);
    const first = gets.find((route) =>
      matches(route.path, "x/measurements/latest"),
    );
    assert.equal(first?.name, "latestMeasurements");
  });
});

describe("the latest values' guard", () => {
  it("asks the aquarium guard exactly what the list asks", async () => {
    const asked: unknown[][] = [];
    const aquariums = {
      detail: async (...args: unknown[]) => {
        asked.push(args);
        return { id: args[0] };
      },
    };
    const repository = {
      list: async () => ({ occasions: [] }),
      latest: async () => ({ values: [] }),
    };
    const recommendations = { approvedSegments: async () => new Map() };
    const service = new AquariumMeasurementsService(
      repository as never,
      aquariums as never,
      {} as never,
      {} as never,
      {} as never,
      recommendations as never,
      {} as never,
    );
    const user = { id: "u1" } as AuthenticatedUser;
    await service.list("aq-1", user);
    await service.latest("aq-1", user);
    assert.equal(asked.length, 2);
    assert.deepEqual(asked[1], asked[0]);
  });
});
