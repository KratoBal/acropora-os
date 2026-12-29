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

    it("a pickup closed without an invoice has its own row, and the order reads back the last one: who, when, which receipt", async () => {
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      assert.equal(await repository.closedWithoutInvoice(ORDER), null);
      const trace = {
        kind: "without-invoice" as const,
        userId,
        orderId: ORDER,
        from: "ready_for_pickup",
        to: "closed",
        reason: "A vevő nyugtát kapott a pénztárgépből",
        missing: ["kiállított számla"],
      };
      await repository.requestShippingOverride({
        ...trace,
        receiptNumber: null,
      });
      // another exception of the same order is not this one
      const rowId = await repository.requestShippingOverride({
        ...trace,
        receiptNumber: "2876/00003",
      });
      await repository.markShippingOverrideApplied(rowId, {
        ...trace,
        receiptNumber: "2876/00003",
      });
      await repository.requestShippingOverride({
        ...trace,
        kind: "personal",
        reason: PERSONAL_DELIVERY_REASON,
      });
      const [first, second] = await rows();
      assert.equal(first!.action, "webshop-order.closed-without-invoice");
      assert.deepEqual(second!.metadata, {
        status: "applied",
        from: "ready_for_pickup",
        to: "closed",
        reason: trace.reason,
        missing: ["kiállított számla"],
        receiptNumber: "2876/00003",
      });
      const kept = await repository.closedWithoutInvoice(ORDER);
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { displayName: true },
      });
      assert.deepEqual(
        kept && { by: kept.by, receiptNumber: kept.receiptNumber },
        {
          by: user.displayName,
          receiptNumber: "2876/00003",
        },
      );
      assert.ok(!Number.isNaN(Date.parse(kept!.at)));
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
