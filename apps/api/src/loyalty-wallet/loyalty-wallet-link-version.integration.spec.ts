import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { LoyaltyWalletRepository } from "./loyalty-wallet.repository.js";

/**
 * THE WALLET LINK VERSION ON A REAL POSTGRES (B56, task b56-wallet-visszavonas). WHAT TURNS RED: the migration's column missing, or not
 * defaulting to 0 (every customer already in the table must read 0, because a link issued before the column existed is version 0); the
 * lookup not returning the version; a bump that does not add exactly one, takes another customer's row, touches an archived customer or an
 * unknown id; two bumps at once giving one step; a bump leaving no audit entry of who did it.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "WLVER-";

async function removeLeftovers() {
  await prisma.auditLog.deleteMany({
    where: {
      action: "loyalty_wallet.links.revoked",
      user: { email: { startsWith: "wlver-" } },
    },
  });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({ where: { email: { startsWith: "wlver-" } } });
}

describe("the wallet link version", { skip: gate.mode === "skip" }, () => {
  const n = Date.now() % 1_000_000;
  const repository = new LoyaltyWalletRepository();
  let userId = "";
  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    userId = (
      await prisma.user.create({
        data: {
          email: `wlver-${n}@example.test`,
          displayName: "Wallet link version test",
          role: "ADMIN",
        },
      })
    ).id;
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

  it("a customer created without the column named reads version 0 (the default the migration gives every existing row)", async () => {
    const row = await customer("default");
    assert.equal((await repository.customer(row.id))?.walletLinkVersion, 0);
  });

  it("a bump adds exactly one, returns the new version, and the lookup sees it", async () => {
    const row = await customer("bump");
    assert.equal(await repository.bumpLinkVersion(row.id, userId), 1);
    assert.equal(await repository.bumpLinkVersion(row.id, userId), 2);
    assert.equal((await repository.customer(row.id))?.walletLinkVersion, 2);
  });

  it("two bumps at once are two steps, not one", async () => {
    const row = await customer("race");
    const versions = await Promise.all([
      repository.bumpLinkVersion(row.id, userId),
      repository.bumpLinkVersion(row.id, userId),
    ]);
    assert.deepEqual(versions.sort(), [1, 2]);
    assert.equal((await repository.customer(row.id))?.walletLinkVersion, 2);
  });

  it("another customer's version, an archived customer and an unknown id are untouched", async () => {
    const mine = await customer("mine");
    const other = await customer("other");
    const archived = await customer("archived", true);
    assert.equal(await repository.bumpLinkVersion(mine.id, userId), 1);
    assert.equal((await repository.customer(other.id))?.walletLinkVersion, 0);
    assert.equal(await repository.bumpLinkVersion(archived.id, userId), null);
    assert.equal(
      (
        await prisma.customer.findUnique({
          where: { id: archived.id },
          select: { walletLinkVersion: true },
        })
      )?.walletLinkVersion,
      0,
    );
    assert.equal(await repository.bumpLinkVersion("nincs-ilyen", userId), null);
  });

  it("every bump leaves an audit entry naming who revoked and the new version", async () => {
    const row = await customer("audit");
    await repository.bumpLinkVersion(row.id, userId);
    const entries = await prisma.auditLog.findMany({
      where: {
        entityType: "Customer",
        entityId: row.id,
        action: "loyalty_wallet.links.revoked",
      },
      select: { userId: true, metadata: true },
    });
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.userId, userId);
    assert.deepEqual(entries[0]!.metadata, { walletLinkVersion: 1 });
  });
});
