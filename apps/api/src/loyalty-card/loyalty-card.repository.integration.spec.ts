import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { LoyaltyCardRepository } from "./loyalty-card.repository.js";

/**
 * THE LOYALTY CARD'S ROWS ON A REAL POSTGRES (card e295215d). WHAT TURNS RED: the link not stored as a MEDUSA external account;
 * a second link of the same webshop customer not answered with its stored owner (two clicks, or two OS customers: the service
 * decides on that owner); the request row not keeping who, when and which address; the webshop customer not written back onto
 * the request, nor the time the mail went out; a deleted colleague taking the request rows with them (the record of the customer's request must stay).
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "LOYCARD-";

async function removeLeftovers() {
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({
    where: { email: { startsWith: PREFIX.toLowerCase() } },
  });
}

describe("LoyaltyCardRepository", { skip: gate.mode === "skip" }, () => {
  const n = Date.now() % 1_000_000;
  const repository = new LoyaltyCardRepository();
  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
  });
  after(async () => {
    if (gate.mode === "run") await removeLeftovers();
  });

  const customer = (key: string) =>
    prisma.customer.create({
      data: {
        customerNumber: `${PREFIX}${key}-${n}`,
        type: "PERSON",
        displayName: `${PREFIX}${key}`,
        email: `${key}@example.invalid`,
      },
    });

  it("stores the link and reads it back from both sides", async () => {
    const row = await customer("link");
    const medusaId = `${PREFIX}cus-link-${n}`;
    assert.equal(await repository.linkedMedusaCustomer(row.id), null);
    assert.equal(await repository.link(row.id, medusaId), row.id);
    assert.equal(await repository.linkedMedusaCustomer(row.id), medusaId);
    assert.equal(await repository.customerOfMedusa(medusaId), row.id);
    const stored = await prisma.customerExternalAccount.findMany({
      where: { customerId: row.id },
      select: { system: true, externalId: true },
    });
    assert.deepEqual(stored, [{ system: "MEDUSA", externalId: medusaId }]);
  });

  it("answers a second link of the same webshop customer with its stored owner", async () => {
    const first = await customer("race-1");
    const second = await customer("race-2");
    const medusaId = `${PREFIX}cus-race-${n}`;
    assert.equal(await repository.link(first.id, medusaId), first.id);
    assert.equal(await repository.link(second.id, medusaId), first.id);
    assert.equal(await repository.link(first.id, medusaId), first.id);
    assert.equal(
      await prisma.customerExternalAccount.count({
        where: { externalId: medusaId },
      }),
      1,
    );
  });

  it("keeps the request: who, when, which address, then the webshop customer", async () => {
    const row = await customer("request");
    const colleague = await prisma.user.create({
      data: {
        email: `${PREFIX.toLowerCase()}${n}@example.invalid`,
        displayName: `${PREFIX} kolléga`,
        role: "OWNER",
      },
    });
    const recorded = await repository.recordRequest({
      customerId: row.id,
      email: "request@example.invalid",
      requestedById: colleague.id,
    });
    await repository.setRequestMedusaCustomer(recorded.id, "cus_req");
    const stored = await prisma.loyaltyCardRequest.findUniqueOrThrow({
      where: { id: recorded.id },
    });
    assert.equal(stored.customerId, row.id);
    assert.equal(stored.email, "request@example.invalid");
    assert.equal(stored.requestedById, colleague.id);
    assert.equal(stored.medusaCustomerId, "cus_req");
    assert.equal(stored.sentAt, null);
    const sentAt = await repository.markRequestSent(recorded.id);
    const marked = await prisma.loyaltyCardRequest.findUniqueOrThrow({
      where: { id: recorded.id },
    });
    assert.equal(marked.sentAt?.toISOString(), sentAt.toISOString());
    assert.equal(
      stored.requestedAt.toISOString(),
      recorded.requestedAt.toISOString(),
    );

    await prisma.user.delete({ where: { id: colleague.id } });
    const kept = await prisma.loyaltyCardRequest.findUniqueOrThrow({
      where: { id: recorded.id },
    });
    assert.equal(kept.requestedById, null);
  });
});
