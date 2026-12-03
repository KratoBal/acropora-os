import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { AppleRegistrationsRepository } from "./apple-registrations.repository.js";

/**
 * THE APPLE WALLET REGISTRATIONS ON A REAL POSTGRES (card ec749b25). WHAT TURNS RED: a device's list that holds another device's or an archived customer's pass; a second registration of the same device on the same
 * pass counted as new or stored twice; the new push token not replacing the old one; an unregister that takes another device's or another
 * pass's row; an archived customer still found by its serial; a customer's deletion leaving its registrations behind.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "APLWAL-";

async function removeLeftovers() {
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

describe("AppleRegistrationsRepository", { skip: gate.mode === "skip" }, () => {
  const n = Date.now() % 1_000_000;
  const repository = new AppleRegistrationsRepository();
  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
  });
  after(async () => {
    if (gate.mode === "run") await removeLeftovers();
  });

  const customer = (key: string, archived = false) =>
    prisma.customer.create({
      data: {
        customerNumber: `${PREFIX}${key}-${n}`,
        type: "PERSON",
        displayName: `${PREFIX}${key}`,
        ...(archived ? { archivedAt: new Date() } : {}),
      },
    });
  const rows = (customerId: string) =>
    prisma.appleWalletRegistration.findMany({
      where: { customerId },
      select: { deviceLibraryIdentifier: true, pushToken: true },
      orderBy: { deviceLibraryIdentifier: "asc" },
    });

  it("finds the customer by serial, and not an archived one", async () => {
    const active = await customer("active");
    const archived = await customer("archived", true);
    assert.deepEqual(await repository.customerBySerial(active.customerNumber), {
      id: active.id,
      customerNumber: active.customerNumber,
      displayName: active.displayName,
    });
    assert.equal(
      await repository.customerBySerial(archived.customerNumber),
      null,
    );
    assert.equal(await repository.customerBySerial("NINCS-SOHA"), null);
  });

  it("registers a device once, and a second registration takes the new push token", async () => {
    const row = await customer("twice");
    const device = `${"d".repeat(31)}1`;
    assert.equal(
      await repository.register(row.id, device, "a".repeat(64)),
      true,
    );
    assert.equal(
      await repository.register(row.id, device, "b".repeat(64)),
      false,
    );
    assert.deepEqual(await rows(row.id), [
      { deviceLibraryIdentifier: device, pushToken: "b".repeat(64) },
    ]);
  });

  it("unregisters only that device of that pass", async () => {
    const mine = await customer("unreg-1");
    const other = await customer("unreg-2");
    const one = `${"e".repeat(31)}1`;
    const two = `${"e".repeat(31)}2`;
    await repository.register(mine.id, one, "a".repeat(64));
    await repository.register(mine.id, two, "a".repeat(64));
    await repository.register(other.id, one, "a".repeat(64));
    assert.equal(await repository.unregister(mine.id, one), true);
    assert.equal(await repository.unregister(mine.id, one), false);
    assert.deepEqual(
      (await rows(mine.id)).map((r) => r.deviceLibraryIdentifier),
      [two],
    );
    assert.equal(
      (await rows(other.id)).length,
      1,
      "the other pass keeps the same device",
    );
  });

  it("lists the active customers whose pass this device holds, and not an archived one or another device's", async () => {
    const first = await customer("dev-1");
    const second = await customer("dev-2");
    const archived = await customer("dev-3");
    const device = `${"c".repeat(31)}1`;
    await repository.register(first.id, device, "a".repeat(64));
    await repository.register(second.id, device, "a".repeat(64));
    await repository.register(archived.id, device, "a".repeat(64));
    await repository.register(first.id, `${"c".repeat(31)}2`, "a".repeat(64));
    await prisma.customer.update({
      where: { id: archived.id },
      data: { archivedAt: new Date() },
    });
    const listed = await repository.customersOfDevice(device);
    assert.deepEqual(
      listed.map((row) => row.id),
      [first.id, second.id],
    );
    assert.deepEqual(
      await repository.customersOfDevice("nincs-ilyen-eszkoz"),
      [],
    );
  });

  it("goes with the customer when the customer is deleted", async () => {
    const row = await customer("gone");
    await repository.register(row.id, `${"f".repeat(31)}1`, "a".repeat(64));
    await prisma.customer.delete({ where: { id: row.id } });
    assert.equal(
      await prisma.appleWalletRegistration.count({
        where: { customerId: row.id },
      }),
      0,
    );
  });
});
