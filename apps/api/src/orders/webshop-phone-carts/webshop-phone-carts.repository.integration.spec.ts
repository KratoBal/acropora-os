import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { WebshopPhoneCartsRepository } from "./webshop-phone-carts.repository.js";

/**
 * The list of the last telephone carts comes from the audit log (card 551c792e). WHAT TURNS RED: another step of a cart lists it again;
 * an older one is listed; the newest is not the first; a cart is lost when its maker's user is gone.
 */
const gate = integrationDatabaseGate(process.env);
const EMAIL = "phone-cart-it@phone-cart-integration.invalid";
const CARTS = ["cart_it_old", "cart_it_1", "cart_it_2"];

describe(
  "the telephone carts of the audit log",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WebshopPhoneCartsRepository();
    const where = { entityId: { in: CARTS } };
    const removeLeftovers = async () => {
      await prisma.auditLog.deleteMany({ where });
      await prisma.user.deleteMany({ where: { email: EMAIL } });
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
    });
    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        { nev: "AuditLog", darab: await prisma.auditLog.count({ where }) },
        {
          nev: "User",
          darab: await prisma.user.count({ where: { email: EMAIL } }),
        },
      ]);
    });

    it("one row per cart, the newest first, with its maker's name", async () => {
      const { id: userId } = await prisma.user.create({
        data: {
          email: EMAIL,
          displayName: "Telefonos teszt",
          role: "OWNER",
          isActive: true,
        },
      });
      const since = new Date(Date.now() - 60_000);
      for (const cart of CARTS)
        await repository.record(userId, cart, {
          action: "created",
          account: false,
          items: 1,
        });
      await repository.record(userId, "cart_it_1", {
        action: "link-sent",
        sent: true,
      });
      const at = async (entityId: string, createdAt: Date) =>
        prisma.auditLog.updateMany({
          where: { entityId, action: "webshop-phone-cart.created" },
          data: { createdAt },
        });
      await at("cart_it_old", new Date(since.getTime() - 1000));
      await at("cart_it_1", new Date(since.getTime() + 1000));
      await at("cart_it_2", new Date(since.getTime() + 2000));

      const listed = async () =>
        (await repository.lastCreated(since, 100))
          .filter((row) => CARTS.includes(row.id))
          .map((row) => [row.id, row.createdByName]);
      assert.deepEqual(await listed(), [
        ["cart_it_2", "Telefonos teszt"],
        ["cart_it_1", "Telefonos teszt"],
      ]);
      assert.deepEqual(
        await repository.names([userId, "nobody"]),
        new Map([[userId, "Telefonos teszt"]]),
      );

      await prisma.user.delete({ where: { id: userId } });
      assert.deepEqual(await listed(), [
        ["cart_it_2", null],
        ["cart_it_1", null],
      ]);
    });
  },
);
