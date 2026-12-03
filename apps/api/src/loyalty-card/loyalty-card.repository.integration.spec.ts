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

  // the card mail's re-send (card ec749b25): the window, the kinds, and the customers that are left out
  describe("the re-send's questions", () => {
    const day = (hhmm: string) => new Date(`2026-12-03T${hhmm}:00.000Z`);
    const BEFORE = day("10:00");
    const FROM = day("08:26");
    /** A request row with the sent time and the kind it should carry. */
    const mailed = async (
      customerId: string,
      time: string | null,
      kind: "REQUEST" | "WALLET_REFRESH" = "REQUEST",
    ) =>
      prisma.loyaltyCardRequest.create({
        data: {
          customerId,
          email: `${customerId}@example.invalid`,
          kind,
          sentAt: time ? day(time) : null,
        },
      });

    it("lists the first card mails sent in the window, with the customer's number and name, oldest first", async () => {
      const inside = await customer("w-in");
      const early = await customer("w-early");
      const late = await customer("w-late");
      const unsent = await customer("w-unsent");
      const refresh = await customer("w-refresh");
      await mailed(inside.id, "09:00");
      await mailed(early.id, "07:00");
      await mailed(late.id, "10:30");
      await mailed(unsent.id, null);
      await mailed(refresh.id, "09:10", "WALLET_REFRESH");
      const ids = new Set(
        [inside, early, late, unsent, refresh].map((c) => c.id),
      );
      const rows = (await repository.cardMailsSent(FROM, BEFORE)).filter((r) =>
        ids.has(r.customerId),
      );
      assert.deepEqual(
        rows.map((r) => r.customerId),
        [inside.id],
      );
      assert.equal(rows[0]!.customerNumber, inside.customerNumber);
      assert.equal(rows[0]!.displayName, inside.displayName);
      assert.equal(rows[0]!.email, `${inside.id}@example.invalid`);
      // no lower bound: the early one is in
      const open = (await repository.cardMailsSent(null, BEFORE)).filter((r) =>
        ids.has(r.customerId),
      );
      assert.deepEqual(
        open.map((r) => r.customerId).sort(),
        [early.id, inside.id].sort(),
      );
    });

    it("leaves out an archived customer (a merged customer's card is the survivor's)", async () => {
      const gone = await customer("w-archived");
      await mailed(gone.id, "09:00");
      await prisma.customer.update({
        where: { id: gone.id },
        data: { archivedAt: new Date() },
      });
      const rows = await repository.cardMailsSent(FROM, BEFORE);
      assert.ok(!rows.some((r) => r.customerId === gone.id));
    });

    it("knows which customers have a registered device", async () => {
      const withDevice = await customer("d-with");
      const without = await customer("d-without");
      await prisma.appleWalletRegistration.create({
        data: {
          customerId: withDevice.id,
          deviceLibraryIdentifier: `${"b".repeat(30)}${n % 100}`
            .slice(0, 32)
            .padEnd(32, "b"),
          pushToken: "a".repeat(64),
        },
      });
      const found = await repository.customersWithRegisteredDevice([
        withDevice.id,
        without.id,
      ]);
      assert.deepEqual([...found], [withDevice.id]);
      assert.equal(
        (await repository.customersWithRegisteredDevice([])).size,
        0,
      );
    });

    it("tells a card mail at or after a time by its kind, and the customers the re-send already reached", async () => {
      const after = await customer("m-after");
      const refreshed = await customer("m-refreshed");
      const failedRefresh = await customer("m-failed");
      await mailed(after.id, "10:30");
      await mailed(refreshed.id, "11:00", "WALLET_REFRESH");
      await mailed(failedRefresh.id, null, "WALLET_REFRESH");
      const ids = [after.id, refreshed.id, failedRefresh.id];
      assert.deepEqual(
        [
          ...(await repository.customersMailedAtOrAfter(
            ids,
            BEFORE,
            "REQUEST",
          )),
        ],
        [after.id],
      );
      assert.deepEqual(
        [
          ...(await repository.customersMailedAtOrAfter(
            ids,
            BEFORE,
            "WALLET_REFRESH",
          )),
        ],
        [refreshed.id],
      );
      // a refresh row without a sent time does not count as reached: the next run tries that customer again
      assert.deepEqual(
        [...(await repository.customersRefreshed(ids))],
        [refreshed.id],
      );
    });

    it("counts the re-sent mails by state: sent, reserved and still held, reserved and expired", async () => {
      const [a, b, c] = [
        await customer("rs-a"),
        await customer("rs-b"),
        await customer("rs-c"),
      ];
      const stale = new Date(Date.now() - 30 * 60_000);
      const base = await repository.refreshMailStates(stale);
      await prisma.loyaltyCardRequest.create({
        data: {
          customerId: a.id,
          email: "a@example.invalid",
          kind: "WALLET_REFRESH",
          sentAt: new Date(),
        },
      });
      await prisma.loyaltyCardRequest.create({
        data: {
          customerId: b.id,
          email: "b@example.invalid",
          kind: "WALLET_REFRESH",
        },
      });
      await prisma.loyaltyCardRequest.create({
        data: {
          customerId: c.id,
          email: "c@example.invalid",
          kind: "WALLET_REFRESH",
          requestedAt: new Date(Date.now() - 60 * 60_000),
        },
      });
      // a first request that is not sent is not a re-send, whatever its state
      await prisma.loyaltyCardRequest.create({
        data: { customerId: a.id, email: "a@example.invalid", kind: "REQUEST" },
      });
      const now = await repository.refreshMailStates(stale);
      assert.deepEqual(
        [
          now.sent - base.sent,
          now.pending - base.pending,
          now.unconfirmed - base.unconfirmed,
        ],
        [1, 1, 1],
      );
    });

    it("tells the time of the oldest OPEN re-send row (no sentAt), and a sent row, however old, does not count", async () => {
      const [open, sentOld, newer] = [
        await customer("oo-open"),
        await customer("oo-sent"),
        await customer("oo-new"),
      ];
      const stale = new Date(Date.now() - 30 * 60_000);
      const veryOld = new Date("2000-01-01T00:00:00.000Z");
      await prisma.loyaltyCardRequest.create({
        data: {
          customerId: open.id,
          email: "a@example.invalid",
          kind: "WALLET_REFRESH",
          requestedAt: veryOld,
        },
      });
      await prisma.loyaltyCardRequest.create({
        data: {
          customerId: sentOld.id,
          email: "b@example.invalid",
          kind: "WALLET_REFRESH",
          requestedAt: new Date("1999-01-01T00:00:00.000Z"),
          sentAt: new Date(),
        },
      });
      await prisma.loyaltyCardRequest.create({
        data: {
          customerId: newer.id,
          email: "c@example.invalid",
          kind: "WALLET_REFRESH",
        },
      });
      // a first request that is open is not a re-send row
      await prisma.loyaltyCardRequest.create({
        data: {
          customerId: newer.id,
          email: "c@example.invalid",
          kind: "REQUEST",
          requestedAt: new Date("1998-01-01T00:00:00.000Z"),
        },
      });
      const states = await repository.refreshMailStates(stale);
      assert.equal(states.oldestOpenAt?.toISOString(), veryOld.toISOString());
    });

    it("the reservation is atomic: the first claim owns the customer, a second (also at the same time) does not, and the row carries its kind and who pressed", async () => {
      const row = await customer("claim");
      const colleague = await prisma.user.create({
        data: {
          email: `${PREFIX.toLowerCase()}rec${n}@example.invalid`,
          displayName: `${PREFIX} rec`,
          role: "OWNER",
        },
      });
      const stale = new Date(Date.now() - 30 * 60_000);
      const input = {
        customerId: row.id,
        email: "a@example.invalid",
        requestedById: colleague.id,
        staleBefore: stale,
      };
      const first = await repository.recordRequest({
        customerId: row.id,
        email: "a@example.invalid",
        requestedById: colleague.id,
      });
      // two claims at once: exactly one wins
      const both = await Promise.all([
        repository.claimRefresh(input),
        repository.claimRefresh(input),
      ]);
      assert.equal(
        both.filter((r) => r !== null).length,
        1,
        "exactly one owner",
      );
      const won = both.find((r) => r !== null)!;
      const stored = await prisma.loyaltyCardRequest.findMany({
        where: { customerId: row.id },
        select: { id: true, kind: true, requestedById: true },
      });
      assert.equal(
        stored.filter((r) => r.kind === "WALLET_REFRESH").length,
        1,
        "one re-send row per customer",
      );
      assert.deepEqual(
        stored.find((r) => r.id === won.id),
        { id: won.id, kind: "WALLET_REFRESH", requestedById: colleague.id },
      );
      assert.equal(
        stored.find((r) => r.id === first.id)!.kind,
        "REQUEST",
        "the first request stays a request",
      );
      // the database refuses a second re-send row for the customer, whatever the code does
      await assert.rejects(
        prisma.loyaltyCardRequest.create({
          data: {
            customerId: row.id,
            email: "x@example.invalid",
            kind: "WALLET_REFRESH",
          },
        }),
        /Unique constraint/,
      );
      await prisma.user.delete({ where: { id: colleague.id } });
    });

    it("a failed claim (no sent time) is taken over only after it expired, by one taker; a sent one never", async () => {
      const colleague = await prisma.user.create({
        data: {
          email: `${PREFIX.toLowerCase()}take${n}@example.invalid`,
          displayName: `${PREFIX} take`,
          role: "OWNER",
        },
      });
      const row = await customer("takeover");
      const other = await customer("takeover-sent");
      const input = (id: string, staleBefore: Date) => ({
        customerId: id,
        email: "b@example.invalid",
        requestedById: colleague.id,
        staleBefore,
      });
      const old = new Date(Date.now() - 60 * 60_000);
      const long = new Date(Date.now() - 30 * 60_000);
      const mine = await repository.claimRefresh(input(row.id, long));
      assert.ok(mine, "the first claim");
      // fresh: not taken
      assert.equal(await repository.claimRefresh(input(row.id, long)), null);
      // aged past the expiry: two takers at once, exactly one wins, and the row stays one
      await prisma.loyaltyCardRequest.update({
        where: { id: mine!.id },
        data: { requestedAt: old },
      });
      const takers = await Promise.all([
        repository.claimRefresh(input(row.id, long)),
        repository.claimRefresh(input(row.id, long)),
      ]);
      assert.equal(takers.filter((r) => r !== null).length, 1);
      assert.equal(takers.find((r) => r !== null)!.id, mine!.id);
      assert.equal(
        await prisma.loyaltyCardRequest.count({
          where: { customerId: row.id, kind: "WALLET_REFRESH" },
        }),
        1,
      );
      // a sent row is never taken, however old
      const sent = await repository.claimRefresh(input(other.id, long));
      await prisma.loyaltyCardRequest.update({
        where: { id: sent!.id },
        data: { requestedAt: old, sentAt: new Date() },
      });
      assert.equal(await repository.claimRefresh(input(other.id, long)), null);
      await prisma.user.delete({ where: { id: colleague.id } });
    });
  });
});
