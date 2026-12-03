import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { PosLoyaltyUnasHealthController } from "./pos-loyalty-unas-health.controller.js";
import {
  summarizeLedger,
  type LedgerFacts,
  type PosLoyaltyUnasHealthRepository,
} from "./pos-loyalty-unas-health.js";

/*
  THE UNAS POINTS WRITES, READ ONLY (card e184b859; acrobot 65438). WHAT TURNS RED: a PENDING row in the wrong age bucket (a stuck
  row hidden among the fresh ones); a SKIPPED reason or a state lost; the approval's text, a customer address or a UNAS customer id
  in the answer (only counts, times and the sale's id and number); the endpoint behind a right the fleet account does not have.
*/

const NOW = new Date("2026-12-03T10:00:00.000Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

const facts = (over: Partial<LedgerFacts> = {}): LedgerFacts => ({
  states: [
    { state: "DONE", count: 40 },
    { state: "PENDING", count: 4 },
    { state: "DIVERGED", count: 1 },
  ],
  skipped: [
    { reason: "NO_UNAS_ACCOUNT", count: 3 },
    { reason: null, count: 1 },
  ],
  pendingCreatedAt: [
    minutesAgo(2),
    minutesAgo(14.9),
    minutesAgo(30),
    minutesAgo(60 * 25),
  ],
  lastDoneAt: minutesAgo(5),
  doneLast24h: 12,
  diverged: [
    {
      salesOrderId: "so_9",
      orderNumber: "POS-9",
      reason: "BALANCE_MOVED",
      updatedAt: minutesAgo(40),
    },
  ],
  ...over,
});

describe("the UNAS points summary", () => {
  it("puts each PENDING row in its age bucket, and passes the counts, the reasons and the last write on", () => {
    assert.deepEqual(summarizeLedger(facts(), NOW), {
      byState: { DONE: 40, PENDING: 4, DIVERGED: 1 },
      pendingByAge: { under15m: 2, under1h: 1, under24h: 0, over24h: 1 },
      skippedByReason: { NO_UNAS_ACCOUNT: 3, UNKNOWN: 1 },
      lastDoneAt: "2026-12-03T09:55:00.000Z",
      doneLast24h: 12,
      diverged: [
        {
          salesOrderId: "so_9",
          orderNumber: "POS-9",
          reason: "BALANCE_MOVED",
          updatedAt: "2026-12-03T09:20:00.000Z",
        },
      ],
    });
  });

  it("an empty ledger is all zero, with no last write", () => {
    const empty = summarizeLedger(
      facts({
        states: [],
        skipped: [],
        pendingCreatedAt: [],
        lastDoneAt: null,
        doneLast24h: 0,
        diverged: [],
      }),
      NOW,
    );
    assert.deepEqual(empty.pendingByAge, {
      under15m: 0,
      under1h: 0,
      under24h: 0,
      over24h: 0,
    });
    assert.equal(empty.lastDoneAt, null);
  });
});

describe("GET /health/pos-loyalty-unas", () => {
  const repository = {
    accruals: async () => facts(),
    reversals: async () =>
      facts({ states: [{ state: "DONE", count: 1 }], diverged: [] }),
  } as unknown as PosLoyaltyUnasHealthRepository;

  it("is behind orders.view (the fleet account has it, orders.manage it has not)", () => {
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        PosLoyaltyUnasHealthController.prototype.status,
      ),
      [PERMISSIONS.ORDERS_VIEW],
    );
  });

  it("says whether the approval is set, never its text, and carries no customer data", async () => {
    const approval = "Balazs 2026-12-03 07:40 UTC, acrobot 65351";
    const answer = await new PosLoyaltyUnasHealthController(repository, {
      LOYALTY_CARD: "on",
      POS_LOYALTY_UNAS: "on",
      POS_LOYALTY_UNAS_WRITE: "on",
      POS_LOYALTY_UNAS_APPROVAL: approval,
    }).status();
    assert.deepEqual(answer.switches, {
      enabled: true,
      write: true,
      approvalSet: true,
      percent: 3,
    });
    const text = JSON.stringify(answer);
    assert.doesNotMatch(text, /Balazs|acrobot 65351/);
    assert.doesNotMatch(text, /@|email|unasCustomerId|customerId/i);
    assert.equal(answer.accruals.diverged[0]?.orderNumber, "POS-9");
    assert.equal(answer.reversals.byState.DONE, 1);
  });
});
