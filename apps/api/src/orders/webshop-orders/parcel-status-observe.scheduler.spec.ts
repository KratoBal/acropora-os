import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ConflictException } from "@nestjs/common";

import { describeObservation } from "./parcel-status-codes.js";
import type { ParcelStatusCodeObservation } from "./parcel-status-codes.js";
import { ParcelStatusCodesService } from "./parcel-status-codes.service.js";
import {
  ParcelStatusObserveScheduler,
  parcelStatusObserveConfig,
} from "./parcel-status-observe.scheduler.js";

// What this proves (task t-20261130-futar-megfigyelo-utemezett): the server's own carrier status observer. MI PIROSIT: a kapcsolo nelkul
// (vagy "true"-nal tagabb ertekkel) fut; a ket szallito kapcsoloja osszekeveredik; egy hibas idozites nem nevezi meg a szallitot, vagy
// leallitja az egesz API-t; a napló csomagszamot, rendeles-azonositot vagy hibaszoveget visz ki; a stub-mod "valaszt" ad; live-read alatt
// a GetParcelStatuses-en kivul MAS hivas is kimegy a futarnak (iras); egy hiba egy sorban, kodkent jelenik meg, szoveg nelkul.
const OBSERVATION: ParcelStatusCodeObservation = {
  carrier: "gls",
  mode: "live",
  asked: 50,
  answered: 41,
  empty: 6,
  failed: [{ error: "HTTP_500", parcels: 3 }],
  observed: [
    { code: "05", description: "Kézbesítve", parcels: 30 },
    { code: "02", description: "", parcels: 11 },
  ],
  deliveredCodes: ["05"],
  deliveredParcels: 30,
  noTimeParcels: 4,
  afterDelivered: [{ code: "23", parcels: 2 }],
};

const ENV_KEYS = [
  "GLS_API_MODE",
  "FOXPOST_API_MODE",
  "GLS_MYGLS_USERNAME",
  "GLS_MYGLS_PASSWORD",
  "GLS_MYGLS_CLIENT_NUMBER",
  "GLS_STATUS_OBSERVE_ENABLED",
  "FOXPOST_STATUS_OBSERVE_ENABLED",
  "PARCEL_STATUS_OBSERVE_INTERVAL_MINUTES",
  "PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES",
] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  globalThis.fetch = realFetch;
});

describe("parcelStatusObserveConfig", () => {
  it("only the exact string true switches a carrier on, each on its own switch", () => {
    for (const value of ["TRUE", "1", "yes", " true", "", undefined]) {
      assert.equal(
        parcelStatusObserveConfig(
          {
            GLS_STATUS_OBSERVE_ENABLED: value,
            FOXPOST_STATUS_OBSERVE_ENABLED: value,
          },
          "gls",
        ).enabled,
        false,
        String(value),
      );
    }
    const env = { GLS_STATUS_OBSERVE_ENABLED: "true" };
    assert.equal(parcelStatusObserveConfig(env, "gls").enabled, true);
    assert.equal(parcelStatusObserveConfig(env, "foxpost").enabled, false);
    assert.equal(
      parcelStatusObserveConfig(
        { FOXPOST_STATUS_OBSERVE_ENABLED: "true" },
        "gls",
      ).enabled,
      false,
    );
  });

  it("defaults to six hours and a ten minute start-up delay, both bounded, the refusal naming the carrier", () => {
    const on = { GLS_STATUS_OBSERVE_ENABLED: "true" };
    const config = parcelStatusObserveConfig(on, "gls");
    assert.equal(config.intervalMs, 360 * 60_000);
    assert.equal(config.startupDelayMs, 10 * 60_000);
    for (const interval of ["14", "1441", "x", "1.5"])
      assert.throws(
        () =>
          parcelStatusObserveConfig(
            { ...on, PARCEL_STATUS_OBSERVE_INTERVAL_MINUTES: interval },
            "gls",
          ),
        /^Error: GLS_STATUS_OBSERVE_INTERVAL_INVALID$/,
        interval,
      );
    assert.throws(
      () =>
        parcelStatusObserveConfig(
          {
            FOXPOST_STATUS_OBSERVE_ENABLED: "true",
            PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES: "241",
          },
          "foxpost",
        ),
      /FOXPOST_STATUS_OBSERVE_STARTUP_DELAY_INVALID/,
    );
  });
});

describe("describeObservation", () => {
  it("is the counts and the observe-mode line: codes, short text where it repeats, parcels; no identifier", () => {
    const text = describeObservation(OBSERVATION);
    assert.match(
      text,
      /^GLS status observe: 50 settled parcels asked, 41 answered, 6 without events, failed: HTTP_500 \(3\)\./,
    );
    assert.match(
      text,
      /OBSERVE MODE: no order was moved, nothing was written\. Statuses seen: 05 "Kézbesítve" \(30\); 02 \(11\)\./,
    );
  });
});

describe("ParcelStatusObserveScheduler.runOnce", () => {
  const scheduler = (observe: ParcelStatusCodesService["observe"]) =>
    new ParcelStatusObserveScheduler({ observe } as never);

  it("asks for the carrier's newest fifty and returns the observe text", async () => {
    const calls: [string, number][] = [];
    const text = await scheduler(async (carrier, limit) => {
      calls.push([carrier, limit]);
      return OBSERVATION;
    }).runOnce("gls");
    assert.deepEqual(calls, [["gls", 50]]);
    assert.match(text, /OBSERVE MODE/);
  });

  it("a refusal or a failure is one line with its code, never the message", async () => {
    const stub = await scheduler(async () => {
      throw new ConflictException({
        code: "STUB_MODE",
        message: "A gls kapcsolat stub módban fut",
      });
    }).runOnce("gls");
    assert.equal(stub, "GLS status observe skipped: STUB_MODE");
    const other = await scheduler(async () => {
      throw new Error("connect ECONNREFUSED 10.0.0.1 password=hunter2");
    }).runOnce("foxpost");
    assert.equal(other, "Foxpost status observe skipped: OBSERVE_FAILED");
  });
});

describe("ParcelStatusObserveScheduler.observeStatus (the health endpoint's data)", () => {
  const scheduler = (observe: ParcelStatusCodesService["observe"]) =>
    new ParcelStatusObserveScheduler({ observe } as never);

  it("before any run both parts are null", () => {
    assert.deepEqual(scheduler(async () => OBSERVATION).observeStatus("gls"), {
      lastObserve: null,
      lastAttempt: null,
    });
  });

  it("a successful run leaves the codes as data: the counts, the (code, description, parcels) list and the failures by error code, per carrier", async () => {
    const s = scheduler(async () => OBSERVATION);
    await s.runOnce("gls");
    const gls = s.observeStatus("gls");
    assert.deepEqual(
      [
        gls.lastObserve?.mode,
        gls.lastObserve?.asked,
        gls.lastObserve?.answered,
        gls.lastObserve?.empty,
        gls.lastObserve?.failed,
        gls.lastObserve?.observed,
        gls.lastObserve?.deliveredCodes,
        gls.lastObserve?.deliveredParcels,
        gls.lastObserve?.noTimeParcels,
        gls.lastObserve?.afterDelivered,
        gls.lastAttempt?.outcome,
        gls.lastAttempt?.errorCode,
      ],
      [
        "live",
        50,
        41,
        6,
        [{ error: "HTTP_500", parcels: 3 }],
        [
          { code: "05", description: "Kézbesítve", parcels: 30 },
          { code: "02", description: "", parcels: 11 },
        ],
        ["05"],
        30,
        4,
        [{ code: "23", parcels: 2 }],
        "ok",
        null,
      ],
    );
    assert.deepEqual(s.observeStatus("foxpost"), {
      lastObserve: null,
      lastAttempt: null,
    });
  });

  it("a later failure is recorded as a CODE and does NOT wipe the last good report", async () => {
    let fail = false;
    const s = scheduler(async () => {
      if (fail)
        throw new Error("connect ECONNREFUSED 10.0.0.1 password=hunter2");
      return OBSERVATION;
    });
    await s.runOnce("gls");
    fail = true;
    await s.runOnce("gls");
    const status = s.observeStatus("gls");
    assert.equal(status.lastObserve?.observed.length, 2);
    assert.deepEqual(
      [status.lastAttempt?.outcome, status.lastAttempt?.errorCode],
      ["error", "OBSERVE_FAILED"],
    );
    assert.ok(!JSON.stringify(status).includes("hunter2"));
  });

  it("nothing but codes, counts and times leaves: no parcel number, name, address or message", async () => {
    const s = scheduler(async () => OBSERVATION);
    await s.runOnce("gls");
    const keys = (value: unknown): string[] =>
      value && typeof value === "object"
        ? Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)])
        : [];
    const all = keys(s.observeStatus("gls"));
    for (const forbidden of [
      "parcelNumber",
      "name",
      "address",
      "message",
      "orderId",
    ])
      assert.ok(!all.includes(forbidden), forbidden);
  });
});

describe("ParcelStatusObserveScheduler on the schedule", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

  it("runs on the carrier's own switch only: without it, nothing is asked of anyone", async () => {
    process.env.PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES = "0";
    const asked: string[] = [];
    const make = () =>
      new ParcelStatusObserveScheduler({
        observe: async (carrier: string) => {
          asked.push(carrier);
          return OBSERVATION;
        },
      } as never);

    delete process.env.GLS_STATUS_OBSERVE_ENABLED;
    delete process.env.FOXPOST_STATUS_OBSERVE_ENABLED;
    const off = make();
    off.onModuleInit();
    await tick();
    off.onModuleDestroy();
    assert.deepEqual(asked, []);

    process.env.FOXPOST_STATUS_OBSERVE_ENABLED = "true";
    const on = make();
    on.onModuleInit();
    await tick();
    on.onModuleDestroy();
    assert.deepEqual(asked, ["foxpost"]);
  });

  it("a bad setting stops the observer without taking the process down, and nothing is asked", async () => {
    process.env.PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES = "999";
    process.env.GLS_STATUS_OBSERVE_ENABLED = "true";
    const asked: string[] = [];
    const s = new ParcelStatusObserveScheduler({
      observe: async (carrier: string) => {
        asked.push(carrier);
        return OBSERVATION;
      },
    } as never);
    assert.doesNotThrow(() => s.onModuleInit());
    await tick();
    s.onModuleDestroy();
    assert.deepEqual(asked, []);
  });
});

describe("ParcelStatusObserveScheduler with both carriers on", () => {
  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  /** A service that refuses a second observation while one runs, as the real one does (`BUSY`). */
  const realisticService = (completed: string[], failFirst?: string) => {
    let running = false;
    let failed = false;
    return {
      observe: async (carrier: string) => {
        if (running)
          throw new ConflictException({ code: "BUSY", message: "fut" });
        running = true;
        try {
          await wait(40);
          if (carrier === failFirst && !failed) {
            failed = true;
            throw new ConflictException({ code: "BUSY", message: "fut" });
          }
          completed.push(carrier);
          return OBSERVATION;
        } finally {
          running = false;
        }
      },
    } as never;
  };

  it("PIROSIT: both carriers are observed on a shared start-up delay: the second waits its turn, it is not skipped as BUSY", async () => {
    process.env.PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES = "0";
    process.env.GLS_STATUS_OBSERVE_ENABLED = "true";
    process.env.FOXPOST_STATUS_OBSERVE_ENABLED = "true";
    const completed: string[] = [];
    const s = new ParcelStatusObserveScheduler(realisticService(completed));
    s.onModuleInit();
    await wait(250);
    s.onModuleDestroy();
    assert.deepEqual(completed, ["gls", "foxpost"]);
  });

  it("PIROSIT: a BUSY refusal is asked again soon, not after the whole interval", async () => {
    process.env.PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES = "0";
    process.env.FOXPOST_STATUS_OBSERVE_ENABLED = "true";
    delete process.env.GLS_STATUS_OBSERVE_ENABLED;
    const completed: string[] = [];
    const s = new ParcelStatusObserveScheduler(
      realisticService(completed, "foxpost"),
    );
    s.busyRetryMs = 20;
    s.onModuleInit();
    await wait(300);
    s.onModuleDestroy();
    assert.deepEqual(completed, ["foxpost"]);
  });
});

describe("ParcelStatusObserveScheduler against the real observer and factory", () => {
  const realService = () => {
    const service = new ParcelStatusCodesService();
    service.parcelNumbers = async () => [
      "5000000001",
      "5000000002",
      "5000000003",
    ];
    return service;
  };

  it("PIROSIT: under live-read only GetParcelStatuses leaves for the carrier, nothing that makes or cancels a parcel", async () => {
    process.env.GLS_API_MODE = "live-read";
    process.env.GLS_MYGLS_USERNAME = "user@example.test";
    process.env.GLS_MYGLS_PASSWORD = "not-a-real-password";
    process.env.GLS_MYGLS_CLIENT_NUMBER = "123456789";
    const urls: string[] = [];
    globalThis.fetch = (async (input: unknown) => {
      urls.push(String(input));
      return new Response(
        JSON.stringify({
          ParcelStatusList: [
            { StatusCode: "05", StatusDescription: "Kézbesítve" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const text = await new ParcelStatusObserveScheduler(realService()).runOnce(
      "gls",
    );

    assert.deepEqual(urls, [
      ...Array(3).fill(
        "https://api.mygls.hu/ParcelService.svc/json/GetParcelStatuses",
      ),
    ]);
    assert.match(text, /3 settled parcels asked, 3 answered/);
    assert.match(text, /Statuses seen: 05 "Kézbesítve" \(3\)/);
    assert.ok(!text.includes("5000000001"));
  });

  it("PIROSIT: in the stub mode nothing is called and no code is shown as if the carrier had answered", async () => {
    delete process.env.GLS_API_MODE;
    let called = 0;
    globalThis.fetch = (async () => {
      called += 1;
      return new Response("{}");
    }) as typeof fetch;
    const text = await new ParcelStatusObserveScheduler(realService()).runOnce(
      "gls",
    );
    assert.equal(called, 0);
    assert.equal(text, "GLS status observe skipped: STUB_MODE");
  });
});

/* MPL (card 0588e52b): its own observer switch; the GLS and Foxpost switches do not turn it on. */
describe("the MPL observer's switch", () => {
  it("only MPL_STATUS_OBSERVE_ENABLED", () => {
    assert.equal(
      parcelStatusObserveConfig(
        {
          GLS_STATUS_OBSERVE_ENABLED: "true",
          FOXPOST_STATUS_OBSERVE_ENABLED: "true",
        },
        "mpl",
      ).enabled,
      false,
    );
    assert.equal(
      parcelStatusObserveConfig({ MPL_STATUS_OBSERVE_ENABLED: "true" }, "mpl")
        .enabled,
      true,
    );
    assert.equal(
      parcelStatusObserveConfig({ MPL_STATUS_OBSERVE_ENABLED: "true" }, "gls")
        .enabled,
      false,
    );
  });
});
