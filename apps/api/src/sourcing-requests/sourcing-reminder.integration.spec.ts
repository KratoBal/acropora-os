import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import type {
  NotificationsService,
  SourcingReminderNotice,
} from "../notifications/notifications.service.js";
import { SourcingReminderScheduler } from "./sourcing-reminder.scheduler.js";
import { SourcingRequestsRepository } from "./sourcing-requests.repository.js";

/**
 * THE SOURCING REMINDERS ON POSTGRESQL (beszerzes-s4): the parts a fake cannot prove.
 *
 *   1. The candidates: an overdue and a stale item of an active owner who can see them; not the expected day itself,
 *      not a request without an owner, not one whose owner left or had `sourcing.view` taken away.
 *   2. The log's "told": a row that reached a device counts, one with only failures does not, and a new cycle is not
 *      told by the old one's row.
 *   3. No double send: a second run pushes nothing; a new expected day is told again.
 *
 * Invented data only, under a prefix, removed afterwards.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "SRC-REM-INT-";
const DAY = 24 * 60 * 60 * 1000;
// 10:00 UTC is 11:00 in Budapest: inside the sending window
const NOW = new Date("2026-12-15T10:00:00Z");

describe(
  "Sourcing reminders on PostgreSQL",
  { skip: gate.mode === "skip" },
  () => {
    const s = `${Date.now() % 1_000_000}`;
    const id = (name: string) => `${PREFIX}${name}-${s}`;
    const repository = new SourcingRequestsRepository();
    const log = new NotificationLogRepository();
    /** request name -> id, item name -> id */
    const requests: Record<string, string> = {};
    const items: Record<string, string> = {};

    const make = async (
      name: string,
      ownerId: string | null,
      item: {
        status: "ORDERED" | "PRICE_GIVEN";
        expectedArrivalOn?: string;
        statusChangedAt?: Date;
      },
    ) => {
      const requestId = await repository.create({
        header: {
          customerId: null,
          contactName: `${PREFIX}${s} ${name}`,
          contactPhone: null,
          contactEmail: null,
          channel: "PHONE",
          receivedAt: new Date("2026-12-01T10:00:00Z"),
          ownerId,
          note: null,
        },
        items: [
          {
            productId: null,
            description: `Kitalált ${name}`,
            species: null,
            size: null,
            quantity: 1,
            supplierId: null,
            supplierName: null,
            purchasePrice: null,
            quotedPrice: 1000,
            expectedArrivalOn: null,
          },
        ],
        actorId: id("owner"),
      });
      const row = await prisma.sourcingRequestItem.findFirstOrThrow({
        where: { sourcingRequestId: requestId },
        select: { id: true },
      });
      await prisma.sourcingRequestItem.update({
        where: { id: row.id },
        data: {
          status: item.status,
          statusChangedAt:
            item.statusChangedAt ?? new Date(NOW.getTime() - DAY),
          expectedArrivalOn: item.expectedArrivalOn
            ? new Date(`${item.expectedArrivalOn}T00:00:00.000Z`)
            : null,
        },
      });
      requests[name] = requestId;
      items[name] = row.id;
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await prisma.user.createMany({
        data: [
          { u: "owner", isActive: true },
          { u: "gone", isActive: false },
          { u: "revoked", isActive: true },
        ].map(({ u, isActive }) => ({
          id: id(u),
          email: `${id(u)}@example.invalid`,
          displayName: `Kitalált ${u}`,
          role: "SALES" as const,
          isActive,
        })),
      });
      await prisma.userPermissionOverride.create({
        data: {
          userId: id("revoked"),
          permission: "sourcing.view",
          effect: "REVOKE",
        },
      });
      await make("over", id("owner"), {
        status: "ORDERED",
        expectedArrivalOn: "2026-12-10",
      });
      await make("stale", id("owner"), {
        status: "PRICE_GIVEN",
        statusChangedAt: new Date(NOW.getTime() - 4 * DAY),
      });
      await make("today", id("owner"), {
        status: "ORDERED",
        expectedArrivalOn: "2026-12-15",
      });
      await make("gone", id("gone"), {
        status: "ORDERED",
        expectedArrivalOn: "2026-12-10",
      });
      await make("revoked", id("revoked"), {
        status: "ORDERED",
        expectedArrivalOn: "2026-12-10",
      });
      await make("noowner", null, {
        status: "ORDERED",
        expectedArrivalOn: "2026-12-10",
      });
    });

    after(async () => {
      await prisma.domainEvent.deleteMany({
        where: {
          aggregateType: "SourcingRequestItem",
          aggregateId: { in: Object.values(items) },
        },
      });
      await prisma.sourcingRequest.deleteMany({
        where: { contactName: { startsWith: PREFIX } },
      });
      await prisma.userPermissionOverride.deleteMany({
        where: { userId: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({ where: { id: { startsWith: PREFIX } } });
    });

    const ours = (itemIds: readonly string[]) =>
      itemIds.filter((itemId) => Object.values(items).includes(itemId));
    const nameOf = (itemId: string) =>
      Object.entries(items).find(([, value]) => value === itemId)![0];

    it("the candidates: the active owner's overdue and stale items, nobody else's, not the day itself", async () => {
      const candidates = await repository.reminderCandidates({
        today: "2026-12-15",
        now: NOW,
      });
      assert.deepEqual(
        ours(candidates.map((c) => c.itemId))
          .map(nameOf)
          .sort(),
        ["over", "stale"],
      );
      const over = candidates.find((c) => c.itemId === items.over)!;
      assert.equal(over.ownerId, id("owner"));
      assert.equal(over.expectedArrivalOn, "2026-12-10");
      assert.equal(over.subject, "Kitalált over");
    });

    it("told: a delivered row counts, a failures-only row does not, another cycle is not told", async () => {
      const reminder = {
        itemId: items.today!,
        kind: "OVERDUE" as const,
        cycle: "2026-12-01",
      };
      await log.recordSourcingReminders({
        reminders: [reminder],
        attempts: [
          { userId: id("owner"), delivered: false, reason: "Unregistered" },
        ],
      });
      const key = `${items.today}|OVERDUE|2026-12-01`;
      assert.equal(
        (await log.sourcingRemindersTold([items.today!])).has(key),
        false,
      );
      await log.recordSourcingReminders({
        reminders: [reminder],
        attempts: [{ userId: id("owner"), delivered: true }],
      });
      const told = await log.sourcingRemindersTold([items.today!]);
      assert.equal(told.has(key), true);
      assert.equal(told.has(`${items.today}|OVERDUE|2026-12-02`), false);
      assert.equal(told.has(`${items.today}|STALE|2026-12-01`), false);
    });

    it("no double send: the second run pushes nothing to the owner; a new expected day is told again", async () => {
      const sent: SourcingReminderNotice[] = [];
      const notifications = {
        deliverSourcingReminder: async (notice: SourcingReminderNotice) => {
          // only this run's owner: another row in the database is not this test's to log
          if (notice.ownerId !== id("owner"))
            return { sent: 0, retired: 0, failed: 0 };
          sent.push(notice);
          await log.recordSourcingReminders({
            reminders: notice.reminders,
            attempts: [{ userId: notice.ownerId, delivered: true }],
          });
          return { sent: 1, retired: 0, failed: 0 };
        },
      } satisfies Pick<NotificationsService, "deliverSourcingReminder">;
      const scheduler = new SourcingReminderScheduler(
        repository,
        notifications as unknown as NotificationsService,
        log,
      );
      scheduler.now = () => NOW;

      await scheduler.runOnce();
      assert.deepEqual(sent.map((n) => nameOf(n.reminders[0]!.itemId)).sort(), [
        "over",
        "stale",
      ]);

      sent.length = 0;
      await scheduler.runOnce();
      assert.equal(sent.length, 0);

      await prisma.sourcingRequestItem.update({
        where: { id: items.over! },
        data: { expectedArrivalOn: new Date("2026-12-12T00:00:00.000Z") },
      });
      await scheduler.runOnce();
      assert.deepEqual(
        sent.map((n) => [
          nameOf(n.reminders[0]!.itemId),
          n.reminders[0]!.cycle,
        ]),
        [["over", "2026-12-12"]],
      );
    });
  },
);
