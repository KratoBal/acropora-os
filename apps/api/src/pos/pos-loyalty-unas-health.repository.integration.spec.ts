import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { PosLoyaltyUnasHealthRepository } from "./pos-loyalty-unas-health.js";

/**
 * THE UNAS REDEMPTION'S HEALTH FACTS ON A REAL POSTGRES (e295215d). WHAT TURNS RED: a webshop (Medusa) row counted among the UNAS
 * ones; an open row (undo waiting, or a debit without a sale) missing, or a completed one counted as open; a DIVERGED row not listed,
 * or listed without its reason and points.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = `POS-RED-HEALTH-${Date.now()}`;

describe(
  "a UNAS-beváltás egészség-adatai",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new PosLoyaltyUnasHealthRepository();
    const ids: Record<string, string> = {};

    const row = (
      key: string,
      data: Partial<Prisma.PosLoyaltyRedemptionUncheckedCreateInput>,
    ) =>
      prisma.posLoyaltyRedemption.create({
        data: {
          redeemKey: `${PREFIX}-${key}`,
          customerId: "cus_health_it",
          points: 300,
          valueHuf: new Prisma.Decimal(300),
          pointValueHuf: 1,
          state: "DEBITED",
          ...data,
        },
      });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
    });
    after(async () => {
      if (gate.mode === "run")
        await prisma.posLoyaltyRedemption.deleteMany({
          where: { redeemKey: { startsWith: PREFIX } },
        });
    });

    it("counts the UNAS rows only, lists the open ones and the DIVERGED ones with reason and points", async () => {
      const base = await repository.redemptions();
      const count = (facts: typeof base, state: string) =>
        facts.states.find((s) => s.state === state)?.count ?? 0;

      ids.debited = (await row("debited", { ledger: "UNAS" })).id;
      ids.undo = (
        await row("undo", { ledger: "UNAS", state: "UNDO_PENDING" })
      ).id;
      ids.diverged = (
        await row("diverged", {
          ledger: "UNAS",
          state: "DIVERGED",
          reason: "ACCOUNT_CHANGED",
          points: 450,
        })
      ).id;
      ids.undone = (
        await row("undone", { ledger: "UNAS", state: "UNDONE" })
      ).id;
      ids.medusa = (
        await row("medusa", {
          ledger: "MEDUSA",
          medusaCustomerId: "cus_medusa_it",
          state: "UNDO_PENDING",
        })
      ).id;
      ids.medusaDiverged = (
        await row("medusa-div", {
          ledger: "MEDUSA",
          medusaCustomerId: "cus_medusa_it",
          state: "DIVERGED",
        })
      ).id;

      const facts = await repository.redemptions();
      assert.equal(count(facts, "DEBITED") - count(base, "DEBITED"), 1);
      assert.equal(
        count(facts, "UNDO_PENDING") - count(base, "UNDO_PENDING"),
        1,
        "the Medusa row is not counted",
      );
      assert.equal(
        count(facts, "DIVERGED") - count(base, "DIVERGED"),
        1,
        "the Medusa DIVERGED row is not counted",
      );
      assert.equal(count(facts, "UNDONE") - count(base, "UNDONE"), 1);
      assert.equal(
        facts.openUpdatedAt.length - base.openUpdatedAt.length,
        2,
        "the debit without a sale and the waiting undo",
      );
      const listed = facts.diverged.find((d) => d.id === ids.diverged);
      assert.deepEqual(
        listed && { reason: listed.reason, points: listed.points },
        { reason: "ACCOUNT_CHANGED", points: 450 },
      );
      assert.equal(
        facts.diverged.some((d) => d.id === ids.medusaDiverged),
        false,
      );
    });
  },
);
