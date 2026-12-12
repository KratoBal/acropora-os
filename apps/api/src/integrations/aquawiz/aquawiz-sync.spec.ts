import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ConflictException, HttpException, Logger } from "@nestjs/common";

import { AquariumMeasurementsService } from "../../aquariums/aquarium-measurements.service.js";
import type { CreateAquariumMeasurementDto } from "../../aquariums/dto/aquarium-measurement.dto.js";
import { AquaWizClient, type AquaWizFetch } from "./aquawiz.client.js";
import {
  aquawizSyncIntervalMinutes,
  aquawizSyncSwitch,
  describeAquaWizSyncState,
} from "./aquawiz-sync.config.js";
import { AquaWizSyncController } from "./aquawiz-sync.controller.js";
import { AquaWizConnectionController } from "./aquawiz-connection.controller.js";
import { AquaWizSyncScheduler } from "./aquawiz-sync.scheduler.js";
import {
  REQUIRED_ANY_PERMISSIONS_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from "../../auth/decorators/require-permissions.decorator.js";
import {
  AQUAWIZ_KH_RANGE,
  AQUAWIZ_PH_RANGE,
  AquaWizSyncService,
} from "./aquawiz-sync.service.js";

/**
 * THE IMPORT ON A FAKE NETWORK AND A FAKE STORE. The real client runs against an injected `fetch`; the real measurement service runs
 * against a repository stand-in with the real duplicate rule (the unique `clientOperationId`) and a recorder in place of the push
 * sender. The global `fetch` is replaced for the whole file, so a run that reached the manufacturer is a red test.
 */

const USERNAME = "owner@example.invalid";
const PASSWORD = "p4ss-never-in-a-log-or-a-status";
const SERIAL = "KH0001-AB";
const AQUARIUM_ID = "aq-own-1";
// the real clock, once: the measurement service refuses a time in the future by the real clock, so a fixed date would drift into "future".
// The seconds and milliseconds are PINNED (:20.000), always in the past: a status carries NOW as an ISO string, and a free "…28.150Z" held the
// substring "8.1" of the secret-free check below (the "8.1" reading), so that test failed on about two runs in a hundred (CI, 2026-12-12).
const NOW = (() => {
  const at = new Date(Date.now() - 60_000);
  at.setUTCSeconds(20, 0);
  return at;
})();
const HOUR = 3_600_000;

interface Row {
  at: number;
  fields: Record<string, number>;
}

function history(...rows: Row[]) {
  return {
    results: rows.map((row) => [row.at, row.fields]),
  };
}

const good = (at: number): Row => ({
  at,
  fields: { field22: 7850, field27: 8100, field28: 8050 },
});

function network(
  script: Array<{ status: number; body?: unknown } | { throws: Error }>,
) {
  const urls: string[] = [];
  const bodies: Array<Record<string, unknown>> = [];
  let held: (() => void) | null = null;
  const fetchImpl: AquaWizFetch = async (input, init) => {
    urls.push(input);
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    const answer = script[urls.length - 1];
    if (!answer) return new Response("{}", { status: 500 });
    if ("throws" in answer) throw answer.throws;
    if (held) await new Promise<void>((resolve) => (held = resolve));
    return new Response(JSON.stringify(answer.body ?? {}), {
      status: answer.status,
    });
  };
  return { fetchImpl, urls, bodies };
}

const signInAnswer = {
  status: 200,
  body: { access_token: "tok-1", tokenExp: 3600, user: { devices: [SERIAL] } },
};

function connectionStub(
  behaviour: "ok" | "not-configured" | "missing-key" = "ok",
) {
  return {
    resolve: async () => {
      if (behaviour === "not-configured")
        throw new HttpException("AQUAWIZ_CONNECTION_NOT_CONFIGURED", 409);
      if (behaviour === "missing-key")
        throw new HttpException(
          "AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED",
          503,
        );
      return {
        username: USERNAME,
        password: PASSWORD,
        serialNumber: SERIAL,
        aquariumId: AQUARIUM_ID,
      };
    },
  };
}

interface Stored {
  aquariumId: string;
  input: CreateAquariumMeasurementDto;
  actor: string | null;
  origin: string | undefined;
}

/** The real duplicate rule in miniature: a second create with the same client operation id answers `created: false`. */
function fakeRepository(options: { failWith?: Error } = {}) {
  const stored: Stored[] = [];
  return {
    stored,
    create: async (
      aquariumId: string,
      input: CreateAquariumMeasurementDto,
      actor: string | null,
      origin?: string,
    ) => {
      if (options.failWith) throw options.failWith;
      const existing = stored.find(
        (row) =>
          row.aquariumId === aquariumId &&
          row.input.clientOperationId === input.clientOperationId,
      );
      if (existing)
        return { occasion: { id: input.measuredAt }, created: false };
      stored.push({ aquariumId, input, actor, origin });
      return { occasion: { id: input.measuredAt }, created: true };
    },
  };
}

function build(options: {
  script: Array<{ status: number; body?: unknown } | { throws: Error }>;
  connection?: ReturnType<typeof connectionStub>;
  repository?: ReturnType<typeof fakeRepository>;
}) {
  const net = network(options.script);
  const repository = options.repository ?? fakeRepository();
  const pushes: unknown[] = [];
  const measurements = new AquariumMeasurementsService(
    repository as never,
    {
      writable: async () => ({
        id: AQUARIUM_ID,
        name: "AQ own",
        maintainers: [{ userId: "maintainer-1" }],
      }),
    } as never,
    {
      notifyAquariumMeasurementRecorded: (call: unknown) => pushes.push(call),
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const sync = new AquaWizSyncService(
    (options.connection ?? connectionStub()) as never,
    measurements,
    () =>
      new AquaWizClient({ fetchImpl: net.fetchImpl, now: () => NOW.getTime() }),
  );
  return { sync, net, repository, pushes, measurements };
}

const lines: string[] = [];
const logger = {
  log: (message: unknown) => lines.push(String(message)),
  error: (message: unknown) => lines.push(String(message)),
  warn: (message: unknown) => lines.push(String(message)),
  debug: () => {},
  verbose: () => {},
  fatal: (message: unknown) => lines.push(String(message)),
};

let leaked = 0;
const realFetch = globalThis.fetch;

describe("AquaWiz sync", () => {
  beforeEach(() => {
    lines.length = 0;
    Logger.overrideLogger(logger as never);
    globalThis.fetch = (() => {
      leaked += 1;
      throw new Error("the real network was reached");
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    Logger.overrideLogger(false as never);
    assert.equal(leaked, 0, "no test may reach the global fetch");
  });

  it("writes ONE occasion with KH and pH, from one sign-in and one history request, with the key tied to the controller's time", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    const { sync, net, repository } = build({
      script: [signInAnswer, { status: 200, body: history(good(t)) }],
    });

    const run = await sync.runOnce(NOW);

    assert.equal(run.outcome, "WRITTEN");
    assert.equal(run.code, null);
    assert.equal(run.measuredAt, new Date(t).toISOString());
    assert.equal(net.urls.length, 2);
    assert.match(net.urls[0]!, /\/api\/v1\/KH\/auth$/);
    assert.match(net.urls[1]!, /\/api\/v1\/query\/device\/KH0001-AB\/graphs$/);
    assert.equal(repository.stored.length, 1);
    const [row] = repository.stored;
    assert.equal(row!.aquariumId, AQUARIUM_ID);
    assert.equal(row!.actor, null, "no colleague behind an unattended import");
    assert.equal(
      row!.origin,
      "IMPORTED",
      "the domain event must be the imported one, not the recorded one the dashboard lists",
    );
    assert.deepEqual(row!.input, {
      clientOperationId: `aquawiz:${SERIAL}:${t}`,
      measuredAt: new Date(t).toISOString(),
      source: "AQUAWIZ",
      values: [
        { parameterCode: "KH", value: 7.85 },
        { parameterCode: "PH", value: 8.1 },
      ],
    });
  });

  it("sends NO notification, and the manual save in the same file still does (positive control)", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    const { sync, pushes, measurements } = build({
      script: [signInAnswer, { status: 200, body: history(good(t)) }],
    });

    await sync.runOnce(NOW);
    assert.equal(
      pushes.length,
      0,
      "the import must not notify the maintainers",
    );

    await measurements.create(
      AQUARIUM_ID,
      { values: [{ parameterCode: "PH", value: 7.2 }] },
      "actor-1",
      { id: "actor-1" } as never,
    );
    assert.equal(
      pushes.length,
      1,
      "the recorder is wired: a manual save notifies",
    );
  });

  it("the same reading twice leaves ONE row: the second run finds it already there", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    const repository = fakeRepository();
    const first = build({
      script: [signInAnswer, { status: 200, body: history(good(t)) }],
      repository,
    });
    const second = build({
      script: [signInAnswer, { status: 200, body: history(good(t)) }],
      repository,
    });

    assert.equal((await first.sync.runOnce(NOW)).outcome, "WRITTEN");
    assert.equal((await second.sync.runOnce(NOW)).outcome, "ALREADY_PRESENT");
    assert.equal(repository.stored.length, 1);
  });

  it("a second run while one is in flight is skipped, and does not overwrite the last real run", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const net = network([
      signInAnswer,
      { status: 200, body: history(good(t)) },
    ]);
    const slowFetch: AquaWizFetch = async (input, init) => {
      await gate;
      return net.fetchImpl(input, init);
    };
    const repository = fakeRepository();
    const sync = new AquaWizSyncService(
      connectionStub() as never,
      new AquariumMeasurementsService(
        repository as never,
        {} as never,
        { notifyAquariumMeasurementRecorded: () => {} } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
      () =>
        new AquaWizClient({ fetchImpl: slowFetch, now: () => NOW.getTime() }),
    );

    const firstRun = sync.runOnce(NOW);
    const skipped = await sync.runOnce(NOW);
    assert.equal(skipped.outcome, "SKIPPED_RUNNING");
    assert.equal(
      sync.status().lastRun,
      null,
      "a skipped run is not a real run",
    );
    release();
    assert.equal((await firstRun).outcome, "WRITTEN");
    assert.equal(sync.status().lastRun!.outcome, "WRITTEN");
    assert.equal(repository.stored.length, 1);
  });

  it("writes NOTHING when the history request fails, and the problem counter counts and then resets", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    const repository = fakeRepository();
    const failing = build({
      script: [signInAnswer, { status: 500 }],
      repository,
    });

    const failed = await failing.sync.runOnce(NOW);

    assert.equal(failed.outcome, "FAILED");
    assert.equal(failed.code, "HTTP_5XX");
    assert.equal(failed.consecutiveProblems, 1);
    assert.equal(repository.stored.length, 0);
    assert.equal((await failing.sync.runOnce(NOW)).consecutiveProblems, 2);

    // the same service object recovers: build a script for the next two runs
    const net = network([
      signInAnswer,
      { status: 200, body: history(good(t)) },
    ]);
    const sync = new AquaWizSyncService(
      connectionStub() as never,
      failing.measurements,
      () =>
        new AquaWizClient({
          fetchImpl: net.fetchImpl,
          now: () => NOW.getTime(),
        }),
    );
    assert.equal((await sync.runOnce(NOW)).consecutiveProblems, 0);
    assert.equal(repository.stored.length, 1);
  });

  it("an unreadable answer and a refused sign-in write nothing and carry a client code", async () => {
    const cases: Array<
      [Array<{ status: number; body?: unknown } | { throws: Error }>, string]
    > = [
      [[{ status: 401 }], "LOGIN_FAILED"],
      [
        [signInAnswer, { status: 200, body: { nothing: true } }],
        "RESPONSE_INVALID",
      ],
      [[{ throws: new Error(`ECONNREFUSED ${PASSWORD}`) }], "NETWORK_FAILED"],
    ];
    for (const [script, code] of cases) {
      const { sync, repository } = build({ script });
      const run = await sync.runOnce(NOW);
      assert.equal(run.outcome, "FAILED", code);
      assert.equal(run.code, code);
      assert.equal(repository.stored.length, 0);
    }
  });

  it("takes the newest row where KH and pH are BOTH present, and never mixes two instants", async () => {
    const t1 = NOW.getTime() - 3 * HOUR;
    const t2 = NOW.getTime() - 2 * HOUR;
    const t3 = NOW.getTime() - 1 * HOUR;
    const { sync, repository } = build({
      script: [
        signInAnswer,
        {
          status: 200,
          body: history(
            good(t1),
            { at: t2, fields: { field22: 7000, field27: 8000 } },
            { at: t3, fields: { field22: 7900 } }, // KH only at the newest instant
          ),
        },
      ],
    });

    const run = await sync.runOnce(NOW);

    assert.equal(run.outcome, "WRITTEN");
    assert.equal(run.measuredAt, new Date(t2).toISOString());
    assert.deepEqual(repository.stored[0]!.input.values, [
      { parameterCode: "KH", value: 7 },
      { parameterCode: "PH", value: 8 },
    ]);
  });

  it("KH at one instant and pH at another is NO_COMPLETE_READING: no row", async () => {
    const t1 = NOW.getTime() - 2 * HOUR;
    const t2 = NOW.getTime() - 1 * HOUR;
    const { sync, repository } = build({
      script: [
        signInAnswer,
        {
          status: 200,
          body: history(
            { at: t1, fields: { field22: 7800 } },
            { at: t2, fields: { field27: 8100 } },
          ),
        },
      ],
    });

    const run = await sync.runOnce(NOW);

    assert.equal(run.outcome, "NO_COMPLETE_READING");
    assert.equal(repository.stored.length, 0);
  });

  it("refuses a value outside the plausible window, and accepts the edges", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    const refused: Array<[Record<string, number>, string]> = [
      [{ field22: 7850, field27: 6400 }, "PH_OUT_OF_RANGE"],
      [{ field22: 7850, field27: 9600 }, "PH_OUT_OF_RANGE"],
      [{ field22: 1900, field27: 8100 }, "KH_OUT_OF_RANGE"],
      [{ field22: 20100, field27: 8100 }, "KH_OUT_OF_RANGE"],
      // a pH in the thousands (the field layout is unconfirmed) is far outside, never rescaled
      [{ field22: 7850, field27: 81_000_000 }, "PH_OUT_OF_RANGE"],
    ];
    for (const [fields, code] of refused) {
      const { sync, repository } = build({
        script: [
          signInAnswer,
          { status: 200, body: history({ at: t, fields }) },
        ],
      });
      const run = await sync.runOnce(NOW);
      assert.equal(run.outcome, "VALUE_IMPLAUSIBLE", JSON.stringify(fields));
      assert.equal(run.code, code);
      assert.equal(repository.stored.length, 0);
    }
    for (const fields of [
      { field22: 2000, field27: 6500 },
      { field22: 20000, field27: 9500 },
    ]) {
      const { sync, repository } = build({
        script: [
          signInAnswer,
          { status: 200, body: history({ at: t, fields }) },
        ],
      });
      assert.equal((await sync.runOnce(NOW)).outcome, "WRITTEN");
      assert.equal(repository.stored.length, 1);
    }
    assert.deepEqual(AQUAWIZ_PH_RANGE, { min: 6.5, max: 9.5 });
    assert.deepEqual(AQUAWIZ_KH_RANGE, { min: 2, max: 20 });
  });

  it("a reading older than a day is STALE_READING (an offline controller is not the news); 23 hours is fine", async () => {
    const stale = build({
      script: [
        signInAnswer,
        { status: 200, body: history(good(NOW.getTime() - 25 * HOUR)) },
      ],
    });
    const fresh = build({
      script: [
        signInAnswer,
        { status: 200, body: history(good(NOW.getTime() - 23 * HOUR)) },
      ],
    });

    assert.equal((await stale.sync.runOnce(NOW)).outcome, "STALE_READING");
    assert.equal(stale.repository.stored.length, 0);
    assert.equal((await fresh.sync.runOnce(NOW)).outcome, "WRITTEN");
  });

  it("an unconfigured connection is NOT_CONFIGURED and never touches the network; a missing key is a FAILED code", async () => {
    const unconfigured = build({
      script: [],
      connection: connectionStub("not-configured"),
    });
    const run = await unconfigured.sync.runOnce(NOW);
    assert.equal(run.outcome, "NOT_CONFIGURED");
    assert.equal(run.code, "AQUAWIZ_CONNECTION_NOT_CONFIGURED");
    assert.equal(unconfigured.net.urls.length, 0);

    const noKey = build({
      script: [],
      connection: connectionStub("missing-key"),
    });
    const failed = await noKey.sync.runOnce(NOW);
    assert.equal(failed.outcome, "FAILED");
    assert.equal(failed.code, "AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED");
    assert.equal(noKey.net.urls.length, 0);
  });

  it("a write error is a closed code: a database message that quotes a value never reaches the status or the log", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    const quoting = build({
      script: [signInAnswer, { status: 200, body: history(good(t)) }],
      repository: fakeRepository({
        failWith: new Error(`insert failed for ${PASSWORD} ${USERNAME} 7.85`),
      }),
    });
    const conflict = build({
      script: [signInAnswer, { status: 200, body: history(good(t)) }],
      repository: fakeRepository({
        failWith: new ConflictException("duplicate occasion text"),
      }),
    });

    const run = await quoting.sync.runOnce(NOW);
    const conflicted = await conflict.sync.runOnce(NOW);

    assert.equal(run.outcome, "FAILED");
    assert.equal(run.code, "SYNC_FAILED");
    assert.equal(conflicted.code, "OCCASION_CONFLICT");
    assert.ok(!JSON.stringify([run, lines]).includes("insert failed"));
  });

  it("a conflict from a lost race is retried once and settles as ALREADY_PRESENT; a conflict that stays is OCCASION_CONFLICT", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    let calls = 0;
    const racing = fakeRepository();
    const original = racing.create;
    racing.create = async (...args: Parameters<typeof original>) => {
      calls += 1;
      if (calls === 1) throw new ConflictException("lost the race");
      return { occasion: { id: args[1].measuredAt }, created: false };
    };
    const settled = build({
      script: [signInAnswer, { status: 200, body: history(good(t)) }],
      repository: racing,
    });
    const persistent = build({
      script: [signInAnswer, { status: 200, body: history(good(t)) }],
      repository: fakeRepository({
        failWith: new ConflictException("same instant"),
      }),
    });

    assert.equal((await settled.sync.runOnce(NOW)).outcome, "ALREADY_PRESENT");
    assert.equal(calls, 2);
    const stuck = await persistent.sync.runOnce(NOW);
    assert.equal(stuck.outcome, "FAILED");
    assert.equal(stuck.code, "OCCASION_CONFLICT");
  });

  it("neither the status nor the log carries the user name, the password, a token, the serial number or a measured value, on any outcome", async () => {
    const t = NOW.getTime() - 30 * 60_000;
    const scenarios = [
      build({
        script: [signInAnswer, { status: 200, body: history(good(t)) }],
      }),
      build({ script: [{ status: 401 }] }),
      build({ script: [signInAnswer, { status: 500 }] }),
      build({
        script: [
          signInAnswer,
          {
            status: 200,
            body: history({ at: t, fields: { field22: 7850, field27: 6000 } }),
          },
        ],
      }),
      build({
        script: [
          { throws: new Error(`getaddrinfo ${PASSWORD} ${USERNAME} tok-1`) },
        ],
      }),
    ];
    const runs = [];
    for (const scenario of scenarios)
      runs.push(await scenario.sync.runOnce(NOW));

    const text = JSON.stringify(runs) + lines.join("\n");
    assert.ok(lines.length >= 5, "positive control: the runs did log");
    for (const secret of [
      USERNAME,
      PASSWORD,
      "tok-1",
      SERIAL,
      "7.85",
      "8.1",
      "6.0",
      "aquawiz.net",
    ])
      assert.ok(!text.includes(secret), `the status or log holds "${secret}"`);
  });

  describe("the status a monitor reads", () => {
    it("lastSuccessAt moves only on a run that wrote or found a row, and survives later failures", async () => {
      const t = NOW.getTime() - 30 * 60_000;
      const repository = fakeRepository();
      const ok = build({
        script: [signInAnswer, { status: 200, body: history(good(t)) }],
        repository,
      });
      assert.equal(ok.sync.status().lastSuccessAt, null, "nothing has run yet");

      const written = await ok.sync.runOnce(NOW);
      assert.equal(ok.sync.status().lastSuccessAt, written.at);

      // a failed run afterwards: the last success stays where it was, the last run is the failure
      const later = new Date(NOW.getTime() + HOUR);
      const failing = new AquaWizSyncService(
        connectionStub() as never,
        ok.measurements,
        () =>
          new AquaWizClient({
            fetchImpl: network([{ status: 401 }]).fetchImpl,
            now: () => later.getTime(),
          }),
      );
      const failed = await failing.runOnce(later);
      assert.equal(failed.outcome, "FAILED");
      assert.equal(
        failing.status().lastSuccessAt,
        null,
        "this service object has no success of its own",
      );

      const second = build({
        script: [
          signInAnswer,
          { status: 200, body: history(good(t)) },
          signInAnswer,
          { status: 500 },
        ],
        repository,
      });
      const first = await second.sync.runOnce(NOW);
      assert.equal(first.outcome, "ALREADY_PRESENT");
      assert.equal(
        second.sync.status().lastSuccessAt,
        first.at,
        "already-present counts as a success",
      );
      await second.sync.runOnce(later);
      assert.equal(second.sync.status().lastRun!.outcome, "FAILED");
      assert.equal(second.sync.status().lastSuccessAt, first.at);
    });

    it("counts the readings the plausibility window refused since the start, and nothing else", async () => {
      const t = NOW.getTime() - 30 * 60_000;
      const refused = { at: t, fields: { field22: 7850, field27: 6000 } };
      const stale = good(NOW.getTime() - 25 * HOUR);
      const net = network([
        signInAnswer,
        { status: 200, body: history(refused) },
        signInAnswer,
        { status: 200, body: history(refused) },
        signInAnswer,
        { status: 200, body: history(stale) },
        signInAnswer,
        { status: 500 },
        signInAnswer,
        { status: 200, body: history(good(t)) },
      ]);
      const sync = new AquaWizSyncService(
        connectionStub() as never,
        new AquariumMeasurementsService(
          fakeRepository() as never,
          {} as never,
          { notifyAquariumMeasurementRecorded: () => {} } as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
        ),
        () =>
          new AquaWizClient({
            fetchImpl: net.fetchImpl,
            now: () => NOW.getTime(),
          }),
      );

      assert.equal(sync.status().implausibleReadings, 0);
      await sync.runOnce(NOW);
      await sync.runOnce(NOW);
      assert.equal(sync.status().implausibleReadings, 2);
      await sync.runOnce(NOW); // stale: not implausible
      await sync.runOnce(NOW); // failed: not implausible
      await sync.runOnce(NOW); // written
      assert.equal(sync.status().implausibleReadings, 2);
      assert.ok(Date.parse(sync.status().startedAt) <= Date.now());
    });

    it("the status may be read with the settings right OR the aquarium view right, and the account stays settings.manage only", () => {
      const anyOf = Reflect.getMetadata(
        REQUIRED_ANY_PERMISSIONS_KEY,
        AquaWizSyncController.prototype.status,
      );
      assert.deepEqual([...anyOf].sort(), [
        "aquariums.view",
        "settings.manage",
      ]);
      // the sync route carries no all-of requirement that would make the second right pointless
      assert.equal(
        Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, AquaWizSyncController),
        undefined,
      );
      assert.equal(
        Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          AquaWizSyncController.prototype.status,
        ),
        undefined,
      );
      // the target picker is on the account controller: the settings right only, no aquarium view right needed or accepted instead
      assert.equal(
        Reflect.getMetadata(
          REQUIRED_ANY_PERMISSIONS_KEY,
          AquaWizConnectionController.prototype.targetAquariums,
        ),
        undefined,
      );
      // positive control: the account controller still demands the settings right as a class-level requirement
      assert.deepEqual(
        Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          AquaWizConnectionController,
        ),
        ["settings.manage"],
      );
    });
  });

  describe("settings", () => {
    it("the switch: absent is off, true is on, false is off, anything else is off AND reported as unrecognised", () => {
      assert.deepEqual(aquawizSyncSwitch(undefined), {
        on: false,
        reason: "NOT_SET",
      });
      assert.deepEqual(aquawizSyncSwitch("  "), {
        on: false,
        reason: "NOT_SET",
      });
      assert.deepEqual(aquawizSyncSwitch(" TRUE "), { on: true });
      assert.deepEqual(aquawizSyncSwitch("false"), {
        on: false,
        reason: "OFF",
      });
      for (const raw of ["1", "yes", "on", "tru"])
        assert.deepEqual(aquawizSyncSwitch(raw), {
          on: false,
          reason: "UNRECOGNISED",
        });
    });

    it("the interval is 60 by default and only 15..1440 whole minutes are taken", () => {
      assert.equal(aquawizSyncIntervalMinutes({}), 60);
      assert.equal(
        aquawizSyncIntervalMinutes({ AQUAWIZ_SYNC_INTERVAL_MINUTES: "15" }),
        15,
      );
      assert.equal(
        aquawizSyncIntervalMinutes({ AQUAWIZ_SYNC_INTERVAL_MINUTES: "1440" }),
        1440,
      );
      for (const raw of ["14", "1441", "1.5", "x", "-60", "0"])
        assert.equal(
          aquawizSyncIntervalMinutes({ AQUAWIZ_SYNC_INTERVAL_MINUTES: raw }),
          60,
          raw,
        );
    });

    it("one sentence describes the state, with the reason when off", () => {
      assert.match(
        describeAquaWizSyncState({ on: false, reason: "NOT_SET" }, 60),
        /disabled .*not set/,
      );
      assert.match(
        describeAquaWizSyncState({ on: false, reason: "UNRECOGNISED" }, 60),
        /neither true nor false/,
      );
      assert.match(
        describeAquaWizSyncState({ on: true }, 30),
        /enabled \(30 min\)/,
      );
    });
  });

  describe("scheduler", () => {
    const saved = process.env.AQUAWIZ_SYNC_ENABLED;
    afterEach(() => {
      if (saved === undefined) delete process.env.AQUAWIZ_SYNC_ENABLED;
      else process.env.AQUAWIZ_SYNC_ENABLED = saved;
    });

    it("is OFF by default: no timer is set, nothing runs, and the start-up line says why", () => {
      delete process.env.AQUAWIZ_SYNC_ENABLED;
      let runs = 0;
      const scheduler = new AquaWizSyncScheduler({
        runOnce: async () => (runs += 1),
      } as never);

      scheduler.onModuleInit();

      assert.equal((scheduler as unknown as { timer: unknown }).timer, null);
      assert.equal(runs, 0);
      assert.ok(
        lines.some((line) => /AquaWiz sync disabled .*not set/.test(line)),
      );
    });

    it("an unrecognised value stays off and says so", () => {
      process.env.AQUAWIZ_SYNC_ENABLED = "yes";
      const scheduler = new AquaWizSyncScheduler({
        runOnce: async () => {},
      } as never);

      scheduler.onModuleInit();

      assert.equal((scheduler as unknown as { timer: unknown }).timer, null);
      assert.ok(lines.some((line) => /neither true nor false/.test(line)));
    });

    it("when on, a timer is set (and cleared again on shutdown), still without running anything yet", () => {
      process.env.AQUAWIZ_SYNC_ENABLED = "true";
      let runs = 0;
      const scheduler = new AquaWizSyncScheduler({
        runOnce: async () => (runs += 1),
      } as never);

      scheduler.onModuleInit();
      assert.notEqual((scheduler as unknown as { timer: unknown }).timer, null);
      assert.equal(runs, 0, "the first run waits for the start-up delay");
      scheduler.onModuleDestroy();

      assert.equal((scheduler as unknown as { timer: unknown }).timer, null);
    });
  });
});
