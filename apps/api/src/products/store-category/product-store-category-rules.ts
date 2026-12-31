import {
  PRODUCT_STORE_CATEGORY_MAX,
  type ProductStoreCategoryAssignment,
} from "@acropora/types";

/**
 * A TERMÉK WEBSHOP-KATEGÓRIÁINAK SZABÁLYA (kártya 94f8e5d0, S2b). Tiszta függvény: se adatbázis, se hálózat, tehát név szerint pirosodik, ha a szabály romlik.
 *
 * - legfeljebb `PRODUCT_STORE_CATEGORY_MAX` kategória, mind különböző;
 * - ha van kategória, PONTOSAN egy az elsődleges (a vetítés az elsődleges kategóriát küldi főnek, és az URL-t a kategória adja);
 * - csak létező és AKTÍV kategória: egy inaktív fa-sor a vevő előtt nem látszik, egy ahhoz kötött termék kategória nélkül maradna a kirakaton;
 * - üres lista megengedett (törli a kategóriákat: a termék ilyenkor a UNAS-fa szerinti besorolásra esik vissza).
 */
export type StoreCategoryRefusal =
  | "TOO_MANY"
  | "DUPLICATE"
  | "NO_PRIMARY"
  | "MANY_PRIMARY"
  | "UNKNOWN_CATEGORY"
  | "INACTIVE_CATEGORY";

export function checkStoreCategoryAssignments(
  assignments: readonly ProductStoreCategoryAssignment[],
  tree: ReadonlyMap<string, { isActive: boolean }>,
): StoreCategoryRefusal | null {
  if (assignments.length > PRODUCT_STORE_CATEGORY_MAX) return "TOO_MANY";
  const ids = assignments.map((item) => item.storeCategoryId);
  if (new Set(ids).size !== ids.length) return "DUPLICATE";
  for (const id of ids) {
    const row = tree.get(id);
    if (!row) return "UNKNOWN_CATEGORY";
    if (!row.isActive) return "INACTIVE_CATEGORY";
  }
  if (assignments.length === 0) return null;
  const primaries = assignments.filter((item) => item.isPrimary).length;
  if (primaries === 0) return "NO_PRIMARY";
  if (primaries > 1) return "MANY_PRIMARY";
  return null;
}

/** A kategória teljes útja a szülőkkel ("Akvarisztika › Vízkezelés"); a körkörös szülő-lánc nem akaszt meg (a kör előtt megáll). */
export function storeCategoryLabel(
  id: string,
  byId: ReadonlyMap<string, { name: string; parentId: string | null }>,
): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let current: string | null = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    const row = byId.get(current);
    if (!row) break;
    names.unshift(row.name);
    current = row.parentId;
  }
  return names.join(" › ");
}
