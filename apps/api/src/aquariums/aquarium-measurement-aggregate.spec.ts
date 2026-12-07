import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { PERMISSIONS, ROLE_PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { REEFCLUB_MANUAL_SOURCE } from "../reefclub/reefclub-aquariums.service.js";
import {
  aggregateMeasurements,
  decimalsOf,
  maskCell,
  percentile,
} from "./aquarium-measurement-aggregate.js";
import {
  REEFCLUB_MANUAL_SOURCE_VALUE,
  type LatestValue,
} from "./aquarium-measurement-aggregate.repository.js";
import { AquariumMeasurementAggregateService } from "./aquarium-measurement-aggregate.service.js";
import { AquariumsController } from "./aquariums.controller.js";
import { AquariumMeasurementAggregateQueryDto } from "./dto/aquarium-measurement-aggregate.dto.js";

/*
  A VÍZMÉRÉSEK ÖSSZESÍTÉSE (task os-vizmeres-osszesites; barracuda 68413: 13a a forrás szerinti szűrés és hogy a válasz megmondja, miből áll;
  14 a sáv-szélesség paraméter). MI PIROSÍT: 30 akvárium alatt BÁRMI kijön (akár a darabszám); egy 5 alatti cella számként jön ki; a hihető
  tartományon kívüli érték beleszámít; a percentilis vagy az arány nem az, amit az SQL-es `percentile_cont` adna; a sáv a szélesség többszöröséről
  nem indul; a forrás-szűrő nem jut el a lekérdezésig, vagy a válasz nem mondja meg a forrásokat; más paraméterre kitalált hihető tartomány;
  a végpont nem csak az adminé; a válaszban új mező jelenik meg (egy sor-szintű adat így csúszhatna ki).
*/
const values = (list: number[], manualFrom = Infinity): LatestValue[] =>
  list.map((value) => ({ value, manual: value >= manualFrom }));
const RANGE = { min: 100, max: 800 };
const TARGET = { min: 380, max: 450 };
const base = { plausible: RANGE, target: TARGET, binWidth: 10 };
/** 30 distinct values 400..429 */
const thirty = Array.from({ length: 30 }, (_, i) => 400 + i);

describe("aggregateMeasurements: the small-number rules", () => {
  it("under 30 aquariums NOTHING comes out, not even the count; the outliers do not count toward the 30", () => {
    const r29 = aggregateMeasurements({
      ...base,
      values: values(thirty.slice(1)),
    });
    assert.deepEqual(r29, {
      available: false,
      reason: "too_few_aquariums",
      minimumAquariums: 30,
    });
    // 29 valid + 5 outside the plausible range is still 29
    const withOutliers = aggregateMeasurements({
      ...base,
      values: values([...thirty.slice(1), 5, 6, 7, 900, 1000]),
    });
    assert.equal(withOutliers.available, false);
    assert.equal(
      aggregateMeasurements({ ...base, values: values(thirty) }).available,
      true,
    );
  });

  it("a cell of 1 to 4 aquariums is '<5', 5 and more is the number, and an empty cell does not appear", () => {
    assert.deepEqual([0, 1, 4, 5, 30].map(maskCell), [0, "<5", "<5", 5, 30]);
    const list = [
      ...Array(26).fill(405), // [400,410): 26
      ...Array(3).fill(415), // [410,420): 3 -> "<5"
      ...Array(1).fill(445), // [440,450): 1 -> "<5"
      ...Array(5).fill(455), // [450,460): 5
    ];
    assert.equal(list.length, 35);
    const r = aggregateMeasurements({ ...base, values: values(list) });
    assert.equal(r.available, true);
    if (!r.available) return;
    assert.deepEqual(r.bins, [
      { from: 400, to: 410, akvarium: 26 },
      { from: 410, to: 420, akvarium: "<5" },
      { from: 440, to: 450, akvarium: "<5" },
      { from: 450, to: 460, akvarium: 5 },
    ]);
  });

  it("the outside-the-range count is a number from 5 up, '<5' below, and 0 stays 0", () => {
    const run = (outside: number) =>
      aggregateMeasurements({
        ...base,
        values: values([...thirty, ...Array(outside).fill(5000)]),
      });
    const kinds = [0, 2, 5].map((n) => {
      const r = run(n);
      return r.available ? r.kiszurtHihetoTartomanyonKivul : null;
    });
    assert.deepEqual(kinds, [0, "<5", 5]);
  });
});

describe("aggregateMeasurements: the numbers", () => {
  it("the percentiles are the interpolated ones of Postgres' percentile_cont, rounded to the width's precision", () => {
    const r = aggregateMeasurements({ ...base, values: values(thirty) });
    assert.equal(r.available, true);
    if (!r.available) return;
    // positions 2.9, 7.25, 14.5, 21.75, 26.1 of 0..29 on 400..429
    assert.deepEqual(r.percentiles, {
      p10: 403,
      p25: 407,
      p50: 415,
      p75: 422,
      p90: 426,
    });
    assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
    assert.equal(percentile([7], 0.9), 7);
    // a half-width of 0.5 keeps one decimal
    assert.equal(decimalsOf(0.5), 1);
    assert.equal(decimalsOf(10), 0);
    assert.equal(decimalsOf(0.25), 2);
  });

  it("the target shares: below, inside (both ends belong to it) and above, and whether the target's ends fall on bin edges", () => {
    const list = [
      ...Array(10).fill(300), // below
      ...Array(12).fill(380), // inside, on the lower end
      ...Array(5).fill(450), // inside, on the upper end
      ...Array(3).fill(451), // above
    ];
    const r = aggregateMeasurements({ ...base, values: values(list) });
    assert.equal(r.available, true);
    if (!r.available) return;
    assert.deepEqual(r.target, {
      min: 380,
      max: 450,
      belowPercent: 33,
      inPercent: 57,
      abovePercent: 10,
      onBinEdges: true,
    });
    // a width of 20 puts 380 on an edge and 450 inside a bin (barracuda 68413, 14: the width is a parameter for this)
    const wide = aggregateMeasurements({
      ...base,
      binWidth: 20,
      values: values(list),
    });
    assert.equal(wide.available && wide.target?.onBinEdges, false);
    const narrow = aggregateMeasurements({
      ...base,
      binWidth: 10,
      values: values(list),
    });
    assert.equal(narrow.available && narrow.target?.onBinEdges, true);
    // no target (fresh water): no shares at all
    const none = aggregateMeasurements({
      ...base,
      target: null,
      values: values(list),
    });
    assert.equal(none.available && none.target, null);
  });

  it("the bins start at the multiples of the width, in order, with the open tails apart and a width of 0.5 keeping its decimals", () => {
    const list = [339.9, 340, 420, 449.9, 450, 499.9, 500, 760, ...thirty];
    const r = aggregateMeasurements({
      ...base,
      values: values([...list, ...list, ...list, ...list, ...list]),
      binWidth: 20,
      tailBelow: 340,
      tailAbove: 500,
    });
    assert.equal(r.available, true);
    if (!r.available) return;
    const edges = r.bins.map((b) => [b.from, b.to]);
    assert.deepEqual(edges[0], [null, 340]);
    assert.deepEqual(edges.at(-1), [500, null]);
    for (const [from, to] of edges.slice(1, -1)) {
      assert.equal((from as number) % 20, 0);
      assert.equal((to as number) - (from as number), 20);
    }
    // sorted by position
    const flat: number[] = r.bins.map((b) =>
      b.from === null ? -Infinity : b.from,
    );
    assert.deepEqual(
      flat,
      [...flat].sort((a, b) => a - b),
    );
    // 0.5: 7.75 is in [7.5, 8)
    const kh = aggregateMeasurements({
      plausible: { min: 0, max: 30 },
      target: { min: 7, max: 9 },
      binWidth: 0.5,
      values: values(Array(30).fill(7.75)),
    });
    assert.equal(kh.available, true);
    if (kh.available) {
      assert.deepEqual(kh.bins, [{ from: 7.5, to: 8, akvarium: 30 }]);
      assert.equal(kh.target?.onBinEdges, true);
    }
  });

  it("the sources say how many aquariums came from the shop or maintenance and how many from the customer's app, with the small cells masked", () => {
    const r = aggregateMeasurements({
      ...base,
      values: values([...thirty.slice(0, 27), 500, 501, 502], 500),
    });
    assert.equal(r.available, true);
    if (r.available) assert.deepEqual(r.sources, { SHOP: 27, MANUAL: "<5" });
  });

  it("the answer carries aggregates only: the key set is pinned, so a new field is a decision and not an accident", () => {
    const r = aggregateMeasurements({ ...base, values: values(thirty) });
    assert.deepEqual(Object.keys(r).sort(), [
      "akvarium",
      "available",
      "binWidth",
      "bins",
      "kiszurtHihetoTartomanyonKivul",
      "percentiles",
      "plausibleRange",
      "sources",
      "target",
    ]);
    if (r.available) {
      for (const bin of r.bins)
        assert.deepEqual(Object.keys(bin).sort(), ["akvarium", "from", "to"]);
    }
  });
});

describe("AquariumMeasurementAggregateService", () => {
  const dto = (over: Record<string, unknown> = {}) =>
    plainToInstance(AquariumMeasurementAggregateQueryDto, {
      parameter: "KALCIUM",
      binWidth: "10",
      ...over,
    });
  const make = (rows: LatestValue[] = values(thirty)) => {
    const asked: unknown[] = [];
    const service = new AquariumMeasurementAggregateService({
      latestPerAquarium: (input: unknown) => {
        asked.push(input);
        return Promise.resolve(rows);
      },
    } as never);
    return { service, asked };
  };
  const NOW = new Date("2026-12-07T15:00:00.000Z");

  it("calcium has the approved plausible range, the sea water, all sources and the 12 months back from now (UTC), and the answer names the filter it ran with", async () => {
    const { service, asked } = make();
    const r = await service.aggregate(dto(), NOW);
    assert.deepEqual(asked, [
      {
        parameter: "KALCIUM",
        unit: "mg/l",
        waterType: "TENGERI",
        source: "ALL",
        since: new Date("2025-12-07T15:00:00.000Z"),
      },
    ]);
    assert.equal(r.available, true);
    if (!r.available) return;
    assert.deepEqual(
      [
        r.parameter,
        r.unit,
        r.waterType,
        r.source,
        r.windowMonths,
        r.plausibleRange,
      ],
      ["KALCIUM", "mg/l", "TENGERI", "ALL", 12, { min: 100, max: 800 }],
    );
    assert.deepEqual(r.target && [r.target.min, r.target.max], [380, 450]);
  });

  it("the source filter and the water type reach the query, and fresh water has no target share", async () => {
    const { service, asked } = make();
    const r = await service.aggregate(
      dto({ source: "MANUAL", waterType: "EDESVIZI" }),
      NOW,
    );
    assert.deepEqual(
      [
        (asked[0] as { source: string }).source,
        (asked[0] as { waterType: string }).waterType,
      ],
      ["MANUAL", "EDESVIZI"],
    );
    assert.equal(r.available && r.source, "MANUAL");
    assert.equal(r.available && r.target, null);
  });

  it("another parameter has NO invented plausible range: it is 400 unless the caller gives min and max; a given range is used", async () => {
    const { service, asked } = make();
    await assert.rejects(
      service.aggregate(dto({ parameter: "MAGNEZIUM" }), NOW),
      (e: BadRequestException) =>
        e instanceof BadRequestException &&
        (e.getResponse() as { code: string }).code ===
          "plausible_range_required",
    );
    assert.equal(asked.length, 0);
    const inRange = make(
      values(Array.from({ length: 30 }, (_, i) => 1000 + i)),
    );
    const r = await inRange.service.aggregate(
      dto({ parameter: "MAGNEZIUM", min: 800, max: 1800 }),
      NOW,
    );
    assert.equal(r.available && r.plausibleRange.min, 800);
    assert.equal(r.available && r.target?.min, 1250);
  });

  it("a range or tails the wrong way round are 400, and fewer than 30 aquariums pass through as the empty answer", async () => {
    const { service } = make(values(thirty.slice(0, 10)));
    for (const bad of [
      { min: 500, max: 400 },
      { min: 400, max: 400 },
      { tailBelow: 500, tailAbove: 400 },
    ])
      await assert.rejects(
        service.aggregate(dto(bad), NOW),
        BadRequestException,
        JSON.stringify(bad),
      );
    const r = await service.aggregate(dto(), NOW);
    assert.deepEqual(r, {
      available: false,
      reason: "too_few_aquariums",
      minimumAquariums: 30,
    });
  });
});

describe("AquariumMeasurementAggregateQueryDto", () => {
  const problems = async (q: Record<string, unknown>) =>
    (await validate(plainToInstance(AquariumMeasurementAggregateQueryDto, q)))
      .map((e) => e.property)
      .sort();

  it("takes the query strings as numbers, needs the parameter and the width, and refuses anything off the lists", async () => {
    assert.deepEqual(
      await problems({ parameter: "KALCIUM", binWidth: "10" }),
      [],
    );
    assert.deepEqual(
      await problems({
        parameter: "KH",
        binWidth: "0.5",
        source: "SHOP",
        waterType: "EDESVIZI",
        min: "0",
        max: "30",
        tailBelow: "5",
        tailAbove: "12",
      }),
      [],
    );
    assert.deepEqual(await problems({ binWidth: "10" }), ["parameter"]);
    assert.deepEqual(await problems({ parameter: "KALCIUM" }), ["binWidth"]);
    for (const bad of [
      { parameter: "NINCS", binWidth: "10" },
      { parameter: "KALCIUM", binWidth: "0" },
      { parameter: "KALCIUM", binWidth: "-5" },
      { parameter: "KALCIUM", binWidth: "100000" },
      { parameter: "KALCIUM", binWidth: "abc" },
      { parameter: "KALCIUM", binWidth: "10", source: "RAW" },
      { parameter: "KALCIUM", binWidth: "10", waterType: "SOS" },
      { parameter: "KALCIUM", binWidth: "10", min: "x" },
    ])
      assert.notDeepEqual(await problems(bad), [], JSON.stringify(bad));
  });
});

describe("the route", () => {
  it("is the admin's only (settings.manage: OWNER and ADMIN, not MANAGER), no new permission, and stands above :id", () => {
    const proto = AquariumsController.prototype as unknown as Record<
      string,
      object
    >;
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        proto.measurementAggregate!,
      ),
      [PERMISSIONS.SETTINGS_MANAGE],
    );
    assert.equal(
      Reflect.getMetadata("path", proto.measurementAggregate!),
      "measurement-aggregate",
    );
    for (const role of ["OWNER", "ADMIN"] as const)
      assert.ok(
        ROLE_PERMISSIONS[role].includes(PERMISSIONS.SETTINGS_MANAGE),
        role,
      );
    for (const role of Object.keys(ROLE_PERMISSIONS).filter(
      (r) => r !== "OWNER" && r !== "ADMIN",
    ))
      assert.ok(
        !ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS].includes(
          PERMISSIONS.SETTINGS_MANAGE,
        ),
        `${role} must not hold settings.manage`,
      );
    // above the GET :id route, or the framework would read "measurement-aggregate" as an aquarium id
    const names = Object.getOwnPropertyNames(AquariumsController.prototype);
    const getById = names.filter(
      (n) =>
        n !== "constructor" &&
        Reflect.getMetadata(
          "path",
          (AquariumsController.prototype as never)[n],
        ) === ":id" &&
        Reflect.getMetadata(
          "method",
          (AquariumsController.prototype as never)[n],
        ) === 0,
    );
    assert.equal(getById.length, 1);
    assert.ok(
      names.indexOf("measurementAggregate") < names.indexOf(getById[0]!),
    );
  });

  it("the source value matching the ReefClub's own is the same string (the repository keeps a copy to avoid a circular import)", () => {
    assert.equal(REEFCLUB_MANUAL_SOURCE_VALUE, REEFCLUB_MANUAL_SOURCE);
  });
});
