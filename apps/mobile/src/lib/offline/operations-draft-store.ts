// RELATÍV ÚT, NEM `@/`: a teszt-fordító nem ismeri az aliast (`tsconfig.test.json`-ban nincs `paths`).
import {
  DRAFT_MAX_AGE_MS,
  draftIsFresh,
  entryDraftKeyPrefix,
  entryFormHasContent,
  parseEntryForm,
  serializeEntryForm,
} from "../operations-log/entry-draft";
import type { OperationsEntryForm } from "../operations-log/entry-form";

/**
 * A RÖGZÍTŐ ŰRLAP PISZKOZATÁNAK TÁROLÁSA A KÉSZÜLÉK ADATBÁZISÁBAN (lásd `operations-log/entry-draft.ts`, miért kell).
 *
 * A TÁBLA (`operations_entry_drafts`, `migrations.ts` 6. lépés) kulcsonként egy sor: a kulcs a felhasználót, az eszközt és a sablont
 * hordozza. A mentés felülírja az előzőt, az üres űrlap törli a sort, a 24 óránál régebbi sort a betöltés törli.
 *
 * A HIBÁT ITT ELNYELJÜK, mint az `operations-cache.ts`-ben: a piszkozat KÉNYELEM, egy elhasalt mentés nem ronthat el egy működő
 * rögzítést. A mentés eredménye `false`, ha nem sikerült, a betöltésé `null`.
 *
 * AZ ADATBÁZIS PARAMÉTER, hogy `node --test` alatt, SQLite nélkül is mérhető legyen (a képernyőt az `offlineDatabase` hívja).
 */
export interface DraftDatabase {
  runAsync(sql: string, params: (string | number)[]): Promise<unknown>;
  getFirstAsync<T>(sql: string, params: (string | number)[]): Promise<T | null>;
}

export async function saveOperationsDraft(
  database: DraftDatabase,
  key: string,
  form: OperationsEntryForm,
  now: Date = new Date(),
): Promise<boolean> {
  try {
    if (!entryFormHasContent(form)) {
      await database.runAsync(
        "DELETE FROM operations_entry_drafts WHERE draft_key = ?",
        [key],
      );
      return true;
    }
    await database.runAsync(
      `INSERT INTO operations_entry_drafts (draft_key, payload_json, saved_at)
       VALUES (?, ?, ?)
       ON CONFLICT(draft_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         saved_at = excluded.saved_at`,
      [key, serializeEntryForm(form), now.toISOString()],
    );
    return true;
  } catch {
    return false;
  }
}

/** A visszatölthető piszkozat, vagy `null`. Egy elavult vagy olvashatatlan sort töröl, és `null`-t ad. */
export async function loadOperationsDraft(
  database: DraftDatabase,
  key: string,
  now: Date = new Date(),
): Promise<OperationsEntryForm | null> {
  try {
    const row = await database.getFirstAsync<{
      payload_json: string;
      saved_at: string;
    }>(
      "SELECT payload_json, saved_at FROM operations_entry_drafts WHERE draft_key = ?",
      [key],
    );
    if (!row) return null;
    const form = draftIsFresh(row.saved_at, now)
      ? parseEntryForm(row.payload_json)
      : null;
    if (!form) {
      await database.runAsync(
        "DELETE FROM operations_entry_drafts WHERE draft_key = ?",
        [key],
      );
      return null;
    }
    return form;
  } catch {
    return null;
  }
}

export async function deleteOperationsDraft(
  database: DraftDatabase,
  key: string,
): Promise<boolean> {
  try {
    await database.runAsync(
      "DELETE FROM operations_entry_drafts WHERE draft_key = ?",
      [key],
    );
    return true;
  } catch {
    return false;
  }
}

/** How many unfinished operations log forms are still within their age limit. */
export async function countUnfinishedDrafts(
  database: DraftDatabase,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const row = await database.getFirstAsync<{ db: number }>(
    "SELECT COUNT(*) AS db FROM operations_entry_drafts WHERE draft_key LIKE ? AND saved_at > ?",
    [
      entryDraftKeyPrefix(userId),
      new Date(now.getTime() - DRAFT_MAX_AGE_MS).toISOString(),
    ],
  );
  return row?.db ?? 0;
}

/** The user chose to sign out: that user's unfinished forms go. */
export async function forgetDraftsOfUser(
  database: DraftDatabase,
  userId: string,
): Promise<void> {
  await database.runAsync(
    "DELETE FROM operations_entry_drafts WHERE draft_key LIKE ?",
    [entryDraftKeyPrefix(userId)],
  );
}

/** A draft past its age limit would never be restored: it is only data at rest. */
export async function forgetExpiredDrafts(
  database: DraftDatabase,
  now: Date = new Date(),
): Promise<void> {
  await database.runAsync(
    "DELETE FROM operations_entry_drafts WHERE saved_at <= ?",
    [new Date(now.getTime() - DRAFT_MAX_AGE_MS).toISOString()],
  );
}
