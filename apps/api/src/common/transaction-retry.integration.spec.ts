import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "./integration-database.js";
import { retryOnSerializationConflict } from "./transaction-retry.util.js";

const gate = integrationDatabaseGate(process.env);

/*
  A REAL DEADLOCK. The unit test makes up the error; this one asks Postgres and Prisma what it looks like. WHAT TURNS IT RED: the
  victim's error is not recognised, and the caller gets it instead of a second try.
*/
describe(
  "retrying a transaction on the real database",
  { skip: gate.mode === "skip" },
  () => {
    before(() => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
    });
    after(() => prisma.$disconnect());

    it("two transactions that lock in opposite order both finish", async () => {
      let attempts = 0;
      let holding = 0;
      let bothHold: () => void = () => undefined;
      const met = new Promise<void>((resolve) => (bothHold = resolve));
      const lockBoth = (first: number, second: number) =>
        retryOnSerializationConflict(() =>
          prisma.$transaction(async (tx) => {
            attempts += 1;
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(727001, ${first}::int)::text`;
            if (++holding === 2) bothHold();
            await met;
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(727001, ${second}::int)::text`;
            return first;
          }),
        );
      assert.deepEqual(
        await Promise.all([lockBoth(1, 2), lockBoth(2, 1)]),
        [1, 2],
      );
      assert.equal(attempts, 3, "one victim, tried once more");
    });
  },
);
