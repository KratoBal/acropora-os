import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import type {
  WalletRunFacts,
  WalletRunsRepository,
} from "../loyalty-wallet/wallet-runs.js";
import {
  LoyaltyCardWalletHealthController,
  WALLET_HEALTH_DEFAULT_BEFORE,
  WALLET_HEALTH_DEFAULT_FROM,
} from "./loyalty-card-wallet-health.controller.js";
import type { LoyaltyCardRefreshService } from "./loyalty-card-refresh.service.js";
import type { LoyaltyCardRepository } from "./loyalty-card.repository.js";

/**
 * A `GET /health/wallet` VÉGPONT (task t-20261203-wallet-egeszseg). WHAT TURNS RED: the right weaker than orders.view (the fleet account's) or
 * missing; the old cards counted with another window than the settings panel's default, or the window from the query ignored; a window that
 * ends before it begins answered; the endpoint turning into an error when the Wallet is off (that is the very answer it must give); the
 * re-sent mails' stale boundary not the claim's (30 minutes); a write or a call out (it only reads).
 */
const facts = (): WalletRunFacts => ({
  registrations: { total: 3, devices: 2, createdLast24h: 1 },
  last: {
    GOOGLE_CLASS: {
      at: new Date("2026-12-03T17:00:00Z"),
      outcome: "updated",
      code: null,
    },
    APPLE_PUSH: null,
  },
  lastSuccessAt: {
    GOOGLE_CLASS: new Date("2026-12-03T17:00:00Z"),
    APPLE_PUSH: null,
  },
  last24h: [],
  pushCodes24h: [],
});
const make = (
  over: { wallet?: object | null; env?: NodeJS.ProcessEnv } = {},
) => {
  const seen = {
    windows: [] as Array<[Date | null, Date]>,
    stale: [] as Date[],
  };
  const controller = new LoyaltyCardWalletHealthController(
    { facts: async () => facts() } as unknown as WalletRunsRepository,
    {
      refreshMailStates: async (staleBefore: Date) => (
        seen.stale.push(staleBefore),
        {
          sent: 4,
          pending: 1,
          unconfirmed: 0,
          oldestOpenAt: new Date("2026-12-03T17:20:00Z"),
        }
      ),
    } as unknown as LoyaltyCardRepository,
    {
      counts: async (from: Date | null, before: Date) => {
        seen.windows.push([from, before]);
        return {
          from: from?.toISOString() ?? null,
          before: before.toISOString(),
          mailsInWindow: 14,
          customersInWindow: 12,
          withRegisteredDevice: 2,
          mailedAfter: 1,
          alreadyResent: 0,
          candidates: 9,
        };
      },
    } as unknown as LoyaltyCardRefreshService,
    (over.wallet === undefined
      ? {
          appleReady: () => true,
          googleReady: () => true,
          walletEnabled: () => true,
          appleCertificateExpiry: () => null,
        }
      : over.wallet) as never,
    over.env ?? { LOYALTY_CARD: "on" },
  );
  return { controller, seen };
};

describe("GET /health/wallet", () => {
  it("is behind orders.view, the right the fleet's account has", () => {
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        LoyaltyCardWalletHealthController.prototype.status,
      ),
      [PERMISSIONS.ORDERS_VIEW],
    );
  });

  it("counts the old cards in the settings panel's default window, and a query window replaces it", async () => {
    const { controller, seen } = make();
    await controller.status({});
    assert.equal(
      seen.windows[0]![0]!.toISOString(),
      WALLET_HEALTH_DEFAULT_FROM,
    );
    assert.equal(
      seen.windows[0]![1].toISOString(),
      WALLET_HEALTH_DEFAULT_BEFORE,
    );
    await controller.status({
      from: "2026-12-03T09:00:00.000Z",
      before: "2026-12-03T10:00:00.000Z",
    });
    assert.equal(
      seen.windows[1]![0]!.toISOString(),
      "2026-12-03T09:00:00.000Z",
    );
    assert.equal(seen.windows[1]![1].toISOString(), "2026-12-03T10:00:00.000Z");
    assert.equal(WALLET_HEALTH_DEFAULT_FROM, "2026-12-03T08:26:00.000Z");
    assert.equal(WALLET_HEALTH_DEFAULT_BEFORE, "2026-12-03T15:45:18.000Z");
  });

  it("refuses a window that ends before it begins (400)", async () => {
    const { controller } = make();
    await assert.rejects(
      controller.status({
        from: "2026-12-03T10:00:00.000Z",
        before: "2026-12-03T09:00:00.000Z",
      }),
      BadRequestException,
    );
  });

  it("answers the Apple certificates' expiry the wallet service measured at the request's own time, and null with no wallet service", async () => {
    const certificates = {
      signer: { notAfter: "2027-11-30T09:00:00.000Z", daysLeft: 359 },
      wwdr: { notAfter: "2030-02-20T00:00:00.000Z", daysLeft: 1172 },
    };
    const asked: Date[] = [];
    const { controller } = make({
      wallet: {
        appleReady: () => true,
        googleReady: () => false,
        walletEnabled: () => true,
        appleCertificateExpiry: (now: Date) => {
          asked.push(now);
          return certificates;
        },
      },
    });
    const h = await controller.status({});
    assert.deepEqual(h.apple.certificates, certificates);
    assert.equal(asked.length, 1);
    assert.equal(
      asked[0]?.toISOString(),
      h.generatedAt,
      "the day count is measured at the answer's own time",
    );
    assert.equal(
      (await make({ wallet: null }).controller.status({})).apple.certificates,
      null,
    );
  });

  it("answers the whole view when the Wallet is off, with the switches saying so (not an error)", async () => {
    const { controller } = make({
      wallet: {
        appleReady: () => false,
        googleReady: () => false,
        walletEnabled: () => false,
        appleCertificateExpiry: () => null,
      },
      env: {},
    });
    const h = await controller.status({});
    assert.deepEqual(h.switches, {
      loyaltyCard: false,
      walletEnabled: false,
      appleReady: false,
      googleReady: false,
    });
    assert.equal(h.oldCards.candidates, 9);
    assert.equal(
      h.google.classState,
      "exists",
      "the last stored refresh still shows",
    );
  });

  it("answers with the switches off even with no wallet service at all", async () => {
    const { controller } = make({ wallet: null });
    const h = await controller.status({});
    assert.deepEqual(h.switches, {
      loyaltyCard: true,
      walletEnabled: false,
      appleReady: false,
      googleReady: false,
    });
  });

  it("takes the re-sent mails' stale boundary 30 minutes back, like the claim", async () => {
    const { controller, seen } = make();
    const before = Date.now();
    const h = await controller.status({});
    const gap = before - seen.stale[0]!.getTime();
    assert.ok(Math.abs(gap - 30 * 60_000) < 5_000, `boundary ${gap} ms back`);
    assert.deepEqual(h.refreshMail, {
      sent: 4,
      pending: 1,
      unconfirmed: 0,
      oldestOpenAt: "2026-12-03T17:20:00.000Z",
    });
    assert.deepEqual(h.apple.registrations, {
      total: 3,
      devices: 2,
      createdLast24h: 1,
    });
  });
});
