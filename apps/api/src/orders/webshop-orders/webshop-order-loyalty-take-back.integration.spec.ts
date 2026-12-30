import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";

/*
  THE WITHDRAWAL SIGNAL ON A REAL DATABASE. WHAT TURNS RED: an order's filed withdrawal not found, or another order's
  task (or another kind of task on the same page link) taken for one.
*/
const gate = integrationDatabaseGate(process.env);
const EMAIL = "take-back-it@take-back-integration.invalid";
const PREFIX = "take-back-it-";

describe(
  "the filed withdrawal of an order",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WebshopOrdersRepository();

    async function removeLeftovers() {
      await prisma.task.deleteMany({
        where: { title: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({ where: { email: EMAIL } });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      const user = await prisma.user.create({
        data: {
          email: EMAIL,
          displayName: "Elállás jelzés teszt",
          role: "OWNER",
          isActive: true,
        },
      });
      const task = (name: string, sourceRef: string, order: string) =>
        prisma.task.create({
          data: {
            title: `${PREFIX}${name}`,
            sourceRef,
            linkUrl: `/webshop/rendelesek/${order}`,
            assigneeId: user.id,
          },
        });
      await task("withdrawal", "withdrawal:take-back-it-1", "order_tb_with");
      await task("complaint", "complaint:take-back-it-2", "order_tb_other");
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "Task by test prefix",
          darab: await prisma.task.count({
            where: { title: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "User by test domain",
          darab: await prisma.user.count({ where: { email: EMAIL } }),
        },
      ]);
    });

    it("is found by its order, and only a withdrawal counts", async () => {
      assert.equal(
        await repository.hasWithdrawalDeclaration("order_tb_with"),
        true,
      );
      assert.equal(
        await repository.hasWithdrawalDeclaration("order_tb_other"),
        false,
      );
      assert.equal(
        await repository.hasWithdrawalDeclaration("order_tb_none"),
        false,
      );
    });
  },
);
