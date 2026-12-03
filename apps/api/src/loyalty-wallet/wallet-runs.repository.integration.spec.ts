import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { WalletRunsRepository } from "./wallet-runs.js";

/**
 * A WALLET-FUTÁSOK EGY VALÓDI POSTGRESEN (task t-20261203-wallet-egeszseg). WHAT TURNS RED: the last run taken from another kind or not the
 * newest; the last SUCCESS counted for a rejection or a partial push; a run older than 24 hours in the 24 hour sums; the sums not per
 * kind and outcome; a code longer than 200 characters stored; the device count counting a device once per pass; the registrations created
 * in the last 24 hours not told apart. Only this file's OWN rows are cleaned (the ids of the rows it writes start with `walrun-it-`, and the one
 * it writes through the repository carries a code that starts with `WALRUN-IT-`): the test database is shared, and a spec empties no table
 * (the gate-coverage guard).
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "WALRUN-";

/** The ids of the rows this file writes itself, and the code prefix of the one it writes through the repository. */
const ID_PREFIX = "walrun-it-";
const CODE_PREFIX = "WALRUN-IT-";

async function clean() {
  await prisma.walletRun.deleteMany({
    where: {
      OR: [
        { id: { startsWith: ID_PREFIX } },
        { code: { startsWith: CODE_PREFIX } },
      ],
    },
  });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

describe("WalletRunsRepository", { skip: gate.mode === "skip" }, () => {
  const repository = new WalletRunsRepository();
  const n = Date.now() % 1_000_000;
  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await clean();
  });
  after(async () => {
    if (gate.mode === "run") await clean();
  });

  let seq = 0;
  const NOW = new Date();
  const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
  const run = (
    kind: string,
    outcome: string,
    when: Date,
    extra: {
      code?: string;
      devices?: number;
      sent?: number;
      removed?: number;
      failed?: number;
    } = {},
  ) =>
    prisma.walletRun.create({
      data: {
        id: `${ID_PREFIX}${n}-${(seq += 1)}`,
        kind,
        outcome,
        at: when,
        ...extra,
      },
    });

  it("an empty table answers nulls and empty sums, not an error", async () => {
    const facts = await repository.facts(NOW);
    assert.equal(facts.last.GOOGLE_CLASS, null);
    assert.equal(facts.last.APPLE_PUSH, null);
    assert.equal(facts.lastSuccessAt.GOOGLE_CLASS, null);
    assert.deepEqual(facts.last24h, []);
    assert.deepEqual(facts.pushCodes24h, []);
  });

  it("the last run and the last success are told apart, per kind", async () => {
    await run("GOOGLE_CLASS", "updated", ago(5));
    await run("GOOGLE_CLASS", "rejected", ago(2), { code: "HTTP_403" });
    await run("APPLE_PUSH", "ok", ago(7), { devices: 2, sent: 2, failed: 0 });
    await run("APPLE_PUSH", "partial", ago(1), {
      devices: 3,
      sent: 2,
      failed: 1,
      code: "500",
    });
    const facts = await repository.facts(NOW);
    assert.equal(facts.last.GOOGLE_CLASS!.outcome, "rejected");
    assert.equal(facts.last.GOOGLE_CLASS!.code, "HTTP_403");
    assert.equal(
      facts.lastSuccessAt.GOOGLE_CLASS!.getTime(),
      ago(5).getTime(),
      "the rejection is not a success",
    );
    assert.equal(facts.last.APPLE_PUSH!.outcome, "partial");
    assert.equal(
      facts.lastSuccessAt.APPLE_PUSH!.getTime(),
      ago(7).getTime(),
      "a partial push is not a success",
    );
  });

  it("the 24 hour sums are per kind and outcome, and leave out a run older than a day", async () => {
    await run("GOOGLE_CLASS", "updated", ago(30)); // outside the day
    await run("APPLE_PUSH", "ok", ago(26), { devices: 9, sent: 9, failed: 0 }); // outside the day
    const facts = await repository.facts(NOW);
    const find = (kind: string, outcome: string) =>
      facts.last24h.find((r) => r.kind === kind && r.outcome === outcome);
    assert.equal(
      find("GOOGLE_CLASS", "updated")!.runs,
      1,
      "only the run of 5 hours ago",
    );
    assert.deepEqual(find("APPLE_PUSH", "ok"), {
      kind: "APPLE_PUSH",
      outcome: "ok",
      runs: 1,
      devices: 2,
      sent: 2,
      removed: 0,
      failed: 0,
    });
    assert.deepEqual(find("APPLE_PUSH", "partial"), {
      kind: "APPLE_PUSH",
      outcome: "partial",
      runs: 1,
      devices: 3,
      sent: 2,
      removed: 0,
      failed: 1,
    });
    assert.deepEqual(facts.pushCodes24h, ["500"]);
  });

  it("a recorded code is cut at 200 characters, and a run without counts keeps them null", async () => {
    await repository.record({
      kind: "GOOGLE_CLASS",
      outcome: "failed",
      code: CODE_PREFIX + "x".repeat(500),
    });
    const row = await prisma.walletRun.findFirstOrThrow({
      where: { code: { startsWith: CODE_PREFIX } },
    });
    assert.equal(row.code!.length, 200);
    assert.deepEqual(
      [row.devices, row.sent, row.removed, row.failed],
      [null, null, null, null],
    );
  });

  it("counts the registrations, the distinct devices (not once per pass), and the ones made in the last day", async () => {
    const baseline = await repository.facts(NOW);
    const make = (key: string) =>
      prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}${key}-${n}`,
          type: "PERSON",
          displayName: `${PREFIX}${key}`,
        },
      });
    const [one, two] = [await make("one"), await make("two")];
    const device = (key: string) => `${key}${"d".repeat(30)}`.slice(0, 32);
    // one device holds two passes, another holds one; one registration is two days old
    await prisma.appleWalletRegistration.create({
      data: {
        customerId: one.id,
        deviceLibraryIdentifier: device("A"),
        pushToken: "a".repeat(64),
      },
    });
    await prisma.appleWalletRegistration.create({
      data: {
        customerId: two.id,
        deviceLibraryIdentifier: device("A"),
        pushToken: "a".repeat(64),
      },
    });
    await prisma.appleWalletRegistration.create({
      data: {
        customerId: one.id,
        deviceLibraryIdentifier: device("B"),
        pushToken: "b".repeat(64),
        createdAt: ago(48),
      },
    });
    const after = await repository.facts(NOW);
    assert.equal(after.registrations.total - baseline.registrations.total, 3);
    assert.equal(
      after.registrations.devices - baseline.registrations.devices,
      2,
      "two devices for three registrations",
    );
    assert.equal(
      after.registrations.createdLast24h -
        baseline.registrations.createdLast24h,
      2,
      "the two-day-old one is not in the day",
    );
  });
});
