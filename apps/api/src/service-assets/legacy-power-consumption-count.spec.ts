import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  summarizeLegacyPowerConsumption,
  weekOf,
  type DropRow,
} from "./legacy-power-consumption-count.js";

/*
  THE DROP COUNT'S SUMMARY (kanban b9191d3a). What turns this red: a row outside the window counted; the weeks, branches or clients mixed; a repeated request counted as a
  new asset; a ZERO read as proof where the control is empty (the live view held no rows at all, and the earlier zeros were exactly that); a truncated read passed off as complete.
*/
const NOW = new Date("2026-12-09T18:00:00Z");
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const row = (over: Partial<DropRow> & { ago: number }): DropRow => ({
  createdAt: day(over.ago),
  entityId: over.entityId ?? "a1",
  userId: over.userId ?? "u1",
  metadata: over.metadata ?? {
    branch: "update",
    userAgent: "Acropora/1.0 (iOS)",
  },
});
const base = {
  windowDays: 30,
  now: NOW,
  truncated: false,
  allActionRowsInWindow: 500,
  newestAuditRowAt: NOW,
};

describe("summarizeLegacyPowerConsumption", () => {
  it("counts only the window, with first and last, by week and branch and client", () => {
    const out = summarizeLegacyPowerConsumption({
      ...base,
      rows: [
        row({ ago: 3 }),
        row({ ago: 3 }),
        row({
          ago: 20,
          entityId: "a2",
          userId: "u2",
          metadata: { branch: "create", userAgent: "Mozilla" },
        }),
        row({ ago: 45 }),
      ],
    });
    assert.equal(out.drops.inWindow, 3);
    assert.equal(out.drops.first, day(20).toISOString());
    assert.equal(out.drops.last, day(3).toISOString());
    assert.equal(out.drops.distinctUsers, 2);
    assert.deepEqual(
      out.drops.byWeek.map((w) => [w.branch, w.userAgent, w.count]),
      [
        ["create", "Mozilla", 1],
        ["update", "Acropora/1.0 (iOS)", 2],
      ],
    );
    assert.match(out.reading, /MEG kuldi/);
  });

  it("a repeated request (the same asset and branch) is ONE pair, a different branch is another", () => {
    const out = summarizeLegacyPowerConsumption({
      ...base,
      rows: [
        row({ ago: 1 }),
        row({ ago: 2 }),
        row({ ago: 3, metadata: { branch: "create" } }),
      ],
    });
    assert.equal(out.drops.inWindow, 3);
    assert.equal(out.drops.distinctAssetBranchPairs, 2);
  });

  it("ZERO drops with a live control: the zero is valid; with an EMPTY control: it proves nothing (the live view's case)", () => {
    const valid = summarizeLegacyPowerConsumption({ ...base, rows: [] });
    assert.equal(valid.drops.inWindow, 0);
    assert.equal(valid.drops.first, null);
    assert.match(valid.reading, /ERVENYES/);
    // the zero is valid for the TABLE and the read, and the reading SAYS it does not show the dropping code is live (the asset.* family held nothing but the drops themselves: a circle)
    assert.match(valid.reading, /ELESSEGET ez NEM mutatja/);
    assert.equal("assetFamilyRowsInWindow" in valid.control, false);
    const empty = summarizeLegacyPowerConsumption({
      ...base,
      rows: [],
      allActionRowsInWindow: 0,
      newestAuditRowAt: null,
    });
    assert.match(empty.reading, /NEM bizonyit/);
    assert.equal(empty.control.newestAuditRowAt, null);
  });

  it("a read the row limit cut says so; odd metadata (null, a number, a long client) does not break it", () => {
    const out = summarizeLegacyPowerConsumption({
      ...base,
      truncated: true,
      rows: [
        row({ ago: 1, metadata: null }),
        row({ ago: 1, metadata: { branch: 5, userAgent: "x".repeat(400) } }),
      ],
    });
    assert.equal(out.drops.truncated, true);
    assert.equal(out.drops.byWeek[0]!.branch, "?");
    assert.ok(out.drops.byWeek.every((w) => w.userAgent.length <= 160));
  });

  it("the week is the UTC Monday", () => {
    assert.equal(weekOf(new Date("2026-12-09T18:00:00Z")), "2026-12-07");
    assert.equal(weekOf(new Date("2026-12-13T23:59:00Z")), "2026-12-07");
    assert.equal(weekOf(new Date("2026-12-14T00:00:00Z")), "2026-12-14");
  });
});
