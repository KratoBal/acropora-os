import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";

import { AquariumMeasurementsRepository } from "../../aquariums/aquarium-measurements.repository.js";
import { DashboardRepository } from "../../dashboard/dashboard.repository.js";
import { AquariumMeasurementsService } from "../../aquariums/aquarium-measurements.service.js";
import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";

import { AquaWizClient, type AquaWizFetch } from "./aquawiz.client.js";
import { AquaWizSyncService } from "./aquawiz-sync.service.js";

/**
 * THE IMPORT'S WRITE, MEASURED AGAINST A REAL POSTGRESQL, over the real measurement repository and service.
 *
 * What a repository stand-in cannot prove: that an unattended write (no actor) is accepted by the schema (`measuredById` and the domain
 * event's actor stay null), that the unique client operation id is the duplicate guard in the database, that one run writes ONE occasion
 * with two rows, and that no notification goes out. The manufacturer is a fake `fetch`; the network is never touched.
 */
const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

const AQUARIUM_NUMBER = `AQW-SYNC-${Date.now() % 1_000_000}`;
const SERIAL = "KH0009-IT";
const HOUR = 3_600_000;
const TEST_ACTOR_PREFIX = "aquawiz-sync-";
const NOW = new Date(Date.now());

describe("AquaWiz sync integration", { skip: !runIntegration }, () => {
  let aquariumId = "";
  const pushes: unknown[] = [];

  function buildSync(readingAt: number) {
    const fetchImpl: AquaWizFetch = async (input) => {
      if (input.endsWith("/KH/auth"))
        return new Response(
          JSON.stringify({ access_token: "t", tokenExp: 3600 }),
          { status: 200 },
        );
      return new Response(
        JSON.stringify({
          results: [[readingAt, { field22: 7600, field27: 8200 }]],
        }),
        { status: 200 },
      );
    };
    const measurements = new AquariumMeasurementsService(
      new AquariumMeasurementsRepository(),
      {} as never,
      {
        notifyAquariumMeasurementRecorded: (call: unknown) => pushes.push(call),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return new AquaWizSyncService(
      {
        resolve: async () => ({
          username: "u@example.invalid",
          password: "not-a-real-password",
          serialNumber: SERIAL,
          aquariumId,
        }),
      } as never,
      measurements,
      () => new AquaWizClient({ fetchImpl, now: () => NOW.getTime() }),
    );
  }

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    aquariumId = (
      await prisma.aquarium.create({
        data: {
          aquariumNumber: AQUARIUM_NUMBER,
          name: "AquaWiz sync integration aquarium",
          ownershipType: "OWN",
        },
      })
    ).id;
  });

  after(async () => {
    await prisma.aquariumMeasurement.deleteMany({ where: { aquariumId } });
    await prisma.domainEvent.deleteMany({ where: { aggregateId: aquariumId } });
    await prisma.aquarium.deleteMany({
      where: { aquariumNumber: AQUARIUM_NUMBER },
    });
    await prisma.user.deleteMany({
      where: { email: { startsWith: TEST_ACTOR_PREFIX } },
    });
    nincsMaradek([
      {
        nev: "the suite's measurement rows stayed after the cleanup",
        darab: await prisma.aquariumMeasurement.count({
          where: { aquariumId },
        }),
      },
      {
        nev: "the suite's domain events stayed after the cleanup",
        darab: await prisma.domainEvent.count({
          where: { aggregateId: aquariumId },
        }),
      },
      {
        nev: "the suite's user stayed after the cleanup",
        darab: await prisma.user.count({
          where: { email: { startsWith: TEST_ACTOR_PREFIX } },
        }),
      },
      {
        nev: "the suite's aquarium stayed after the cleanup",
        darab: await prisma.aquarium.count({
          where: { aquariumNumber: AQUARIUM_NUMBER },
        }),
      },
    ]);
  });

  it("the hourly import leaves the dashboard's recent-activity list to the colleagues: a manual measurement saved BEFORE twelve imports is still listed after them, and the imports write `imported` events, never `recorded`", async () => {
    const actor = await prisma.user.create({
      data: {
        email: `${TEST_ACTOR_PREFIX}${Date.now()}@example.invalid`,
        displayName: `AquaWiz sync actor ${Date.now()}`,
        role: "ADMIN",
      },
    });
    // a colleague's own save: the repository's default origin, the event the dashboard lists
    await new AquariumMeasurementsRepository().create(
      aquariumId,
      {
        measuredAt: new Date(NOW.getTime() - 6 * HOUR).toISOString(),
        values: [{ parameterCode: "PH", value: 7.1 }],
      },
      actor.id,
    );
    for (let i = 0; i < 12; i += 1)
      assert.equal(
        (await buildSync(NOW.getTime() - (400 + i) * 60_000).runOnce(NOW))
          .outcome,
        "WRITTEN",
      );

    const events = await prisma.domainEvent.groupBy({
      by: ["eventType"],
      where: { aggregateId: aquariumId },
      _count: true,
    });
    const activity = await new DashboardRepository().activity();

    assert.deepEqual(
      Object.fromEntries(events.map((e) => [e.eventType, e._count])),
      {
        "aquarium-measurement.recorded": 1,
        "aquarium-measurement.imported": 24,
      },
    );
    assert.ok(
      activity.items.some(
        (item) =>
          item.kind === "MEASUREMENT_RECORDED" &&
          item.actorName === actor.displayName,
      ),
      "the colleague's measurement is still in the recent-activity list after twelve imports",
    );
    assert.ok(
      activity.items.every(
        (item) =>
          item.kind !== "MEASUREMENT_RECORDED" || item.actorName !== null,
      ),
      "no actor-less (imported) measurement entry in the list",
    );
    // the next tests count the rows of this aquarium: leave it empty
    await prisma.aquariumMeasurement.deleteMany({ where: { aquariumId } });
    await prisma.domainEvent.deleteMany({ where: { aggregateId: aquariumId } });
  });

  it("writes one occasion with a KH row and a pH row, source AQUAWIZ, no colleague as the recorder, and sends no notification", async () => {
    const at = NOW.getTime() - 20 * 60_000;

    const run = await buildSync(at).runOnce(NOW);

    assert.equal(run.outcome, "WRITTEN");
    const rows = await prisma.aquariumMeasurement.findMany({
      where: { aquariumId },
      orderBy: { parameterCode: "asc" },
    });
    assert.deepEqual(
      rows.map((row) => [row.parameterCode, row.value.toNumber(), row.unit]),
      [
        ["KH", 7.6, "dKH"],
        ["PH", 8.2, "pH"],
      ],
    );
    for (const row of rows) {
      assert.equal(row.source, "AQUAWIZ");
      assert.equal(row.measuredById, null);
      assert.equal(row.measuredAt.getTime(), at);
      assert.equal(row.clientOperationId, `aquawiz:${SERIAL}:${at}`);
    }
    const events = await prisma.domainEvent.findMany({
      where: { aggregateId: aquariumId },
    });
    assert.equal(events.length, 2);
    assert.ok(events.every((event) => event.actorUserId === null));
    assert.equal(pushes.length, 0, "no notification for the import");
  });

  it("the same reading again, and two runs at once, leave the same two rows", async () => {
    const at = NOW.getTime() - 20 * 60_000;

    const [first, second] = await Promise.all([
      buildSync(at).runOnce(NOW),
      buildSync(at).runOnce(NOW),
    ]);

    assert.ok(
      ["ALREADY_PRESENT", "WRITTEN"].includes(first.outcome) &&
        ["ALREADY_PRESENT", "WRITTEN"].includes(second.outcome),
      `${first.outcome} / ${second.outcome}`,
    );
    assert.equal(
      await prisma.aquariumMeasurement.count({ where: { aquariumId } }),
      2,
    );
    assert.equal(
      await prisma.domainEvent.count({ where: { aggregateId: aquariumId } }),
      2,
    );
  });

  it("ten readings, each written by two runs at once: no run fails, and every reading is one occasion", async () => {
    const before = await prisma.aquariumMeasurement.count({
      where: { aquariumId },
    });
    const outcomes: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const at = NOW.getTime() - (200 + i) * 60_000;
      const runs = await Promise.all([
        buildSync(at).runOnce(NOW),
        buildSync(at).runOnce(NOW),
      ]);
      outcomes.push(...runs.map((run) => `${run.outcome}:${run.code ?? ""}`));
    }

    assert.ok(
      outcomes.every((outcome) => /^(WRITTEN|ALREADY_PRESENT):$/.test(outcome)),
      outcomes.join(" "),
    );
    assert.equal(
      await prisma.aquariumMeasurement.count({ where: { aquariumId } }),
      before + 20,
    );
  });

  it("a later reading is a new occasion next to the others", async () => {
    const before = await prisma.aquariumMeasurement.count({
      where: { aquariumId },
    });
    const later = NOW.getTime() - 5 * 60_000;

    const run = await buildSync(later).runOnce(NOW);

    assert.equal(run.outcome, "WRITTEN");
    assert.equal(
      await prisma.aquariumMeasurement.count({ where: { aquariumId } }),
      before + 2,
    );
  });
});
