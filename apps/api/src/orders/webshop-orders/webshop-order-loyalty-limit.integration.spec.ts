import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import {
  WEBSHOP_LOYALTY_DAILY_CREDIT_LIMIT as LIMIT,
  type AuthenticatedUser,
} from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { MedusaAdminHttpError } from "../../integrations/medusa/medusa-admin.client.js";
import { WebshopOrderLoyaltyService } from "./webshop-order-loyalty.service.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import type { WebshopOrdersService } from "./webshop-orders.service.js";

/*
  THE DAILY LIMIT OF MANUAL POINTS, ON A REAL DATABASE. WHAT TURNS RED: a colleague without the settings permission
  crediting more than the limit to one customer in a day, in one piece, in several, or with two requests at once; a
  retry of a stored request being counted against itself; a write of unknown outcome not counting; the permission
  holder, a debit or another customer being held back.
*/
const gate = integrationDatabaseGate(process.env);
const EMAIL_DOMAIN = "@loyalty-limit-integration.invalid";
const ORDER = "order_loyalty_limit_it";

describe(
  "the daily limit of manual loyalty points",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WebshopOrdersRepository();
    let seller: AuthenticatedUser;
    let other: AuthenticatedUser;
    let owner: AuthenticatedUser;
    const sent: Array<{ points: number; reference: string }> = [];
    let customer = "cus_a";
    let failure: Error | undefined;

    const stored = new Set<string>();
    const client = {
      customerLoyalty: async () => ({
        customer_id: customer,
        balance: 0,
        entries: [],
      }),
      adjustCustomerLoyalty: async (input: {
        points: number;
        reference: string;
      }) => {
        if (failure) throw failure;
        // the shop trims the reference before it compares
        const reference = input.reference.trim();
        const created = !stored.has(reference);
        stored.add(reference);
        if (created) sent.push(input);
        // leaves room for a second request to arrive while this one is out
        await new Promise((resolve) => setTimeout(resolve, 50));
        return {
          created,
          adjustment: { balance: 0, entry: { id: input.reference } },
        };
      },
    };
    const orders = {
      source: async () => ({ order: { customer_id: customer }, status: null }),
      adminClient: async () => client,
    } as unknown as WebshopOrdersService;
    const service = new WebshopOrderLoyaltyService(orders, repository);

    let n = 0;
    const credit = (
      points: number,
      by = seller,
      requestId = `limit-it-${++n}`,
    ) => service.adjust(ORDER, { points, reason: "próba", requestId }, by);
    const refused = (promise: Promise<unknown>) =>
      assert.rejects(promise, (error: { status?: number }) => {
        assert.equal(error.status, 409);
        return true;
      });

    async function removeLeftovers() {
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      await prisma.user.deleteMany({
        where: { email: { endsWith: EMAIL_DOMAIN } },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      const make = async (name: string, role: "SALES" | "OWNER") => {
        const user = await prisma.user.create({
          data: {
            email: `${name}${EMAIL_DOMAIN}`,
            displayName: `Pontkeret teszt ${name}`,
            role,
            isActive: true,
          },
        });
        return {
          ...user,
          permissions: undefined,
        } as unknown as AuthenticatedUser;
      };
      seller = await make("seller", "SALES");
      other = await make("other", "SALES");
      owner = await make("owner", "OWNER");
    });

    beforeEach(async () => {
      if (gate.mode !== "run") return;
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      sent.length = 0;
      stored.clear();
      customer = "cus_a";
      failure = undefined;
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
          darab: await prisma.user.count({
            where: { email: { endsWith: EMAIL_DOMAIN } },
          }),
        },
      ]);
    });

    it("lets the limit through and no more, in one piece or in several", async () => {
      await refused(credit(LIMIT + 1));
      await credit(LIMIT - 100);
      await credit(100);
      await refused(credit(1));
      assert.deepEqual(
        sent.map((row) => row.points),
        [LIMIT - 100, 100],
      );
    });

    it("holds two requests sent at once to the same limit", async () => {
      const results = await Promise.allSettled([
        credit(LIMIT - 100),
        credit(LIMIT - 100),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [
        "fulfilled",
        "rejected",
      ]);
      assert.equal(sent.length, 1);
    });

    it("answers the retry of a stored request, and gives a correction back", async () => {
      await credit(LIMIT, seller, "same");
      assert.equal((await credit(LIMIT, seller, "same")).created, false);
      await credit(-LIMIT);
      await credit(LIMIT);
      await refused(credit(1));
    });

    it("counts a write whose outcome is unknown, and not a refused one", async () => {
      failure = new MedusaAdminHttpError(409, "{}");
      await assert.rejects(credit(LIMIT));
      failure = new Error("timeout");
      await assert.rejects(credit(LIMIT, seller, "lost"));
      failure = undefined;
      await refused(credit(1));
      // the same request again is the retry of the lost one
      await credit(LIMIT, seller, "lost");
      await refused(credit(1));
    });

    it("counts a booking of unknown outcome the cautious way, and says how much of the day it is", async () => {
      failure = new Error("timeout");
      await assert.rejects(credit(-LIMIT * 3));
      await assert.rejects(credit(100));
      failure = undefined;
      await assert.rejects(
        credit(LIMIT),
        /ma eddig: 100, ebből bizonytalan: 100/,
      );
      await credit(LIMIT - 100);
      await refused(credit(1));
    });

    it("writes the missing audit row when the retry finds the points already stored", async () => {
      await credit(LIMIT, seller, "kept");
      await prisma.auditLog.deleteMany({ where: { entityId: ORDER } });
      assert.equal((await credit(LIMIT, seller, "kept")).created, false);
      await refused(credit(1));
      await credit(LIMIT, seller, "kept");
      assert.equal(
        await prisma.auditLog.count({ where: { entityId: ORDER } }),
        1,
      );
    });

    it("counts one stored movement once, however its request is spelled", async () => {
      await credit(LIMIT, seller, "first");
      await credit(-LIMIT, seller, "back");
      assert.equal((await credit(-LIMIT, seller, "back ")).created, false);
      await credit(LIMIT);
      await refused(credit(1));
    });

    it("counts per customer and per colleague, and not for the settings permission", async () => {
      await credit(LIMIT);
      customer = "cus_b";
      await credit(LIMIT);
      customer = "cus_a";
      await credit(LIMIT, other);
      await credit(LIMIT * 3, owner);
      await refused(credit(1));
      await refused(credit(1, other));
    });
  },
);
