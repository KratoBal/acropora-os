import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { summarizeWallet, type WalletHealthInput } from "./wallet-health.js";
import type { WalletRunFacts } from "./wallet-runs.js";

/**
 * A `GET /health/wallet` ÖSSZESÍTŐJE (task t-20261203-wallet-egeszseg). WHAT TURNS RED: a Google class state taken from anything but the last
 * refresh (an `updated` after a `rejected` still being `exists`); the 24 hour sums mixing the two kinds or counting a run outside the day; the
 * failure codes not split per code (a round with two codes counted once); an empty history answered with a made-up time or an error; a time
 * that is not ISO; a field that carries a customer or a provider's text.
 */
const NOW = new Date("2026-12-03T18:00:00.000Z");
const at = (hhmm: string) => new Date(`2026-12-03T${hhmm}:00.000Z`);

const empty = (): WalletRunFacts => ({
  registrations: { total: 0, devices: 0, createdLast24h: 0 },
  last: { GOOGLE_CLASS: null, APPLE_PUSH: null },
  lastSuccessAt: { GOOGLE_CLASS: null, APPLE_PUSH: null },
  last24h: [],
  pushCodes24h: [],
});
const input = (over: Partial<WalletHealthInput> = {}): WalletHealthInput => ({
  now: NOW,
  switches: {
    loyaltyCard: true,
    walletEnabled: true,
    appleReady: true,
    googleReady: true,
  },
  facts: empty(),
  appleCertificates: null,
  oldCards: {
    from: "2026-12-03T08:26:00.000Z",
    before: "2026-12-03T15:45:18.000Z",
    candidates: 9,
    customersInWindow: 12,
    withRegisteredDevice: 2,
    mailedAfter: 1,
    alreadyResent: 0,
  },
  refreshMail: { sent: 0, pending: 0, unconfirmed: 0, oldestOpenAt: null },
  ...over,
});

describe("summarizeWallet", () => {
  it("carries the Apple certificates' expiry through as given (dates and counts only), and null when Apple is not set up", () => {
    const certificates = {
      signer: { notAfter: "2027-11-30T09:00:00.000Z", daysLeft: 359 },
      wwdr: { notAfter: "2030-02-20T00:00:00.000Z", daysLeft: 1172 },
    };
    assert.deepEqual(
      summarizeWallet(input({ appleCertificates: certificates })).apple
        .certificates,
      certificates,
    );
    assert.equal(summarizeWallet(input()).apple.certificates, null);
  });

  it("an empty history is an answer, not an error: nulls, zeros, class state `unknown`", () => {
    const h = summarizeWallet(input());
    assert.equal(h.google.classState, "unknown");
    assert.equal(h.google.last, null);
    assert.equal(h.google.lastSuccessAt, null);
    assert.deepEqual(h.google.last24h, {});
    assert.equal(h.apple.push.last, null);
    assert.deepEqual(h.apple.push.last24h, {
      runs: 0,
      devices: 0,
      sent: 0,
      removed: 0,
      failed: 0,
    });
    assert.deepEqual(h.apple.push.failureCodes24h, {});
    assert.equal(h.generatedAt, NOW.toISOString());
  });

  it("the Google class state is the LAST refresh's outcome, and the last success is kept apart", () => {
    const facts = empty();
    facts.last.GOOGLE_CLASS = {
      at: at("17:00"),
      outcome: "updated",
      code: null,
    };
    facts.lastSuccessAt.GOOGLE_CLASS = at("17:00");
    assert.equal(summarizeWallet(input({ facts })).google.classState, "exists");
    facts.last.GOOGLE_CLASS = {
      at: at("17:30"),
      outcome: "rejected",
      code: "HTTP_403",
    };
    const rejected = summarizeWallet(input({ facts })).google;
    assert.equal(
      rejected.classState,
      "unknown",
      "after a rejection it is not known",
    );
    assert.deepEqual(rejected.last, {
      at: at("17:30").toISOString(),
      outcome: "rejected",
      code: "HTTP_403",
    });
    assert.equal(
      rejected.lastSuccessAt,
      at("17:00").toISOString(),
      "the earlier success is still shown",
    );
    facts.last.GOOGLE_CLASS = {
      at: at("17:45"),
      outcome: "not_found",
      code: null,
    };
    assert.equal(
      summarizeWallet(input({ facts })).google.classState,
      "not_found",
    );
  });

  it("the 24 hour sums keep the two kinds apart and add the push counts of every outcome", () => {
    const facts = empty();
    facts.last24h = [
      {
        kind: "GOOGLE_CLASS",
        outcome: "updated",
        runs: 3,
        devices: 0,
        sent: 0,
        removed: 0,
        failed: 0,
      },
      {
        kind: "GOOGLE_CLASS",
        outcome: "rejected",
        runs: 1,
        devices: 0,
        sent: 0,
        removed: 0,
        failed: 0,
      },
      {
        kind: "APPLE_PUSH",
        outcome: "ok",
        runs: 2,
        devices: 6,
        sent: 6,
        removed: 0,
        failed: 0,
      },
      {
        kind: "APPLE_PUSH",
        outcome: "partial",
        runs: 1,
        devices: 4,
        sent: 3,
        removed: 1,
        failed: 1,
      },
    ];
    const h = summarizeWallet(input({ facts }));
    assert.deepEqual(h.google.last24h, { updated: 3, rejected: 1 });
    assert.deepEqual(h.apple.push.last24h, {
      runs: 3,
      devices: 10,
      sent: 9,
      removed: 1,
      failed: 1,
    });
  });

  it("failure codes are counted per code, also when one run carries several", () => {
    const facts = empty();
    facts.pushCodes24h = ["500", "BadDeviceToken,500", "", "ConnectionReset"];
    assert.deepEqual(
      summarizeWallet(input({ facts })).apple.push.failureCodes24h,
      {
        "500": 2,
        BadDeviceToken: 1,
        ConnectionReset: 1,
      },
    );
  });

  it("registrations, the old cards and the re-sent mails pass through as numbers, and the switches as they are", () => {
    const facts = empty();
    facts.registrations = { total: 7, devices: 5, createdLast24h: 2 };
    const h = summarizeWallet(
      input({
        facts,
        refreshMail: {
          sent: 4,
          pending: 1,
          unconfirmed: 2,
          oldestOpenAt: at("15:00"),
        },
        switches: {
          loyaltyCard: true,
          walletEnabled: false,
          appleReady: false,
          googleReady: false,
        },
      }),
    );
    assert.deepEqual(h.apple.registrations, {
      total: 7,
      devices: 5,
      createdLast24h: 2,
    });
    assert.equal(h.oldCards.candidates, 9);
    assert.deepEqual(h.refreshMail, {
      sent: 4,
      pending: 1,
      unconfirmed: 2,
      oldestOpenAt: at("15:00").toISOString(),
    });
    assert.equal(h.apple.configured, false);
    assert.equal(h.google.configured, false);
    assert.equal(h.switches.walletEnabled, false);
  });

  it("the oldest open re-send row's time is an ISO string, or null when nothing is open", () => {
    assert.equal(summarizeWallet(input()).refreshMail.oldestOpenAt, null);
    const open = summarizeWallet(
      input({
        refreshMail: {
          sent: 0,
          pending: 1,
          unconfirmed: 0,
          oldestOpenAt: at("17:20"),
        },
      }),
    );
    assert.equal(open.refreshMail.oldestOpenAt, "2026-12-03T17:20:00.000Z");
  });

  it("every time in the answer is ISO, and nothing in it looks like a customer or an address", () => {
    const facts = empty();
    facts.last.APPLE_PUSH = { at: at("16:00"), outcome: "ok", code: null };
    facts.lastSuccessAt.APPLE_PUSH = at("16:00");
    const text = JSON.stringify(summarizeWallet(input({ facts })));
    for (const m of text.matchAll(
      /"(?:at|lastSuccessAt|generatedAt|from|before|oldestOpenAt)":"([^"]+)"/g,
    ))
      assert.equal(new Date(m[1]!).toISOString(), m[1]);
    assert.ok(!/@|VEVO-|customerNumber|email|displayName/i.test(text));
  });
});
