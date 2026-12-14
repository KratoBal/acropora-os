import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import {
  SourcingItemRaceLost,
  SourcingRequestsRepository,
  type SourcingItemData,
} from "./sourcing-requests.repository.js";

/**
 * BESZERZÉSTÁMOGATÁS S1 ON POSTGRESQL (beszerzes-s1): the parts a fake cannot prove.
 *
 *   1. The migration's CHECKs hold even for a write that skips the API (an item that says nothing, a LOST item without
 *      its reason, a non-positive quantity).
 *   2. A create writes the items in order and its CREATED log row.
 *   3. Two simultaneous steps from the same status: exactly one wins, and exactly one STATUS_CHANGED row is written.
 *   4. The list's filters: open and closed, an item's status, overdue (the day itself is not), the text search.
 *   5. The owner options: active colleagues holding sourcing.manage; a viewer, an inactive colleague and a partner not.
 *
 * Invented data only, under a prefix, removed afterwards.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "SRC-INT-";

const item = (data: Partial<SourcingItemData>): SourcingItemData => ({
  productId: null,
  description: null,
  species: null,
  size: null,
  quantity: 1,
  supplierId: null,
  supplierName: null,
  purchasePrice: null,
  quotedPrice: null,
  expectedArrivalOn: null,
  ...data,
});

describe(
  "Sourcing requests on PostgreSQL",
  { skip: gate.mode === "skip" },
  () => {
    const s = `${Date.now() % 1_000_000}`;
    const id = (name: string) => `${PREFIX}${name}-${s}`;
    /** a token only this run's requests carry, for the list's text search */
    const token = `${PREFIX}${s}`;
    const repository = new SourcingRequestsRepository();
    const today = "2026-12-14";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await prisma.user.createMany({
        data: [
          { u: "sales", role: "SALES" as const, isActive: true },
          { u: "viewer", role: "VIEWER" as const, isActive: true },
          { u: "gone", role: "SALES" as const, isActive: false },
        ].map(({ u, role, isActive }) => ({
          id: id(u),
          email: `${id(u)}@example.invalid`,
          displayName: `Kitalált ${u}`,
          role,
          isActive,
        })),
      });
    });

    after(async () => {
      await prisma.sourcingRequest.deleteMany({
        where: { contactName: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({ where: { id: { startsWith: PREFIX } } });
    });

    const header = (name: string) => ({
      customerId: null,
      contactName: `${token} ${name}`,
      contactPhone: null,
      contactEmail: null,
      channel: "MESSENGER_COMPANY" as const,
      receivedAt: new Date("2026-12-14T10:00:00Z"),
      ownerId: id("sales"),
      note: null,
    });

    it("the CHECKs refuse an item that says nothing, a LOST item without its reason, and a zero quantity", async () => {
      const requestId = await repository.create({
        header: header("check"),
        items: [item({ description: "Kitalált só" })],
        actorId: id("sales"),
      });
      await assert.rejects(
        prisma.sourcingRequestItem.create({
          data: { sourcingRequestId: requestId, position: 5, size: "5 cm" },
        }),
        /SourcingRequestItem_has_subject/,
      );
      await assert.rejects(
        prisma.sourcingRequestItem.create({
          data: {
            sourcingRequestId: requestId,
            position: 6,
            description: "x",
            status: "LOST",
          },
        }),
        /SourcingRequestItem_lost_has_reason/,
      );
      await assert.rejects(
        prisma.sourcingRequestItem.create({
          data: {
            sourcingRequestId: requestId,
            position: 7,
            description: "x",
            quantity: 0,
          },
        }),
        /SourcingRequestItem_quantity_positive/,
      );
    });

    it("a create stores the items in order and its CREATED row", async () => {
      const requestId = await repository.create({
        header: header("create"),
        items: [
          item({ description: "Kitalált lámpa", quotedPrice: 45000 }),
          item({ species: "Acropora tenuis", size: "5 cm", quantity: 2 }),
        ],
        actorId: id("sales"),
      });
      const detail = await repository.detail(requestId, today);
      assert.deepEqual(
        detail?.items.map((i) => [
          i.position,
          i.description,
          i.species,
          i.quantity,
          i.quotedPrice,
        ]),
        [
          [0, "Kitalált lámpa", null, 1, 45000],
          [1, null, "Acropora tenuis", 2, null],
        ],
      );
      assert.deepEqual(
        detail?.log.map((row) => [row.kind, row.channel, row.actor?.id]),
        [["CREATED", "MESSENGER_COMPANY", id("sales")]],
      );
      assert.equal(detail?.open, true);
    });

    it("two steps from the same status: one wins, one STATUS_CHANGED row", async () => {
      const requestId = await repository.create({
        header: header("race"),
        items: [
          item({ description: "Kitalált szivattyú", quotedPrice: 30000 }),
        ],
        actorId: id("sales"),
      });
      const itemId = (await repository.detail(requestId, today))!.items[0]!.id;
      const step = (to: "ACCEPTED" | "LOST") =>
        repository.changeStatus({
          id: requestId,
          itemId,
          from: "NEW",
          to,
          lostReason: to === "LOST" ? "TOO_EXPENSIVE" : null,
          lostNote: null,
          text: null,
          actorId: id("sales"),
        });
      const results = await Promise.allSettled([
        step("ACCEPTED"),
        step("LOST"),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      const lost = results.find((r) => r.status === "rejected");
      assert.ok(
        lost?.status === "rejected" &&
          lost.reason instanceof SourcingItemRaceLost,
      );
      const rows = await prisma.sourcingRequestLog.count({
        where: { sourcingRequestId: requestId, kind: "STATUS_CHANGED" },
      });
      assert.equal(rows, 1);
    });

    it("the list filters: open, closed, status, overdue and the text", async () => {
      const openId = await repository.create({
        header: header("open"),
        items: [
          item({
            description: "Kitalált késő",
            expectedArrivalOn: "2026-12-13",
          }),
          item({ description: "Kitalált ma", expectedArrivalOn: "2026-12-14" }),
        ],
        actorId: id("sales"),
      });
      const openItems = (await repository.detail(openId, today))!.items;
      for (const [i, to] of [
        [0, "ORDERED"],
        [1, "ORDERED"],
      ] as const)
        await repository.changeStatus({
          id: openId,
          itemId: openItems[i]!.id,
          from: "NEW",
          to,
          lostReason: null,
          lostNote: null,
          quotedPrice: 1000,
          text: null,
          actorId: id("sales"),
        });
      const closedId = await repository.create({
        header: header("closed"),
        items: [item({ description: "Kitalált elveszett" })],
        actorId: id("sales"),
      });
      await repository.changeStatus({
        id: closedId,
        itemId: (await repository.detail(closedId, today))!.items[0]!.id,
        from: "NEW",
        to: "LOST",
        lostReason: "NO_ANSWER",
        lostNote: null,
        text: null,
        actorId: id("sales"),
      });
      const ids = async (filter: Parameters<typeof repository.list>[0]) =>
        (await repository.list({ ...filter, q: token }, today)).items
          .map((row) => row.contactName.slice(token.length + 1))
          .filter((name) => name === "open" || name === "closed")
          .sort();
      assert.deepEqual(await ids({ open: true }), ["open"]);
      assert.deepEqual(await ids({ open: false }), ["closed"]);
      assert.deepEqual(await ids({ status: "LOST" }), ["closed"]);
      assert.deepEqual(await ids({ overdue: true }), ["open"]);
      const detail = await repository.detail(openId, today);
      assert.deepEqual(
        detail?.items.map((i) => i.overdue),
        [true, false],
      );
      assert.equal(detail?.overdue, true);
      assert.deepEqual(
        (await repository.list({ q: `${token} closed` }, today)).items.map(
          (row) => row.id,
        ),
        [closedId],
      );
    });

    it("the owner options: active colleagues with sourcing.manage only", async () => {
      const options = (await repository.ownerOptions())
        .map((option) => option.id)
        .filter((option) => option.startsWith(PREFIX));
      assert.deepEqual(options, [id("sales")]);
    });
  },
);
