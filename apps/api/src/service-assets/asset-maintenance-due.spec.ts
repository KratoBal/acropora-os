import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildMaintenanceDueItems,
  buildMaintenanceStart,
  suggestedMaintenanceKind,
  type MaintenanceDueAssetRow,
} from "./asset-maintenance-due.js";

const NOW = new Date("2026-12-01T08:00:00.000Z");

const row = (
  id: string,
  over: Partial<MaintenanceDueAssetRow> = {},
): MaintenanceDueAssetRow => ({
  id,
  assetNumber: `ESZ-${id}`,
  name: `Eszköz ${id}`,
  customerId: "cust-1",
  customerName: "Cápasuli",
  departmentId: "dep-1",
  preventiveIntervalMonths: null,
  generalIntervalMonths: null,
  preventiveLastDoneAt: null,
  generalLastDoneAt: null,
  ...over,
});

const base = {
  now: NOW,
  withinDays: 0,
  paths: new Map([["dep-1", ["Cápasuli", "Medence"]]]),
  openJobs: new Map<string, { id: string; jobNumber: string }>(),
};

describe("buildMaintenanceDueItems: az esedékes sorok", () => {
  it("csak az esedékes vagy lejárt fajta kerül a listára, a ki nem kapcsolt és a későbbi nem", () => {
    const items = buildMaintenanceDueItems({
      ...base,
      rows: [
        // lejárt megelőző
        row("a", {
          preventiveIntervalMonths: 1,
          preventiveLastDoneAt: new Date("2026-10-01T00:00:00.000Z"),
        }),
        // még nem esedékes
        row("b", {
          preventiveIntervalMonths: 1,
          preventiveLastDoneAt: new Date("2026-11-25T00:00:00.000Z"),
        }),
        // egyik fajta sincs bekapcsolva
        row("c"),
      ],
    });
    assert.deepEqual(
      items.map((item) => `${item.assetId}:${item.kind}`),
      ["a:PREVENTIVE"],
    );
    assert.equal(items[0]?.due, true);
    assert.equal(items[0]?.dueAt, "2026-11-01T00:00:00.000Z");
    assert.deepEqual(items[0]?.departmentPath, ["Cápasuli", "Medence"]);
  });

  it("a még el nem végzett bekapcsolt fajta azonnal esedékes", () => {
    const items = buildMaintenanceDueItems({
      ...base,
      rows: [row("a", { generalIntervalMonths: 12 })],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0]?.kind, "GENERAL");
    assert.equal(items[0]?.lastDoneAt, null);
    assert.equal(items[0]?.dueAt, NOW.toISOString());
  });

  it("egy eszköz két fajtája két külön sor", () => {
    const items = buildMaintenanceDueItems({
      ...base,
      rows: [
        row("a", { preventiveIntervalMonths: 1, generalIntervalMonths: 12 }),
      ],
    });
    assert.deepEqual(items.map((item) => item.kind).sort(), [
      "GENERAL",
      "PREVENTIVE",
    ]);
  });

  it("a fajta szűrő csak azt a fajtát adja", () => {
    const rows = [
      row("a", { preventiveIntervalMonths: 1, generalIntervalMonths: 12 }),
    ];
    const items = buildMaintenanceDueItems({ ...base, rows, kind: "GENERAL" });
    assert.deepEqual(
      items.map((item) => item.kind),
      ["GENERAL"],
    );
  });

  it("a közelgők is: a withinDays napon belüli esedékesség bekerül, a távolabbi nem", () => {
    const rows = [
      // 2026-12-20 esedékes: 19 nap
      row("a", {
        preventiveIntervalMonths: 1,
        preventiveLastDoneAt: new Date("2026-11-20T00:00:00.000Z"),
      }),
    ];
    assert.equal(buildMaintenanceDueItems({ ...base, rows }).length, 0);
    assert.equal(
      buildMaintenanceDueItems({ ...base, rows, withinDays: 14 }).length,
      0,
    );
    const items = buildMaintenanceDueItems({ ...base, rows, withinDays: 30 });
    assert.equal(items.length, 1);
    assert.equal(items[0]?.due, false);
  });

  it("a legrégebben esedékes elöl áll", () => {
    const items = buildMaintenanceDueItems({
      ...base,
      rows: [
        row("late", {
          preventiveIntervalMonths: 1,
          preventiveLastDoneAt: new Date("2026-10-25T00:00:00.000Z"),
        }),
        row("old", {
          preventiveIntervalMonths: 1,
          preventiveLastDoneAt: new Date("2026-08-01T00:00:00.000Z"),
        }),
      ],
    });
    assert.deepEqual(
      items.map((item) => item.assetId),
      ["old", "late"],
    );
  });

  it("a nyitott, ugyanilyen fajtájú lap a soron látszik, a másik fajtáé nem", () => {
    const items = buildMaintenanceDueItems({
      ...base,
      openJobs: new Map([["a:PREVENTIVE", { id: "job-1", jobNumber: "KT-1" }]]),
      rows: [
        row("a", { preventiveIntervalMonths: 1, generalIntervalMonths: 12 }),
      ],
    });
    const byKind = Object.fromEntries(
      items.map((item) => [item.kind, item.openJob]),
    );
    assert.deepEqual(byKind.PREVENTIVE, { id: "job-1", jobNumber: "KT-1" });
    assert.equal(byKind.GENERAL, null);
  });
});

describe("a karbantartás indításának előtöltése", () => {
  it("a javasolt fajta a legkorábbi esedékesség, döntetlenkor a megelőző", () => {
    assert.equal(
      suggestedMaintenanceKind(
        row("a", {
          preventiveIntervalMonths: 1,
          preventiveLastDoneAt: new Date("2026-11-20T00:00:00.000Z"),
          generalIntervalMonths: 12,
          generalLastDoneAt: new Date("2025-10-01T00:00:00.000Z"),
        }),
        NOW,
      ),
      "GENERAL",
    );
    // egyik sem volt elvégezve: mindkettő azonnali, a megelőző nyer
    assert.equal(
      suggestedMaintenanceKind(
        row("a", { preventiveIntervalMonths: 1, generalIntervalMonths: 12 }),
        NOW,
      ),
      "PREVENTIVE",
    );
    assert.equal(suggestedMaintenanceKind(row("a"), NOW), null);
  });

  it("a partner a feloldott munkalap-partner, a helyszín az eszközé", () => {
    const start = buildMaintenanceStart({
      row: row("a", { preventiveIntervalMonths: 1 }),
      now: NOW,
      partner: { customerId: "cust-1", name: "Cápasuli", partnerCode: "CAPA" },
    });
    assert.deepEqual(start, {
      assetId: "a",
      assetNumber: "ESZ-a",
      assetName: "Eszköz a",
      partner: { customerId: "cust-1", name: "Cápasuli", partnerCode: "CAPA" },
      departmentId: "dep-1",
      suggestedKind: "PREVENTIVE",
    });
  });
});
