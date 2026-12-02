import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { LoyaltyCardRepository } from "./loyalty-card.repository.js";

/**
 * A MERGED GUEST'S LINK MOVES TO THE REGISTERED CUSTOMER, ON A REAL POSTGRES (commerce #925, card e295215d). WHAT TURNS RED: the row not
 * moved (or copied: two rows for one OS customer); a second call that writes again instead of finding nothing to move (`stale`); the move
 * taking over a registered customer another OS customer owns (the unique (system, externalId) refuses, and the guest row must stay);
 * a move of a row that belongs to ANOTHER OS customer (the condition is on the owner too); a UNAS link on the same OS customer moving with it.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "LOYRELINK-";

async function removeLeftovers() {
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

describe(
  "LoyaltyCardRepository.relinkMedusaCustomer",
  { skip: gate.mode === "skip" },
  () => {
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
    const rowsOf = (customerId: string) =>
      prisma.customerExternalAccount.findMany({
        where: { customerId },
        select: { system: true, externalId: true },
        orderBy: { system: "asc" },
      });

    it("moves the one row from the guest to the registered customer, and a second call finds nothing to move", async () => {
      const row = await customer("move");
      await repository.link(row.id, `guest-move-${n}`);
      assert.deepEqual(
        await repository.relinkMedusaCustomer(
          row.id,
          `guest-move-${n}`,
          `reg-move-${n}`,
        ),
        { status: "moved" },
      );
      assert.deepEqual(await rowsOf(row.id), [
        { system: "MEDUSA", externalId: `reg-move-${n}` },
      ]);
      assert.equal(
        await repository.linkedMedusaCustomer(row.id),
        `reg-move-${n}`,
      );
      assert.equal(await repository.customerOfMedusa(`guest-move-${n}`), null);
      assert.deepEqual(
        await repository.relinkMedusaCustomer(
          row.id,
          `guest-move-${n}`,
          `reg-move-${n}`,
        ),
        { status: "stale" },
      );
    });

    it("does not move onto a registered customer another OS customer owns: taken, with the owner, and the guest row stays", async () => {
      const mine = await customer("mine");
      const other = await customer("other");
      await repository.link(mine.id, `guest-taken-${n}`);
      await repository.link(other.id, `reg-taken-${n}`);
      assert.deepEqual(
        await repository.relinkMedusaCustomer(
          mine.id,
          `guest-taken-${n}`,
          `reg-taken-${n}`,
        ),
        { status: "taken", owner: other.id },
      );
      assert.equal(
        await repository.linkedMedusaCustomer(mine.id),
        `guest-taken-${n}`,
      );
      assert.equal(
        await repository.linkedMedusaCustomer(other.id),
        `reg-taken-${n}`,
      );
    });

    it("moves only the caller's own row: another OS customer's link with the same guest id is stale, and a UNAS link of the customer stays", async () => {
      const mine = await customer("own");
      const stranger = await customer("stranger");
      await repository.link(stranger.id, `guest-own-${n}`);
      assert.deepEqual(
        await repository.relinkMedusaCustomer(
          mine.id,
          `guest-own-${n}`,
          `reg-own-${n}`,
        ),
        { status: "stale" },
      );
      assert.equal(
        await repository.linkedMedusaCustomer(stranger.id),
        `guest-own-${n}`,
      );

      await repository.link(mine.id, `guest-own2-${n}`);
      await prisma.customerExternalAccount.create({
        data: { customerId: mine.id, system: "UNAS", externalId: `unas-${n}` },
      });
      await repository.relinkMedusaCustomer(
        mine.id,
        `guest-own2-${n}`,
        `reg-own2-${n}`,
      );
      assert.deepEqual(
        (await rowsOf(mine.id)).sort((a, b) =>
          a.system.localeCompare(b.system),
        ),
        [
          { system: "MEDUSA", externalId: `reg-own2-${n}` },
          { system: "UNAS", externalId: `unas-${n}` },
        ],
      );
    });
  },
);
