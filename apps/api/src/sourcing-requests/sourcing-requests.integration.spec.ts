import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import {
  SOURCING_TURNS,
  type SourcingItemStatus,
  type SourcingTurn,
} from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import {
  SourcingItemRaceLost,
  SourcingMergeRefused,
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
 *   6. Whose turn (S2): the database filter puts every request under the turn the shared `sourcingRequestTurn` gives it,
 *      an overdue or stale item makes it the shop's turn, the stale edge is exactly three days, and the counts agree.
 *   7. A merge (Luca, 2026-12-15): the counts add up on the first item, the others' photo links and log rows move to it
 *      (a photo it already has is not linked twice, and the photo trigger lets the emptied items go), one ITEM_UPDATED
 *      row says so; an item that differs, or one of another request, stops it with nothing written.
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
      // the photo links first: the trigger keeps an item that still has them
      await prisma.document.deleteMany({
        where: { fileName: { startsWith: PREFIX } },
      });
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

    it("whose turn: the filter, the shared rule and the counts agree", async () => {
      const now = new Date("2026-12-14T12:00:00Z");
      const days = (n: number) => new Date(now.getTime() - n * 86_400_000);
      const make = async (
        name: string,
        steps: {
          to: SourcingItemStatus;
          expectedArrivalOn?: string;
          changedAt?: Date;
        }[],
      ) => {
        const requestId = await repository.create({
          header: header(`t-${name}`),
          items: steps.map((step, i) =>
            item({
              description: `Kitalált ${name} ${i}`,
              expectedArrivalOn: step.expectedArrivalOn ?? null,
            }),
          ),
          actorId: id("sales"),
        });
        const items = (await repository.detail(requestId, today))!.items;
        for (const [i, step] of steps.entries()) {
          if (step.to !== "NEW")
            await repository.changeStatus({
              id: requestId,
              itemId: items[i]!.id,
              from: "NEW",
              to: step.to,
              lostReason: step.to === "LOST" ? "BOUGHT_ELSEWHERE" : null,
              lostNote: null,
              quotedPrice: 1000,
              text: null,
              actorId: id("sales"),
            });
          if (step.changedAt)
            await prisma.sourcingRequestItem.update({
              where: { id: items[i]!.id },
              data: { statusChangedAt: step.changedAt },
            });
        }
        return requestId;
      };
      const expected: Record<string, SourcingTurn> = {
        mine: "MINE",
        arrived: "MINE",
        customer: "CUSTOMER",
        notified: "CUSTOMER",
        "stale-edge": "MINE",
        "fresh-edge": "CUSTOMER",
        transit: "IN_TRANSIT",
        late: "MINE",
        mixed: "MINE",
        closed: "CLOSED",
      };
      await make("mine", [{ to: "NEW" }]);
      await make("arrived", [{ to: "ARRIVED" }]);
      await make("customer", [{ to: "PRICE_GIVEN" }]);
      await make("notified", [{ to: "CUSTOMER_NOTIFIED" }]);
      await make("stale-edge", [{ to: "PRICE_GIVEN", changedAt: days(3) }]);
      await make("fresh-edge", [
        { to: "PRICE_GIVEN", changedAt: new Date(days(3).getTime() + 60_000) },
      ]);
      await make("transit", [
        { to: "ORDERED", expectedArrivalOn: "2026-12-14" },
      ]);
      await make("late", [{ to: "ORDERED", expectedArrivalOn: "2026-12-13" }]);
      await make("mixed", [
        { to: "ORDERED" },
        { to: "ARRIVED" },
        { to: "LOST" },
      ]);
      await make("closed", [{ to: "HANDED_OVER" }, { to: "LOST" }]);

      const q = `${token} t-`;
      const names = (rows: { contactName: string }[]) =>
        rows.map((row) => row.contactName.slice(q.length)).sort();
      const all = (await repository.list({ q }, today, now)).items;
      assert.deepEqual(
        Object.fromEntries(
          all.map((row) => [row.contactName.slice(q.length), row.turn]),
        ),
        expected,
      );
      for (const turn of SOURCING_TURNS) {
        const listed = (await repository.list({ q, turn }, today, now)).items;
        assert.deepEqual(
          names(listed),
          Object.keys(expected)
            .filter((name) => expected[name] === turn)
            .sort(),
          turn,
        );
      }
      const attention = (
        await repository.list({ q, attention: true }, today, now)
      ).items;
      assert.deepEqual(names(attention), ["late", "stale-edge"]);
      assert.ok(attention.every((row) => row.attention));
      assert.deepEqual(
        names(
          (
            await repository.list(
              { q, turn: "MINE", attention: false },
              today,
              now,
            )
          ).items,
        ),
        ["arrived", "mine", "mixed"],
      );
      assert.deepEqual(await repository.turnCounts({ q }, today, now), {
        MINE: 5,
        CUSTOMER: 3,
        IN_TRANSIT: 1,
        CLOSED: 1,
        ALL: 10,
        ATTENTION: 2,
      });
    });

    it("a merge adds the counts, moves the photos and the log, and refuses an item that differs", async () => {
      const requestId = await repository.create({
        header: header("merge"),
        items: [
          item({ description: "Kitalált sókeverő", quotedPrice: 12000 }),
          item({
            description: "kitalált  SÓKEVERŐ",
            quotedPrice: 12000,
            quantity: 2,
          }),
          item({ description: "Kitalált sókeverő", quotedPrice: 12000 }),
          item({ description: "Kitalált sókeverő", quotedPrice: 9000 }),
        ],
        actorId: id("sales"),
      });
      const [first, second, third, cheaper] = (await repository.detail(
        requestId,
        today,
      ))!.items;
      await repository.changeStatus({
        id: requestId,
        itemId: third!.id,
        from: "NEW",
        to: "RESEARCHING",
        lostReason: null,
        lostNote: null,
        text: null,
        actorId: id("sales"),
      });
      const photo = async (name: string, ...itemIds: string[]) => {
        const document = await prisma.document.create({
          data: {
            kind: "PHOTO",
            fileName: `${PREFIX}${name}-${s}.jpg`,
            contentType: "image/jpeg",
            sizeBytes: 1,
            // an own document has its bytes in one place and a hash (the Document CHECKs); nothing reads them here
            storageKey: `${PREFIX}${name}-${s}`,
            sha256: "0".repeat(64),
          },
        });
        for (const itemId of itemIds)
          await prisma.documentLink.create({
            data: {
              documentId: document.id,
              ownerType: "SOURCING_REQUEST_ITEM",
              ownerId: itemId,
              role: "PHOTO",
            },
          });
        return document.id;
      };
      // a history row of the item that goes: it must stay, on the item it becomes
      const history = await prisma.sourcingRequestLog.create({
        data: {
          sourcingRequestId: requestId,
          itemId: second!.id,
          kind: "ITEM_UPDATED",
          payload: { fields: ["supplierName"] },
        },
      });
      const shared = await photo("shared", first!.id, second!.id);
      const own = await photo("own", second!.id);

      // a different price, a different status, an item of another request: refused, nothing written
      for (const [others, message] of [
        [[cheaper!.id], /egységárú/],
        [[third!.id], /állapotú/],
        [["nincs-ilyen"], /Nincs ilyen tétel/],
      ] as const) {
        await assert.rejects(
          repository.mergeItems({
            id: requestId,
            targetId: first!.id,
            itemIds: others,
            actorId: id("sales"),
          }),
          (error: unknown) =>
            error instanceof SourcingMergeRefused &&
            message.test(error.message),
        );
      }
      assert.equal(
        await prisma.sourcingRequestItem.count({
          where: { sourcingRequestId: requestId },
        }),
        4,
      );

      await repository.mergeItems({
        id: requestId,
        targetId: first!.id,
        itemIds: [second!.id],
        actorId: id("sales"),
      });
      const after = (await repository.detail(requestId, today))!;
      const links = await prisma.documentLink.findMany({
        where: {
          ownerType: "SOURCING_REQUEST_ITEM",
          ownerId: { in: [first!.id, second!.id] },
        },
        select: { documentId: true, ownerId: true },
      });
      assert.equal(
        (
          await prisma.sourcingRequestLog.findUniqueOrThrow({
            where: { id: history.id },
          })
        ).itemId,
        first!.id,
        "HISTORY-MOVED",
      );
      assert.deepEqual(
        [
          after.items.map((i) => [i.id === first!.id, i.quantity]),
          links
            .map((l) => [
              l.documentId === shared
                ? "shared"
                : l.documentId === own
                  ? "own"
                  : "?",
              l.ownerId === first!.id,
            ])
            .sort(),
          after.log
            .filter((row) => row.kind === "ITEM_UPDATED" && row.text !== null)
            .map((row) => [row.kind, row.itemId === first!.id, row.text]),
        ],
        [
          [
            [true, 3],
            [false, 1],
            [false, 1],
          ],
          [
            ["own", true],
            ["shared", true],
          ],
          [["ITEM_UPDATED", true, "2 azonos tétel összevonva, 3 db."]],
        ],
        "MERGED",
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
