import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";

import {
  CarrierError,
  type CarrierClient,
  type TrackingEvent,
} from "../../integrations/carriers/carrier.types.js";
import {
  observeDeliveredCodes,
  observeParcelStatusCodes,
} from "./parcel-status-codes.js";
import { ParcelStatusCodesService } from "./parcel-status-codes.service.js";

/*
  WHAT TURNS THIS RED (cards ef84489d, 17fe0cfd). A recipient's text that appears on one parcel shown (the sync's
  privacy rule must hold here too); a parcel counted twice; one parcel's failure stopping the others, or its message
  shown instead of a code; a parcel number in the answer; the observer running against the stub (its codes look like
  an answer); two runs at once; the limit not passed to the source.
*/
const event = (status: string, statusText = status): TrackingEvent => ({
  status,
  statusText,
  at: null,
});

describe("observeParcelStatusCodes", () => {
  it("counts codes per parcel, shows a description only where it repeats, and counts empty and failed answers", async () => {
    const answers: Record<string, TrackingEvent[] | Error> = {
      P1: [event("RECEIVE", "Átvette"), event("CREATE", "Létrehozva")],
      P2: [event("RECEIVE", "Átvette"), event("RECEIVE", "Átvette")],
      P3: [event("RECEIVE", "Átvette")],
      P4: [event("RECEIVE", "Kiss Anna vette át")],
      P5: [],
      P6: new CarrierError("TIMEOUT", "foxpost"),
      P7: new Error("connect ECONNREFUSED 10.0.0.1:443 for P7"),
    };
    const asked: string[] = [];
    const result = await observeParcelStatusCodes(
      "foxpost",
      "live",
      ["P1", "P2", " P2 ", "P3", "P4", "P5", "P6", "P7", ""],
      async (n) => {
        asked.push(n);
        const answer = answers[n] ?? [];
        if (answer instanceof Error) throw answer;
        return answer;
      },
    );
    assert.deepEqual(asked, ["P1", "P2", "P3", "P4", "P5", "P6", "P7"]);
    assert.deepEqual(result, {
      carrier: "foxpost",
      mode: "live",
      asked: 7,
      answered: 4,
      empty: 1,
      failed: [
        { error: "ERROR", parcels: 1 },
        { error: "TIMEOUT", parcels: 1 },
      ],
      observed: [
        { code: "RECEIVE", description: "Átvette", parcels: 3 },
        { code: "CREATE", description: "", parcels: 1 },
        { code: "RECEIVE", description: "", parcels: 1 },
      ],
      deliveredCodes: [],
      deliveredParcels: 0,
      noTimeParcels: 4,
      afterDelivered: [],
    });
    const shown = JSON.stringify(result);
    for (const secret of ["Kiss Anna", "P1", "ECONNREFUSED", "10.0.0.1"])
      assert.ok(!shown.includes(secret), secret);
  });
});

/*
  THE CODES AFTER A DELIVERY (task os-gls-zaras-legutobbi-esemeny, acrobot 70260). RED when: a code BEFORE the delivery is counted as after
  it; the carrier's list order is used although every event has a time; a parcel repeating a code counts it twice; a parcel without the
  delivered code adds anything; a text, parcel number or name leaves; the GLS default 05 is lost on an empty setting.
*/
describe("the codes after a delivery", () => {
  const at = (
    status: string,
    iso: string,
    statusText = status,
  ): TrackingEvent => ({
    status,
    statusText,
    at: new Date(iso),
  });

  it("counts, once per parcel, the codes after the first delivered event in time; code and count only", async () => {
    const answers: Record<string, TrackingEvent[]> = {
      R1: [
        at("23", "2026-12-03T08:00:00Z", "Visszaküldve Kiss Annának"),
        at("01", "2026-12-01T08:00:00Z"),
        at("05", "2026-12-02T08:00:00Z"),
        at("23", "2026-12-04T08:00:00Z", "Visszaküldve Kiss Annának"),
        at("55", "2026-12-05T08:00:00Z"),
      ],
      R2: [
        at("01", "2026-12-01T08:00:00Z"),
        at("05", "2026-12-02T08:00:00Z"),
        at("23", "2026-12-03T08:00:00Z"),
      ],
      R3: [at("01", "2026-12-01T08:00:00Z"), at("05", "2026-12-02T08:00:00Z")],
      R4: [at("01", "2026-12-01T08:00:00Z"), at("23", "2026-12-02T08:00:00Z")],
      // a delivery and a return, one time unparsable: counted apart, its codes not read as "after"
      R5: [
        at("05", "2026-12-02T08:00:00Z"),
        { status: "46", statusText: "46", at: new Date("not a date") },
      ],
    };
    const result = await observeParcelStatusCodes(
      "gls",
      "live-read",
      Object.keys(answers),
      async (n) => answers[n]!,
      new Set(["05"]),
    );
    assert.deepEqual(result.deliveredCodes, ["05"]);
    assert.equal(result.deliveredParcels, 3);
    assert.equal(result.noTimeParcels, 1);
    assert.deepEqual(result.afterDelivered, [
      { code: "23", parcels: 2 },
      { code: "55", parcels: 1 },
    ]);
    const shown = JSON.stringify(result.afterDelivered);
    for (const secret of ["Kiss", "R1", "Visszak"])
      assert.ok(!shown.includes(secret), secret);
  });

  it("the delivered codes it looks for: GLS 05 when unset or empty, Foxpost none, a setting replaces them", () => {
    assert.deepEqual([...observeDeliveredCodes({}, "gls")], ["05"]);
    assert.deepEqual(
      [...observeDeliveredCodes({ GLS_OBSERVE_DELIVERED_CODES: " " }, "gls")],
      ["05"],
    );
    assert.deepEqual(
      [
        ...observeDeliveredCodes(
          { GLS_OBSERVE_DELIVERED_CODES: "05, 54" },
          "gls",
        ),
      ],
      ["05", "54"],
    );
    assert.deepEqual([...observeDeliveredCodes({}, "foxpost")], []);
    assert.deepEqual(
      [
        ...observeDeliveredCodes(
          {
            FOXPOST_OBSERVE_DELIVERED_CODES: "RECEIVE",
            GLS_OBSERVE_DELIVERED_CODES: "99",
          },
          "foxpost",
        ),
      ],
      ["RECEIVE"],
    );
  });

  it("the service passes the environment's codes to the observation", async () => {
    const service = new ParcelStatusCodesService();
    service.parcelNumbers = async () => ["1"];
    service.clientFor = () =>
      ({
        carrier: "gls",
        tracking: async () => [
          at("05", "2026-12-02T08:00:00Z"),
          at("23", "2026-12-03T08:00:00Z"),
        ],
      }) as unknown as CarrierClient;
    const byDefault = await service.observe("gls", 5, {
      GLS_API_MODE: "live-read",
    });
    assert.deepEqual(byDefault.afterDelivered, [{ code: "23", parcels: 1 }]);
    const other = await service.observe("gls", 5, {
      GLS_API_MODE: "live-read",
      GLS_OBSERVE_DELIVERED_CODES: "23",
    });
    assert.deepEqual(other.afterDelivered, []);
    assert.equal(other.deliveredParcels, 1);
  });
});

describe("ParcelStatusCodesService", () => {
  const client = (events: TrackingEvent[]): CarrierClient =>
    ({
      carrier: "gls",
      tracking: async () => events,
    }) as unknown as CarrierClient;

  it("asks the source for the limit and tracks with the environment's mode", async () => {
    const service = new ParcelStatusCodesService();
    const limits: number[] = [];
    const modes: (string | undefined)[] = [];
    service.parcelNumbers = async (_carrier, limit) => {
      limits.push(limit);
      return ["1", "2", "3"];
    };
    service.clientFor = (_carrier, env) => {
      modes.push(env.GLS_API_MODE);
      return client([event("05", "Kézbesítve")]);
    };
    const result = await service.observe("gls", 7, { GLS_API_MODE: "live" });
    assert.deepEqual(limits, [7]);
    assert.deepEqual(modes, ["live"]);
    assert.equal(result.mode, "live");
    assert.deepEqual(result.observed, [
      { code: "05", description: "Kézbesítve", parcels: 3 },
    ]);
  });

  it("reports the setting's own word: live-read (tracking only) is not shown as live (acrobot 70256)", async () => {
    const readOnly = new ParcelStatusCodesService();
    readOnly.parcelNumbers = async () => ["1"];
    readOnly.clientFor = () => client([event("05", "Kézbesítve")]);
    assert.equal(
      (await readOnly.observe("gls", 5, { GLS_API_MODE: "live-read" })).mode,
      "live-read",
    );
    assert.equal(
      (await readOnly.observe("gls", 5, { GLS_API_MODE: "live" })).mode,
      "live",
    );
    assert.equal(
      (await readOnly.observe("gls", 5, { GLS_API_MODE: "test" })).mode,
      "test",
    );
    // the Foxpost setting is read from its own variable
    assert.equal(
      (
        await readOnly.observe("foxpost", 5, {
          FOXPOST_API_MODE: "live-read",
          GLS_API_MODE: "live",
        })
      ).mode,
      "live-read",
    );
  });

  it("refuses the stub: its codes look like an answer and are not one", async () => {
    const service = new ParcelStatusCodesService();
    let asked = false;
    service.parcelNumbers = async () => {
      asked = true;
      return ["1"];
    };
    for (const env of [
      {},
      { FOXPOST_API_MODE: "stub" },
      { FOXPOST_API_MODE: "élő" },
    ]) {
      await assert.rejects(
        service.observe("foxpost", 5, env),
        (error: unknown) =>
          error instanceof ConflictException &&
          (error.getResponse() as { code?: string }).code === "STUB_MODE",
      );
    }
    assert.equal(asked, false);
  });

  it("runs one observation at a time, and frees itself after a failure", async () => {
    const service = new ParcelStatusCodesService();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    service.parcelNumbers = async () => {
      await gate;
      return ["1"];
    };
    service.clientFor = () => client([event("05")]);
    const env = { GLS_API_MODE: "test" };
    const first = service.observe("gls", 1, env);
    await assert.rejects(
      service.observe("gls", 1, env),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code?: string }).code === "BUSY",
    );
    release();
    assert.equal((await first).asked, 1);
    service.parcelNumbers = async () => {
      throw new Error("db down");
    };
    await assert.rejects(service.observe("gls", 1, env), /db down/);
    service.parcelNumbers = async () => ["9"];
    assert.equal((await service.observe("gls", 1, env)).asked, 1);
  });
});

/*
  MPL (card 0588e52b). MI PIROSÍT: az MPL a GLS alapértelmezett "05"-jét vagy a GLS beállítását nézi kézbesítettnek; a megfigyelő az
  MPL-csomagot a GLS módjával (GLS_API_MODE) követi, vagy stub módban is a szállítót kérdezi.
*/
describe("the MPL observer", () => {
  it("delivered codes: none by default, its own setting, never the GLS ones", () => {
    assert.deepEqual([...observeDeliveredCodes({}, "mpl")], []);
    assert.deepEqual(
      [...observeDeliveredCodes({ GLS_OBSERVE_DELIVERED_CODES: "05" }, "mpl")],
      [],
    );
    assert.deepEqual(
      [
        ...observeDeliveredCodes(
          { MPL_OBSERVE_DELIVERED_CODES: "KEZB" },
          "mpl",
        ),
      ],
      ["KEZB"],
    );
  });

  it("tracks with MPL_API_MODE, and refuses the stub without asking", async () => {
    const service = new ParcelStatusCodesService();
    const asked: string[] = [];
    service.parcelNumbers = async () => ["JJH1"];
    service.clientFor = () => {
      asked.push("client");
      return {
        carrier: "mpl",
        tracking: async () => [event("KEZB", "Kézbesítve")],
      } as unknown as CarrierClient;
    };
    const result = await service.observe("mpl", 5, {
      MPL_API_MODE: "live-read",
      GLS_API_MODE: "stub",
    });
    assert.equal(result.mode, "live-read");
    await assert.rejects(
      service.observe("mpl", 5, { MPL_API_MODE: "stub", GLS_API_MODE: "live" }),
      /stub/,
    );
    assert.deepEqual(asked, ["client"]);
  });
});
