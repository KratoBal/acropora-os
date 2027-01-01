import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { type Prisma, prisma } from "@acropora/database";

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

    /** Two transactions take the same two things in opposite order; each waits until both hold their first one. */
    const crossing = async (
      take: (tx: Prisma.TransactionClient, thing: 0 | 1) => Promise<unknown>,
    ) => {
      let attempts = 0;
      let holding = 0;
      let bothHold: () => void = () => undefined;
      const met = new Promise<void>((resolve) => (bothHold = resolve));
      const run = (first: 0 | 1, second: 0 | 1) =>
        retryOnSerializationConflict(() =>
          prisma.$transaction(async (tx) => {
            attempts += 1;
            await take(tx, first);
            if (++holding === 2) bothHold();
            await met;
            await take(tx, second);
            return first;
          }),
        );
      assert.deepEqual(await Promise.all([run(0, 1), run(1, 0)]), [0, 1]);
      assert.equal(attempts, 3, "one victim, tried once more");
    };

    it("two raw locks in opposite order: both finish", () =>
      crossing(
        (tx, thing) =>
          tx.$queryRaw`SELECT pg_advisory_xact_lock(727001, ${thing}::int)::text`,
      ));

    it("two model writes in opposite order: both finish", async () => {
      const code = (thing: 0 | 1) => `RETRYINT-${process.pid}-${thing}`;
      const mine = { code: { in: [code(0), code(1)] } };
      await prisma.warehouse.createMany({
        data: mine.code.in.map((each) => ({ code: each, name: each })),
      });
      try {
        await crossing((tx, thing) =>
          tx.warehouse.update({
            where: { code: code(thing) },
            data: { name: "x" },
          }),
        );
      } finally {
        await prisma.warehouse.deleteMany({ where: mine });
      }
    });
  },
);
