import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { WebshopParcelStatusHealthController } from "./webshop-parcel-status-health.controller.js";

/*
  THE PARCEL STATUS HEALTH CARRIES THE OBSERVER'S LAST REPORT (card 17fe0cfd, acrobot 70245). MI PIROSIT: ha a `lastObserve` /
  `lastAttempt` kimarad a szállító alól; ha a két szállító adata összekeveredik; ha a szinkron saját mezői (enabled, observeMode,
  lastReport, notifyCustomer) elvesznek az összefésüléskor.
*/
const carrier = (enabled: boolean) => ({
  enabled,
  configError: null,
  intervalMinutes: enabled ? 360 : null,
  nextRunAt: null,
  lastRunAt: null,
  lastOutcome: null,
  lastErrorCode: null,
  observeMode: true,
  lastReport: null,
});
const sync = {
  carriers: {
    gls: carrier(false),
    foxpost: carrier(true),
    mpl: carrier(false),
  },
  notifyCustomer: false,
};
const glsObserve = {
  lastObserve: {
    at: "2026-12-10T18:40:00.000Z",
    mode: "live-read" as const,
    asked: 50,
    answered: 50,
    empty: 0,
    failed: [],
    observed: [{ code: "05", description: "Kézbesítve", parcels: 50 }],
  },
  lastAttempt: {
    at: "2026-12-10T18:40:00.000Z",
    outcome: "ok" as const,
    errorCode: null,
  },
};
const nothing = { lastObserve: null, lastAttempt: null };
const mplObserve = {
  lastObserve: null,
  lastAttempt: {
    at: "2026-12-12T20:00:00.000Z",
    outcome: "ok" as const,
    errorCode: null,
  },
};

describe("GET /health/parcel-status-sync", () => {
  const controller = new WebshopParcelStatusHealthController(
    { allapot: () => sync } as never,
    {
      observeStatus: (c: string) =>
        c === "gls" ? glsObserve : c === "mpl" ? mplObserve : nothing,
    } as never,
  );

  it("each carrier carries its own observer report next to the sync's own fields", () => {
    const status = controller.status();
    assert.deepEqual(status.carriers.gls.lastObserve, glsObserve.lastObserve);
    assert.deepEqual(status.carriers.gls.lastAttempt, glsObserve.lastAttempt);
    assert.equal(status.carriers.foxpost.lastObserve, null);
    assert.equal(status.carriers.foxpost.lastAttempt, null);
    // MPL (card 0588e52b): its own observer's report, next to its own sync fields
    assert.deepEqual(status.carriers.mpl.lastAttempt, mplObserve.lastAttempt);
    assert.equal(status.carriers.mpl.enabled, false);
  });

  it("the sync's own fields survive the merge", () => {
    const status = controller.status();
    assert.equal(status.carriers.gls.enabled, false);
    assert.equal(status.carriers.foxpost.enabled, true);
    assert.equal(status.carriers.foxpost.intervalMinutes, 360);
    assert.equal(status.carriers.gls.observeMode, true);
    assert.equal(status.notifyCustomer, false);
  });
});
