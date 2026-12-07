import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { UnasRelationRebuildRunsRepository } from "./unas-relation-rebuild-runs.repository.js";

/*
  THE RUN LIST OF THE RELATION REBUILD, ON THE DATABASE (task os-kapcsolat-ujraepites-futasok). What turns this red: the list not newest first, the
  limit not applied, the dates not ISO strings (the page formats them), a run with no completion time failing, a counter missing from the answer.
  The rows are marked by an error code that carries this run's tag, and only they are looked at and removed (the table may hold other rows).
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "UnasRelationRebuildRunsRepository integration",
  { skip: gate.mode === "skip" },
  () => {
    const TAG = `RRR-INT-${Date.now() % 1_000_000}`;
    const repository = new UnasRelationRebuildRunsRepository();
    const ids: string[] = [];

    before(() => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
    });

    after(async () => {
      await prisma.unasRelationRebuildRun.deleteMany({
        where: { errorCode: { startsWith: TAG } },
      });
      nincsMaradek([
        {
          nev: "UnasRelationRebuildRun (a teszt sorai)",
          darab: await prisma.unasRelationRebuildRun.count({
            where: { errorCode: { startsWith: TAG } },
          }),
        },
      ]);
    });

    it("newest first, the limit applies, the dates are ISO strings, an unfinished run has no completion time, and every counter is there", async () => {
      const at = (minutes: number) =>
        new Date(Date.UTC(2099, 0, 1, 0, minutes));
      const make = async (
        minutes: number,
        data: Partial<{
          rowsBefore: number;
          rowsPlanned: number;
          applied: boolean;
          similarRelationsWritten: number;
          completedAt: Date | null;
        }>,
      ) => {
        const row = await prisma.unasRelationRebuildRun.create({
          data: {
            startedAt: at(minutes),
            completedAt: at(minutes),
            errorCode: `${TAG}-${minutes}`,
            ...data,
          },
          select: { id: true },
        });
        ids.push(row.id);
      };
      await make(1, { rowsBefore: 10, rowsPlanned: 12 });
      await make(3, { rowsBefore: 12, rowsPlanned: 12, completedAt: null });
      await make(2, {
        rowsBefore: 12,
        rowsPlanned: 11,
        applied: true,
        similarRelationsWritten: 5,
      });
      // the far-future start dates put these rows first among whatever the table holds
      const three = await repository.list(3);
      assert.deepEqual(
        three.map((r) => r.errorCode),
        [`${TAG}-3`, `${TAG}-2`, `${TAG}-1`],
      );
      assert.equal((await repository.list(2)).length, 2);
      assert.equal(three[0]!.startedAt, "2099-01-01T00:03:00.000Z");
      assert.equal(three[0]!.completedAt, null);
      assert.equal(three[1]!.completedAt, "2099-01-01T00:02:00.000Z");
      assert.equal(three[1]!.applied, true);
      assert.equal(three[1]!.similarRelationsWritten, 5);
      for (const key of [
        "rowsBefore",
        "rowsPlanned",
        "similarRelationsPlanned",
        "similarRelationsWritten",
        "similarRelationsRemoved",
        "similarReferencesUnresolved",
        "accessoryRelationsPlanned",
        "accessoryRelationsWritten",
        "accessoryRelationsRemoved",
        "accessoryReferencesUnresolved",
        "unreadableSnapshots",
        "withoutExternalId",
        "stopped",
        "id",
      ])
        assert.ok(key in three[0]!, key);
    });
  },
);
