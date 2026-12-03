import { describe, expect, it } from "vitest";

import {
  emptyMaintenanceCadenceForm,
  maintenanceCadenceFormOf,
  maintenanceCadenceProblem,
  maintenanceCadenceRows,
  maintenanceMonthsToSave,
} from "./asset-maintenance-form";

describe("a karbantartási gyakoriság űrlap-segédei", () => {
  it("a kikapcsolt fajta alapja: megelőző 1, általános 12 hónap", () => {
    const form = emptyMaintenanceCadenceForm();
    expect(form.PREVENTIVE).toEqual({ enabled: false, months: "1" });
    expect(form.GENERAL).toEqual({ enabled: false, months: "12" });
  });

  it("a tárolt gyakoriság bekapcsolt állapotot ad, a hiányzó kikapcsoltat az alappal", () => {
    const form = maintenanceCadenceFormOf({
      preventiveIntervalMonths: 3,
      generalIntervalMonths: null,
    });
    expect(form.PREVENTIVE).toEqual({ enabled: true, months: "3" });
    expect(form.GENERAL).toEqual({ enabled: false, months: "12" });
  });

  it("a mentendő érték: bekapcsolt érvényes hónap, egyébként null", () => {
    expect(maintenanceMonthsToSave({ enabled: true, months: "6" })).toBe(6);
    expect(maintenanceMonthsToSave({ enabled: false, months: "6" })).toBe(null);
    expect(maintenanceMonthsToSave({ enabled: true, months: "" })).toBe(null);
  });

  it("csak a bekapcsolt fajta hibás gyakorisága hiba", () => {
    const form = emptyMaintenanceCadenceForm();
    form.GENERAL = { enabled: true, months: "121" };
    expect(maintenanceCadenceProblem(form)).toBe(
      "Általános karbantartás: a gyakoriság 1 és 120 közötti egész hónap legyen.",
    );
    // a kikapcsolt fajta hibás száma nem számít, nem megy el
    form.GENERAL = { enabled: false, months: "121" };
    expect(maintenanceCadenceProblem(form)).toBe(null);
    form.PREVENTIVE = { enabled: true, months: "1.5" };
    expect(maintenanceCadenceProblem(form)).not.toBe(null);
  });

  it("az eszköz lapjának sorai a közös esedékesség-szabályból jönnek", () => {
    const now = new Date("2026-12-01T08:00:00.000Z");
    const rows = maintenanceCadenceRows(
      {
        preventiveIntervalMonths: 1,
        preventiveLastDoneAt: "2026-11-20T00:00:00.000Z",
        generalIntervalMonths: 12,
        generalLastDoneAt: null,
      },
      now,
    );
    expect(rows.map((row) => row.kind)).toEqual(["PREVENTIVE", "GENERAL"]);
    expect(rows[0]).toMatchObject({
      frequencyText: "1 hónaponként",
      dueAt: "2026-12-20T00:00:00.000Z",
      due: false,
    });
    // még nem volt elvégezve: azonnal esedékes
    expect(rows[1]).toMatchObject({ lastDoneAt: null, due: true });
  });

  it("a ki nem kapcsolt fajtának nincs sora", () => {
    expect(
      maintenanceCadenceRows({}, new Date("2026-12-01T08:00:00.000Z")),
    ).toEqual([]);
  });
});
