import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addMonthsClamped,
  ASSET_MAINTENANCE_DEFAULT_MONTHS,
  assetCombinedNextDue,
  assetMaintenanceNextDue,
  isValidMaintenanceMonths,
} from "./asset-maintenance.js";

const NOW = new Date("2026-11-30T12:00:00.000Z");

describe("a karbantartás esedékessége", () => {
  it("az alap gyakoriság: megelőző 1, általános 12 hónap", () => {
    assert.equal(ASSET_MAINTENANCE_DEFAULT_MONTHS.PREVENTIVE, 1);
    assert.equal(ASSET_MAINTENANCE_DEFAULT_MONTHS.GENERAL, 12);
  });

  it("az utolsó elvégzés napja plusz a gyakoriság", () => {
    const due = assetMaintenanceNextDue(
      { intervalMonths: 3, lastDoneAt: "2026-09-15T08:00:00.000Z" },
      NOW,
    );
    assert.equal(due?.toISOString(), "2026-12-15T08:00:00.000Z");
  });

  it("ha még nem volt elvégezve, azonnal esedékes (a mai nap)", () => {
    const due = assetMaintenanceNextDue(
      { intervalMonths: 12, lastDoneAt: null },
      NOW,
    );
    assert.equal(due?.toISOString(), NOW.toISOString());
  });

  it("a ki nem kapcsolt fajtának nincs esedékessége", () => {
    assert.equal(
      assetMaintenanceNextDue({ intervalMonths: null, lastDoneAt: null }, NOW),
      null,
    );
    // egy régi elvégzés sem hoz létre esedékességet egy kikapcsolt fajtán
    assert.equal(
      assetMaintenanceNextDue(
        { intervalMonths: null, lastDoneAt: "2026-01-01T00:00:00.000Z" },
        NOW,
      ),
      null,
    );
  });

  it("a hónap végére igazít: január 31. plusz 1 hónap február utolsó napja", () => {
    assert.equal(
      addMonthsClamped(new Date("2026-01-31T10:00:00.000Z"), 1).toISOString(),
      "2026-02-28T10:00:00.000Z",
    );
    assert.equal(
      addMonthsClamped(new Date("2028-01-31T10:00:00.000Z"), 1).toISOString(),
      "2028-02-29T10:00:00.000Z",
    );
    // az év váltása
    assert.equal(
      addMonthsClamped(new Date("2026-11-30T10:00:00.000Z"), 3).toISOString(),
      "2027-02-28T10:00:00.000Z",
    );
  });

  it("az egyesített esedékesség a bekapcsolt fajták legkorábbija", () => {
    const due = assetCombinedNextDue(
      [
        { intervalMonths: 1, lastDoneAt: "2026-11-20T00:00:00.000Z" },
        { intervalMonths: 12, lastDoneAt: "2026-01-10T00:00:00.000Z" },
      ],
      NOW,
    );
    // megelőző: 2026-12-20, általános: 2027-01-10
    assert.equal(due?.toISOString(), "2026-12-20T00:00:00.000Z");
  });

  it("az egyesített esedékességben az el nem végzett fajta azonnali, és megelőz mindent", () => {
    const due = assetCombinedNextDue(
      [
        { intervalMonths: 1, lastDoneAt: "2026-11-20T00:00:00.000Z" },
        { intervalMonths: 12, lastDoneAt: null },
      ],
      NOW,
    );
    assert.equal(due?.toISOString(), NOW.toISOString());
  });

  it("egyetlen bekapcsolt fajta nélkül nincs egyesített esedékesség", () => {
    assert.equal(
      assetCombinedNextDue(
        [
          { intervalMonths: null, lastDoneAt: null },
          { intervalMonths: null, lastDoneAt: null },
        ],
        NOW,
      ),
      null,
    );
    assert.equal(assetCombinedNextDue([], NOW), null);
  });

  it("a gyakoriság 1 és 120 közötti egész hónap", () => {
    assert.equal(isValidMaintenanceMonths(1), true);
    assert.equal(isValidMaintenanceMonths(120), true);
    assert.equal(isValidMaintenanceMonths(0), false);
    assert.equal(isValidMaintenanceMonths(121), false);
    assert.equal(isValidMaintenanceMonths(1.5), false);
    assert.equal(isValidMaintenanceMonths("3"), false);
    assert.equal(isValidMaintenanceMonths(null), false);
  });
});
