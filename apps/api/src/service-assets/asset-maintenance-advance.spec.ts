import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  advanceAssetMaintenance,
  assetMaintenanceAdvance,
  assetNextServiceAtOnUpdate,
  type AssetMaintenanceState,
} from "./asset-maintenance-advance.js";

const NOW = new Date("2026-12-01T08:00:00.000Z");
const SIGNED = new Date("2026-11-30T10:00:00.000Z");

const state = (
  overrides: Partial<AssetMaintenanceState> = {},
): AssetMaintenanceState => ({
  preventiveIntervalMonths: null,
  generalIntervalMonths: null,
  preventiveLastDoneAt: null,
  generalLastDoneAt: null,
  lastServicedAt: null,
  serviceIntervalDays: null,
  ...overrides,
});

describe("assetMaintenanceAdvance: az aláírt lap léptet", () => {
  it("a megelőző aláírás a megelőző fajta utolsó elvégzését és az esedékességet viszi előre", () => {
    const data = assetMaintenanceAdvance(
      state({
        preventiveIntervalMonths: 1,
        generalIntervalMonths: 12,
        generalLastDoneAt: new Date("2026-06-01T00:00:00.000Z"),
      }),
      "PREVENTIVE",
      SIGNED,
      NOW,
    );
    assert.deepEqual(data, {
      preventiveLastDoneAt: SIGNED,
      lastServicedAt: SIGNED,
      // megelőző: 2026-12-30, általános: 2027-06-01: a korábbi
      nextServiceAt: new Date("2026-12-30T10:00:00.000Z"),
    });
  });

  it("az általános aláírás csak az általános fajtát írja, a megelőző időpontja marad", () => {
    const earlier = new Date("2026-11-01T00:00:00.000Z");
    const data = assetMaintenanceAdvance(
      state({
        preventiveIntervalMonths: 1,
        generalIntervalMonths: 12,
        preventiveLastDoneAt: earlier,
      }),
      "GENERAL",
      SIGNED,
      NOW,
    );
    assert.equal(data?.generalLastDoneAt, SIGNED);
    assert.equal("preventiveLastDoneAt" in (data ?? {}), false);
    // a megelőző 2026-12-01 esedékes, az általános 2027-11-30: a legkorábbi marad a megelőzőé
    assert.deepEqual(data?.nextServiceAt, new Date("2026-12-01T00:00:00.000Z"));
  });

  it("csak előre mozdul: egy régebbi aláírás nem húzza vissza az elvégzést", () => {
    const newer = new Date("2026-11-30T12:00:00.000Z");
    const older = new Date("2026-11-01T00:00:00.000Z");
    assert.equal(
      assetMaintenanceAdvance(
        state({
          preventiveIntervalMonths: 1,
          preventiveLastDoneAt: newer,
          lastServicedAt: newer,
        }),
        "PREVENTIVE",
        older,
        NOW,
      ),
      null,
    );
  });

  it("a ki nem kapcsolt fajtára is rögzíti az elvégzést, de esedékességet nem hoz létre", () => {
    const data = assetMaintenanceAdvance(state(), "GENERAL", SIGNED, NOW);
    assert.deepEqual(data, {
      generalLastDoneAt: SIGNED,
      lastServicedAt: SIGNED,
    });
  });

  it("fajta nélküli eszközön a régi napos szabály követi az aláírást", () => {
    const data = assetMaintenanceAdvance(
      state({ serviceIntervalDays: 90 }),
      "PREVENTIVE",
      SIGNED,
      NOW,
    );
    assert.deepEqual(data?.nextServiceAt, new Date("2027-02-28T10:00:00.000Z"));
  });

  it("ha a másik fajta még nem volt elvégezve, az azonnali esedékesség nyer", () => {
    const data = assetMaintenanceAdvance(
      state({ preventiveIntervalMonths: 1, generalIntervalMonths: 12 }),
      "PREVENTIVE",
      SIGNED,
      NOW,
    );
    assert.deepEqual(data?.nextServiceAt, NOW);
  });
});

/** A tranzakció hamis kliense: csak azt rögzíti, ami a lépésnek kell. */
function fakeTransaction(options: {
  job: { id: string; maintenanceKind: "PREVENTIVE" | "GENERAL" } | null;
  /** Több fajtás lap egyszerre (a közvetlen jegy és a kapcsolt lap): a `jobIds` sorrendje dönt. */
  jobs?: Array<{ id: string; maintenanceKind: "PREVENTIVE" | "GENERAL" }>;
  worksheetAssetIds: string[];
  jobAssetIds: string[];
  assets: Array<AssetMaintenanceState & { id: string }>;
}) {
  const updates: Array<{ id: string; data: unknown }> = [];
  const lockArgs: unknown[][] = [];
  let jobWhere: unknown = null;
  const calls: string[] = [];
  const transaction = {
    $queryRaw: async (...args: unknown[]) => {
      calls.push("lock");
      lockArgs.push(args);
      return [];
    },
    serviceJob: {
      findMany: async (args: { where: unknown }) => {
        calls.push("read-kind");
        jobWhere = args.where;
        return options.jobs ?? (options.job ? [options.job] : []);
      },
    },
    worksheetAsset: {
      findMany: async () =>
        options.worksheetAssetIds.map((assetId) => ({ assetId })),
    },
    serviceJobAsset: {
      findMany: async () => options.jobAssetIds.map((assetId) => ({ assetId })),
    },
    asset: {
      findMany: async (args: { where: { id: { in: string[] } } }) =>
        options.assets.filter((asset) => args.where.id.in.includes(asset.id)),
      update: async (args: { where: { id: string }; data: unknown }) => {
        updates.push({ id: args.where.id, data: args.data });
      },
    },
  };
  return { transaction, updates, calls, lockArgs, jobWhere: () => jobWhere };
}

const asset = (id: string, extra: Partial<AssetMaintenanceState> = {}) => ({
  id,
  ...state({ preventiveIntervalMonths: 1, ...extra }),
});

describe("advanceAssetMaintenance: melyik lap, melyik eszköz", () => {
  it("a munkalap saját eszközeit lépteti, nem a lap összes eszközét", async () => {
    const fake = fakeTransaction({
      job: { id: "job-1", maintenanceKind: "PREVENTIVE" },
      worksheetAssetIds: ["a1"],
      jobAssetIds: ["a1", "a2"],
      assets: [asset("a1"), asset("a2")],
    });
    const result = await advanceAssetMaintenance(fake.transaction as never, {
      worksheetId: "ws-1",
      jobIds: ["job-1"],
      signedAt: SIGNED,
    });
    assert.deepEqual(result?.assetIds, ["a1"]);
    assert.deepEqual(
      fake.updates.map((update) => update.id),
      ["a1"],
    );
  });

  it("ha a munkalapnak nincs saját eszköze, a lap eszközeit lépteti", async () => {
    const fake = fakeTransaction({
      job: { id: "job-1", maintenanceKind: "PREVENTIVE" },
      worksheetAssetIds: [],
      jobAssetIds: ["a1", "a2"],
      assets: [asset("a1"), asset("a2")],
    });
    await advanceAssetMaintenance(fake.transaction as never, {
      worksheetId: "ws-1",
      jobIds: ["job-1"],
      signedAt: SIGNED,
    });
    assert.deepEqual(
      fake.updates.map((update) => update.id),
      ["a1", "a2"],
    );
  });

  it("fajta nélküli vagy nem karbantartási laphoz nem lép semmit", async () => {
    const fake = fakeTransaction({
      job: null,
      worksheetAssetIds: ["a1"],
      jobAssetIds: [],
      assets: [asset("a1")],
    });
    const result = await advanceAssetMaintenance(fake.transaction as never, {
      worksheetId: "ws-1",
      jobIds: ["job-1"],
      signedAt: SIGNED,
    });
    assert.equal(result, null);
    assert.deepEqual(fake.updates, []);
    // a keresés maga zárja ki a fajta nélküli és a nem karbantartási lapot
    assert.deepEqual(fake.jobWhere(), {
      id: { in: ["job-1"] },
      kind: "MAINTENANCE",
      maintenanceKind: { not: null },
    });
  });

  it("ha a közvetlen jegy és a kapcsolt lap is fajtás, a jobIds sorrendje dönt: a közvetlen jegy elöl", async () => {
    const jobs = [
      { id: "linked", maintenanceKind: "GENERAL" as const },
      { id: "direct", maintenanceKind: "PREVENTIVE" as const },
    ];
    const fake = fakeTransaction({
      job: null,
      jobs,
      worksheetAssetIds: ["a1"],
      jobAssetIds: [],
      assets: [asset("a1", { generalIntervalMonths: 12 })],
    });
    const result = await advanceAssetMaintenance(fake.transaction as never, {
      worksheetId: "ws-1",
      jobIds: ["direct", "linked"],
      signedAt: SIGNED,
    });
    assert.equal(result?.jobId, "direct");
    // a megelőző lap fajtája írt, nem az általános
    const written = fake.updates[0]?.data as Record<string, unknown>;
    assert.ok("preventiveLastDoneAt" in written);
    assert.equal("generalLastDoneAt" in written, false);
  });

  /*
    A LAP SORÁNAK ZÁRJA AZ ALÁÍRÁS LÉPTETÉSEKOR (barracuda, #3086; acrobot 64045): a fajta átállítása ugyanezt a sort zárolja, tehát a léptetés a fajtát csak a zár UTÁN olvashatja.
    MI PIROSÍT: ha a zár elmarad; ha a fajta olvasása megelőzi a zárat; ha a zár nem a megadott lapok azonosítóira szól.
  */
  it("a lap sorát zárolja, mielőtt a fajtát olvasná, azonosító szerinti sorrendben", async () => {
    const fake = fakeTransaction({
      job: { id: "b-job", maintenanceKind: "PREVENTIVE" },
      worksheetAssetIds: ["a1"],
      jobAssetIds: [],
      assets: [asset("a1")],
    });
    await advanceAssetMaintenance(fake.transaction as never, {
      worksheetId: "ws-1",
      jobIds: ["b-job", "a-job"],
      signedAt: SIGNED,
    });
    assert.deepEqual(fake.calls.slice(0, 2), ["lock", "read-kind"]);
    // az azonosítók rendezve mennek a zárba (két lap egyszerre sem akadhat össze)
    const joined = (fake.lockArgs[0] ?? [])[1] as { values: unknown[] };
    assert.deepEqual(joined.values, ["a-job", "b-job"]);
  });

  it("jegy nélküli munkalapnál nem is keres", async () => {
    const fake = fakeTransaction({
      job: { id: "job-1", maintenanceKind: "PREVENTIVE" },
      worksheetAssetIds: ["a1"],
      jobAssetIds: [],
      assets: [asset("a1")],
    });
    const result = await advanceAssetMaintenance(fake.transaction as never, {
      worksheetId: "ws-1",
      jobIds: [],
      signedAt: SIGNED,
    });
    assert.equal(result, null);
    assert.deepEqual(fake.updates, []);
  });
});

describe("assetNextServiceAtOnUpdate: a szerkesztés esedékessége", () => {
  const off = { intervalMonths: null, lastDoneAt: null } as const;
  const base = {
    cadences: [off, off] as const,
    kindsTouched: false,
    sentNextServiceAt: undefined,
    legacyInputsChanged: false,
    intervalDays: null,
    baseDate: new Date("2026-11-01T00:00:00.000Z"),
    now: NOW,
  };

  it("a fajták bekapcsolása a legkorábbi esedékességet írja, a kézzel küldött dátum nem érvényesül", () => {
    const result = assetNextServiceAtOnUpdate({
      ...base,
      cadences: [{ intervalMonths: 1, lastDoneAt: null }, off],
      kindsTouched: true,
      sentNextServiceAt: new Date("2030-01-01T00:00:00.000Z"),
    });
    // még nem volt elvégezve: azonnal esedékes
    assert.deepEqual(result, NOW);
  });

  it("bekapcsolt fajta mellett egy nem érintő szerkesztés nem nyúl a mezőhöz", () => {
    assert.equal(
      assetNextServiceAtOnUpdate({
        ...base,
        cadences: [{ intervalMonths: 1, lastDoneAt: null }, off],
      }),
      undefined,
    );
  });

  it("az utolsó fajta kikapcsolása a régi napos szabályra esik vissza", () => {
    assert.deepEqual(
      assetNextServiceAtOnUpdate({
        ...base,
        kindsTouched: true,
        intervalDays: 30,
      }),
      new Date("2026-12-01T00:00:00.000Z"),
    );
    // napos beállítás nélkül törlődik
    assert.equal(
      assetNextServiceAtOnUpdate({ ...base, kindsTouched: true }),
      null,
    );
  });

  it("fajta nélkül a régi szabály változatlan: a küldött dátum nyer, enélkül a napos beállítás", () => {
    const sent = new Date("2027-05-05T00:00:00.000Z");
    assert.deepEqual(
      assetNextServiceAtOnUpdate({ ...base, sentNextServiceAt: sent }),
      sent,
    );
    assert.equal(
      assetNextServiceAtOnUpdate({ ...base, sentNextServiceAt: null }),
      null,
    );
    assert.deepEqual(
      assetNextServiceAtOnUpdate({
        ...base,
        legacyInputsChanged: true,
        intervalDays: 10,
      }),
      new Date("2026-11-11T00:00:00.000Z"),
    );
    assert.equal(assetNextServiceAtOnUpdate(base), undefined);
  });
});
