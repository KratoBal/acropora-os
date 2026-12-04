import {
  operationsMonthTitle,
  type WorksheetDepartmentSummary,
} from "@acropora/types";

import { OPERATIONS_REPORT_PATH } from "./operations-format";

/**
 * A HAVI KIMUTATÁS OLDALÁNAK TISZTA LOGIKÁJA (task os-uzemeltetesi-naplo, S4b): a helyszín-lista fa-címkéi, az alapértelmezett hónap és
 * a kérés összeállítása. Külön fájl, hogy a képernyő nélkül mérhető legyen.
 */
export { OPERATIONS_REPORT_PATH };

export interface DepartmentOption {
  id: string;
  /** A teljes ág a gyökértől: „Biodóm / Nagy főmedence" (a név csak a testvérek között egyedi). */
  label: string;
}

/**
 * A HELYSZÍN-LISTA LAPOSAN JÖN, A FÁT A HÍVÓ ÉPÍTI a `parentId`-ból. A címke a teljes ág, a sorrend a címke szerint magyarul (a szülő
 * mindig a gyerek előtt áll). Egy körré záródott szülő-lánc (adathiba) nem fagyasztja le a felületet: a bejárás megáll.
 */
export function departmentOptions(
  items: readonly WorksheetDepartmentSummary[],
): DepartmentOption[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const label = (item: WorksheetDepartmentSummary): string => {
    const parts: string[] = [];
    const seen = new Set<string>();
    let current: WorksheetDepartmentSummary | undefined = item;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      parts.unshift(current.name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return parts.join(" / ");
  };
  return items
    .map((item) => ({ id: item.id, label: label(item) }))
    .sort((a, b) => a.label.localeCompare(b.label, "hu"));
}

/** A hónap-választó alapértéke: az aktuális hónap (`ÉÉÉÉ-HH`), a megadott „ma" szerint. */
export function defaultMonth(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** Érvényes hónap-kulcs-e (a böngésző `month` mezője és az URL is ilyet ad; egy kézzel átírt link ismeretlen értéke az alapérték). */
export function monthOrDefault(value: string | null, now?: Date): string {
  return value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
    ? value
    : defaultMonth(now);
}

/**
 * HÓNAPLÉPTETÉS (Balázs hibajelzése, 2026-12-04: „az üzemeltetési naplóban nem lehet a hónapot váltani"). A böngésző `month` mezője
 * Firefoxban és Safariban sima szövegmező, és egy részleges gépelés („2", „2026-") érvénytelen kulcs, amit a `monthOrDefault` az
 * AKTUÁLIS hónapra állít vissza: a mező gépelés közben visszaugrott. A választó ezért két legördülő (év, hónap) és két léptető gomb,
 * ami minden böngészőben ugyanúgy működik, és csak érvényes kulcsot ad.
 */
export function shiftMonth(month: string, delta: number): string {
  const [year, mm] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (mm - 1) + delta;
  const nextYear = Math.floor(index / 12);
  return `${nextYear}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** A kulcs két fele: `2026-11` -> év 2026, hónap „11" (a legördülők értékei). */
export function monthParts(month: string): { year: string; month: string } {
  const [year, mm] = month.split("-") as [string, string];
  return { year, month: mm };
}

/** A hónap-kulcs az év és a hónap-szám két értékéből (a legördülők változásakor). */
export function monthKey(year: string, month: string): string {
  return `${year}-${month}`;
}

/** A tizenkét hónap magyar neve, a közös címkéző szerint („2000. január" -> „január"), a legördülő sorai. */
export const MONTH_OPTIONS: ReadonlyArray<{ value: string; label: string }> =
  Array.from({ length: 12 }, (_, index) => {
    const value = String(index + 1).padStart(2, "0");
    return {
      value,
      label: operationsMonthTitle(`2000-${value}`).split(". ")[1] ?? value,
    };
  });

/** Az év-legördülő sorai: az aktuális évtől öt évet vissza, és a kiválasztott év akkor is, ha ezen kívül esik (egy kézzel írt link). */
export function yearOptions(month: string, now: Date = new Date()): string[] {
  const selected = Number(monthParts(month).year);
  const last = Math.max(now.getFullYear(), selected);
  const first = Math.min(now.getFullYear() - 5, selected);
  return Array.from({ length: last - first + 1 }, (_, index) =>
    String(last - index),
  );
}

/** A következő hónapra nem lehet lépni a mostanin túl: oda még nincs mit nézni. */
export function canStepForward(month: string, now: Date = new Date()): boolean {
  return month < defaultMonth(now);
}

/** A mostani hónapnál későbbi hónap-kulcs (a legördülő sorai ilyenkor le vannak tiltva: oda nincs mit nézni). */
export function isFutureMonth(key: string, now: Date = new Date()): boolean {
  return key > defaultMonth(now);
}

/** Egy jövőbeli kulcs a mostani hónapra áll vissza (az évváltás nem vihet a jövőbe: 2025-12 + „2026" a mostani hónap, ha az még nem december). */
export function clampToCurrentMonth(
  key: string,
  now: Date = new Date(),
): string {
  return isFutureMonth(key, now) ? defaultMonth(now) : key;
}
