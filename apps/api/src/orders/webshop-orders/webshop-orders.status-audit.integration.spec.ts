import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import { PERSONAL_DELIVERY_REASON } from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { confirmationLetterOf } from "./webshop-orders.rules.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";

/**
 * A STÁTUSZVÁLTÁS NAPLÓJA ÉS A KISZÁLLÍTÁSI KAPU FELÜLBÍRÁLÁSÁNAK NAPLÓJA VALÓDI ADATBÁZISON (kártya 33a0d3c7). MI PIROSÍT: ha a sima váltás
 * bármi mást ír, mint az eddigi egy sort; ha a felülbírálás nem külön, szűrhető sor (külön `action`) az indokkal, a hiányzó résszel és az
 * állapotokkal; ha a váltás sora a felülbírálásnál megváltozik (az alakja a régi marad); ha a két sor nem ugyanahhoz a felhasználóhoz és
 * rendeléshez tartozik.
 */
const gate = integrationDatabaseGate(process.env);
const ORDER = "order_status_audit_it";
const EMAIL = "status-audit-it@status-audit-integration.invalid";

describe(
  "the order status audit and the shipping gate override",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WebshopOrdersRepository();
    let userId = "";

    async function removeLeftovers() {
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      await prisma.user.deleteMany({ where: { email: EMAIL } });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      userId = (
        await prisma.user.create({
          data: {
            email: EMAIL,
            displayName: "Státusz napló teszt",
            role: "OWNER",
            isActive: true,
          },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "AuditLog of the test order",
          darab: await prisma.auditLog.count({ where: { entityId: ORDER } }),
        },
        {
          nev: "User by test domain",
          darab: await prisma.user.count({ where: { email: EMAIL } }),
        },
      ]);
    });

    const rows = () =>
      prisma.auditLog.findMany({
        where: { entityId: ORDER },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          userId: true,
          action: true,
          entityType: true,
          metadata: true,
        },
      });

    it("a plain change writes exactly the one status row it always did", async () => {
      await repository.recordStatusChange({
        userId,
        orderId: ORDER,
        from: "confirmed",
        to: "stocking",
      });
      assert.deepEqual(await rows(), [
        {
          userId,
          action: "webshop-order.status-changed",
          entityType: "WebshopOrder",
          metadata: { from: "confirmed", to: "stocking" },
        },
      ]);
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
    });

    // kártya b0720d6d: a visszaigazoló levél sorsa a naplóból olvasható
    it("a confirmation's row and a resend say what became of the letter", async () => {
      await repository.recordStatusChange({
        userId,
        orderId: ORDER,
        from: "pending_processing",
        to: "confirmed",
        mail: { sent: false, reason: "failed" },
      });
      await repository.recordStatusMailResent({
        userId,
        orderId: ORDER,
        mail: { sent: true },
        status: "confirmed",
      });
      const written = await rows();
      const metadata = (action: string) =>
        written.find((row) => row.action === action)?.metadata;
      assert.equal(written.length, 2);
      assert.deepEqual(metadata("webshop-order.status-changed"), {
        from: "pending_processing",
        to: "confirmed",
        mail: { sent: false, reason: "failed" },
      });
      assert.deepEqual(metadata("webshop-order.status-mail-resent"), {
        sent: true,
        status: "confirmed",
      });
      // the rows as they are written are the rows the 24-hour mark reads
      const traces = await repository.confirmationTraces([ORDER]);
      assert.equal(
        confirmationLetterOf(traces.get(ORDER)!.slice(0, 1)),
        "missing",
      );
      assert.equal(confirmationLetterOf(traces.get(ORDER)!), "gone");
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
    });

    it("an overridden shipping gate has its own row: requested before the webshop call, applied after it, and the status row keeps its shape", async () => {
      const trace = {
        userId,
        orderId: ORDER,
        from: "stocking",
        to: "out_for_delivery",
        reason: "A csomagot a GLS portálján adtuk fel kézzel",
        missing: ["kiállított számla", "feladott csomag"],
      };
      const rowId = await repository.requestShippingOverride(trace);
      // an attempt the webshop refused: only the requested row exists
      const attempt = await rows();
      assert.equal(attempt.length, 1);
      assert.equal(
        attempt[0]!.action,
        "webshop-order.shipping-gate-overridden",
      );
      assert.deepEqual(attempt[0]!.metadata, {
        status: "requested",
        from: "stocking",
        to: "out_for_delivery",
        reason: "A csomagot a GLS portálján adtuk fel kézzel",
        missing: ["kiállított számla", "feladott csomag"],
      });
      await repository.markShippingOverrideApplied(rowId, trace);
      await repository.recordStatusChange({
        userId,
        orderId: ORDER,
        from: "stocking",
        to: "out_for_delivery",
      });
      const written = await rows();
      assert.equal(written.length, 2);
      const byAction = Object.fromEntries(
        written.map((row) => [row.action, row]),
      );
      assert.deepEqual(byAction["webshop-order.status-changed"]!.metadata, {
        from: "stocking",
        to: "out_for_delivery",
      });
      assert.deepEqual(
        byAction["webshop-order.shipping-gate-overridden"]!.metadata,
        {
          status: "applied",
          from: "stocking",
          to: "out_for_delivery",
          reason: "A csomagot a GLS portálján adtuk fel kézzel",
          missing: ["kiállított számla", "feladott csomag"],
        },
      );
      assert.ok(
        written.every(
          (row) => row.userId === userId && row.entityType === "WebshopOrder",
        ),
      );
    });

    it("a personal delivery has its own action, apart from the override: requested before the webshop call, applied after, with the constant reason", async () => {
      const trace = {
        kind: "personal" as const,
        userId,
        orderId: ORDER,
        from: "stocking",
        to: "out_for_delivery",
        reason: PERSONAL_DELIVERY_REASON,
        missing: ["feladott csomag"],
      };
      // the previous case leaves its two rows: this one starts from a clean order
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      const rowId = await repository.requestShippingOverride(trace);
      const attempt = await rows();
      assert.equal(attempt.length, 1);
      assert.equal(attempt[0]!.action, "webshop-order.personal-delivery");
      assert.deepEqual(attempt[0]!.metadata, {
        status: "requested",
        from: "stocking",
        to: "out_for_delivery",
        reason: PERSONAL_DELIVERY_REASON,
        missing: ["feladott csomag"],
      });
      await repository.markShippingOverrideApplied(rowId, trace);
      const applied = await rows();
      assert.equal(applied.length, 1);
      assert.equal(applied[0]!.action, "webshop-order.personal-delivery");
      assert.deepEqual(
        (applied[0]!.metadata as { status: string }).status,
        "applied",
      );
      assert.ok(
        applied.every(
          (row) => row.userId === userId && row.entityType === "WebshopOrder",
        ),
      );
    });

    // card 95d0169f. RED when: a settling is not read back whole, newest first, or another order's or another row is read as one
    it("a signal settled by hand is kept with what it was about, why, who and when", async () => {
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      const settle = (orderId: string, basis: string, reason: string | null) =>
        repository.recordSignalSettled({
          orderId,
          userId,
          signal: "pickup_unpaid",
          basis,
          reason,
        });
      await settle(ORDER, "transfer", "A pénztárnál fizetett");
      await settle(ORDER, "balance", "A hátralékot elengedtük");
      await settle(ORDER, "balance", null);
      await settle(`${ORDER}_other`, "transfer", "Egy másik rendelés");
      await repository.recordStatusChange({
        userId,
        orderId: ORDER,
        from: "ready_for_pickup",
        to: "closed",
      });
      const { displayName: by } = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { displayName: true },
      });
      const kept = await repository.signalSettlements([ORDER]);
      assert.ok(kept.every((row) => !Number.isNaN(Date.parse(row.at))));
      const row = { orderId: ORDER, signal: "pickup_unpaid", by, at: "" };
      assert.deepEqual(
        kept.map((one) => ({ ...one, at: "" })),
        [
          { ...row, basis: "balance", reason: "", reopened: true },
          { ...row, basis: "balance", reason: "A hátralékot elengedtük" },
          { ...row, basis: "transfer", reason: "A pénztárnál fizetett" },
        ],
      );
      assert.deepEqual(await repository.signalSettlements([]), []);
      await prisma.auditLog.deleteMany({
        where: { entityId: { in: [ORDER, `${ORDER}_other`] } },
      });
    });

    it("a pickup's closing has its own row by what was chosen, and only a closing that went through is read back", async () => {
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      assert.equal(await repository.pickupClosed(ORDER), null);
      const base = {
        userId,
        orderId: ORDER,
        from: "ready_for_pickup",
        to: "closed",
        reason: "x",
        missing: ["kiállított számla"],
      };
      // closed on a receipt while it could still be chosen: the row stays readable (nothing writes one since 2026-12-31)
      const receiptRow = (entityId: string, status: "requested" | "applied") =>
        prisma.auditLog.create({
          data: {
            userId,
            action: "webshop-order.closed-on-receipt",
            entityType: "WebshopOrder",
            entityId,
            metadata: { status, receiptNumber: "2876/00003", unpaid: null },
          },
        });
      await receiptRow(ORDER, "requested");
      assert.equal(await repository.pickupClosed(ORDER), null);
      await receiptRow(ORDER, "applied");
      const by = (
        await prisma.user.findUniqueOrThrow({
          where: { id: userId },
          select: { displayName: true },
        })
      ).displayName;
      const read = async () => {
        const kept = await repository.pickupClosed(ORDER);
        assert.ok(!Number.isNaN(Date.parse(kept!.at)));
        return { ...kept, at: "" };
      };
      assert.deepEqual(await read(), {
        at: "",
        by,
        invoice: "receipt",
        receiptNumber: "2876/00003",
        unpaid: null,
      });

      for (const pickup of [
        { invoice: "later" as const, unpaid: null },
        { invoice: null, unpaid: "shared_card" as const },
      ]) {
        const before = await repository.pickupClosed(ORDER);
        const rowId = await repository.requestShippingOverride({
          ...base,
          pickup,
        });
        // refused by the shop it stays `requested`, and is not a closing (barracuda 85961)
        assert.deepEqual(await repository.pickupClosed(ORDER), before);
        await repository.markShippingOverrideApplied(rowId, {
          ...base,
          pickup,
        });
        assert.deepEqual(await read(), {
          at: "",
          by,
          receiptNumber: null,
          ...pickup,
        });
      }
      // another exception of the same order is not a closing
      const personal = {
        ...base,
        kind: "personal" as const,
        reason: PERSONAL_DELIVERY_REASON,
      };
      await repository.markShippingOverrideApplied(
        await repository.requestShippingOverride(personal),
        personal,
      );
      assert.equal((await read()).unpaid, "shared_card");

      // the list (card 17b5e4ae): the order once, by its last closing; not the ones closed on a receipt or refused by the shop
      const listed = async () =>
        (await repository.pickupsClosedUnsettled()).filter((row) =>
          row.orderId.startsWith(ORDER),
        );
      const last = await repository.pickupClosed(ORDER);
      assert.deepEqual(await listed(), [{ orderId: ORDER, ...last }]);
      await repository.requestShippingOverride({
        ...base,
        orderId: `${ORDER}_refused`,
        pickup: { invoice: "later", unpaid: null },
      });
      await receiptRow(`${ORDER}_receipt`, "applied");
      assert.equal((await listed()).length, 1);
      await prisma.auditLog.deleteMany({
        where: { entityId: { in: [`${ORDER}_refused`, `${ORDER}_receipt`] } },
      });

      const kept = await rows();
      assert.deepEqual(
        kept.map((row) => row.action),
        [
          "webshop-order.closed-on-receipt",
          "webshop-order.closed-on-receipt",
          "webshop-order.closed-invoice-later",
          "webshop-order.closed-unpaid",
          "webshop-order.personal-delivery",
        ],
      );
      assert.deepEqual(kept[2]!.metadata, {
        status: "applied",
        from: "ready_for_pickup",
        to: "closed",
        reason: "x",
        missing: ["kiállított számla"],
        unpaid: null,
      });
      // the list asks for many at once (card 5f3248f4): only a receipt whose closing went through
      const other = (n: number) => `${ORDER}-list-${n}`;
      try {
        await receiptRow(other(1), "applied");
        await receiptRow(other(2), "requested");
        for (const [n, trace, applied] of [
          [
            3,
            {
              ...base,
              pickup: {
                invoice: "later" as const,
                unpaid: null,
              },
            },
            true,
          ],
          [4, personal, true],
        ] as const) {
          const input = { ...trace, orderId: other(n) };
          const rowId = await repository.requestShippingOverride(input);
          if (applied)
            await repository.markShippingOverrideApplied(rowId, input);
        }
        assert.deepEqual(
          [...(await repository.closedOnReceipt([1, 2, 3, 4].map(other)))],
          [other(1)],
        );
        assert.equal((await repository.closedOnReceipt([])).size, 0);
      } finally {
        await prisma.auditLog.deleteMany({
          where: { entityId: { in: [1, 2, 3, 4].map(other) } },
        });
      }
    });

    // kártya b0720d6d: a lista a visszaigazoló levél sorsát innen olvassa
    it("the confirmation's traces come per order, oldest first, without the other rows", async () => {
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      const row = (action: string, minute: number, metadata: object) => ({
        userId,
        action,
        entityType: "WebshopOrder",
        entityId: ORDER,
        metadata,
        createdAt: new Date(Date.UTC(2026, 11, 29, 10, minute)),
      });
      const changed = "webshop-order.status-changed";
      const again = "webshop-order.status-mail-resent";
      await prisma.auditLog.createMany({
        data: [
          row(again, 5, { sent: true, status: "confirmed" }),
          row(changed, 1, { from: "pending_processing", to: "confirmed" }),
          row("webshop-order.personal-delivery", 3, { status: "applied" }),
        ],
      });
      const traces = await repository.confirmationTraces([ORDER, "order_none"]);
      assert.deepEqual(
        [...traces],
        [
          [
            ORDER,
            [
              {
                action: changed,
                metadata: { from: "pending_processing", to: "confirmed" },
              },
              { action: again, metadata: { sent: true, status: "confirmed" } },
            ],
          ],
        ],
      );
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
    });

    it("the orders whose letter of one kind was thrown away", async () => {
      const mails = ["mail_b0720d6d_1", "mail_b0720d6d_2"];
      const where = { entityType: "WebshopMail", entityId: { in: mails } };
      await prisma.auditLog.deleteMany({ where });
      await prisma.auditLog.createMany({
        data: ["order-status-confirmed", "order-status-closed"].map(
          (template, index) => ({
            userId,
            action: "webshop_mail.discarded",
            entityType: "WebshopMail",
            entityId: mails[index]!,
            metadata: {
              template,
              orderNumber: 38,
              resourceId: `${ORDER}_${index}`,
            },
          }),
        ),
      });
      const found = await repository.discardedMailOrders(
        "order-status-confirmed",
      );
      assert.deepEqual(
        [found.has(`${ORDER}_0`), found.has(`${ORDER}_1`)],
        [true, false],
      );
      await prisma.auditLog.deleteMany({ where });
    });
  },
);
