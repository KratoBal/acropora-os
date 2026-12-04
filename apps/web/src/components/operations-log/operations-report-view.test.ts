import type { WorksheetDepartmentSummary } from "@acropora/types";
import { describe, expect, it } from "vitest";

import {
  canStepForward,
  clampToCurrentMonth,
  defaultMonth,
  departmentOptions,
  isFutureMonth,
  MONTH_OPTIONS,
  monthKey,
  monthOrDefault,
  monthParts,
  shiftMonth,
  yearOptions,
} from "./operations-report-view";

const dep = (
  id: string,
  name: string,
  parentId: string | null,
): WorksheetDepartmentSummary =>
  ({
    id,
    name,
    parentId,
    code: id.toUpperCase(),
  }) as WorksheetDepartmentSummary;

describe("a havi kimutatás oldalának logikája", () => {
  it("a helyszín címkéje a teljes ág, a sorrend magyar ábécé szerint, a szülő a gyerek előtt", () => {
    const options = departmentOptions([
      dep("d2", "Nagy főmedence", "d1"),
      dep("d1", "Biodóm", null),
      dep("d3", "Állatház", null),
    ]);
    expect(options.map((option) => option.label)).toEqual([
      "Állatház",
      "Biodóm",
      "Biodóm / Nagy főmedence",
    ]);
  });

  it("a körré záródott szülő-lánc nem fagyasztja le a bejárást", () => {
    const options = departmentOptions([dep("a", "A", "b"), dep("b", "B", "a")]);
    expect(options).toHaveLength(2);
    expect(options.every((option) => option.label.length < 20)).toBe(true);
  });

  it("az alapértelmezett hónap az aktuális, a hibás URL-érték az alapértékre esik", () => {
    const now = new Date(2026, 10, 20);
    expect(defaultMonth(now)).toBe("2026-11");
    expect(monthOrDefault("2026-09", now)).toBe("2026-09");
    for (const bad of [null, "", "2026-13", "2026-9", "abc"])
      expect(monthOrDefault(bad, now)).toBe("2026-11");
  });

  it("a hónap léptetése az évhatáron is helyes, mindkét irányban és több hónapra", () => {
    expect(shiftMonth("2026-11", -1)).toBe("2026-10");
    expect(shiftMonth("2026-11", 1)).toBe("2026-12");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-03", -15)).toBe("2024-12");
    expect(shiftMonth("2026-03", 0)).toBe("2026-03");
  });

  it("az év és a hónap legördülő értékei oda-vissza ugyanazt a kulcsot adják, és a tizenkét hónap magyarul áll", () => {
    expect(monthParts("2026-03")).toEqual({ year: "2026", month: "03" });
    expect(monthKey("2025", "12")).toBe("2025-12");
    expect(MONTH_OPTIONS).toHaveLength(12);
    expect(MONTH_OPTIONS[0]).toEqual({ value: "01", label: "január" });
    expect(MONTH_OPTIONS[10]).toEqual({ value: "11", label: "november" });
    expect(MONTH_OPTIONS[11]).toEqual({ value: "12", label: "december" });
    // minden érték érvényes kulcsot ad: a monthOrDefault nem esik vissza az alapértékre
    for (const option of MONTH_OPTIONS)
      expect(
        monthOrDefault(monthKey("2026", option.value), new Date(2020, 0, 1)),
      ).toBe(`2026-${option.value}`);
  });

  it("az év-lista az aktuális évtől öt évet vissza áll, és a kézzel írt linkből jövő, kívül eső évet is tartalmazza", () => {
    const now = new Date(2026, 11, 4);
    expect(yearOptions("2026-11", now)).toEqual([
      "2026",
      "2025",
      "2024",
      "2023",
      "2022",
      "2021",
    ]);
    expect(yearOptions("2015-05", now)).toContain("2015");
    expect(yearOptions("2030-01", now)[0]).toBe("2030");
  });

  it("előre csak a mostani hónapig lehet lépni", () => {
    const now = new Date(2026, 11, 4);
    expect(canStepForward("2026-11", now)).toBe(true);
    expect(canStepForward("2026-12", now)).toBe(false);
    expect(canStepForward("2027-01", now)).toBe(false);
  });

  it("a mostani hónapnál későbbi kulcs jövőbeli, és az évváltás nem vihet a jövőbe", () => {
    const now = new Date(2026, 2, 10); // 2026. március
    expect(isFutureMonth("2026-03", now)).toBe(false);
    expect(isFutureMonth("2026-04", now)).toBe(true);
    expect(isFutureMonth("2025-12", now)).toBe(false);
    expect(isFutureMonth("2027-01", now)).toBe(true);
    // 2025-12 + az év „2026" = 2026-12, ami jövő: a mostani hónapra áll
    expect(clampToCurrentMonth(monthKey("2026", "12"), now)).toBe("2026-03");
    expect(clampToCurrentMonth("2026-02", now)).toBe("2026-02");
  });
});
