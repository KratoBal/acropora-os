/**
 * WHOSE QUEUE ROW IS IT.
 *
 * The queue survives signing out on purpose: a row is the only copy of a
 * recording. A phone changes hands, so every row carries the user it was
 * recorded by, and only that user's session may upload it. The owner is written
 * by a database trigger (migration 8) from `device_user`, so no enqueue path can
 * forget it.
 *
 * No imports: this module is measured on a real SQLite under `node --test`.
 */

export interface OwnerDatabase {
  runAsync(sql: string, params: (string | null)[]): Promise<unknown>;
  getFirstAsync<T>(sql: string, params: (string | null)[]): Promise<T | null>;
}

/** True for a row the user now on the device recorded. */
export const OWN_ROW_SQL =
  "(owner_user_id IS NULL OR owner_user_id = COALESCE((SELECT user_id FROM device_user WHERE id = 1), ''))";

export const FOREIGN_ROW_MESSAGE =
  "Ugyanerre egy másik felhasználó még fel nem küldött felvitele vár ezen a telefonon. Akkor megy fel, ha ő jelentkezik be.";

/**
 * Records who is on the device.
 *
 * Rows without an owner come from a version that did not store one: they go to
 * the first user established after the update, which is what the app did with
 * them before.
 *
 * `changed` is true when the previous user is another one, or is unknown.
 */
export async function establishDeviceUser(
  database: OwnerDatabase,
  user: { id: string; name: string },
): Promise<{ changed: boolean }> {
  const previous = await database.getFirstAsync<{ user_id: string }>(
    "SELECT user_id FROM device_user WHERE id = 1",
    [],
  );
  await database.runAsync(
    `INSERT INTO device_user (id, user_id, display_name) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       user_id = excluded.user_id,
       display_name = excluded.display_name`,
    [user.id, user.name],
  );
  await database.runAsync(
    "UPDATE sync_queue SET owner_user_id = ?, owner_name = ? WHERE owner_user_id IS NULL",
    [user.id, user.name],
  );
  return { changed: previous?.user_id !== user.id };
}

let signedIn: { id: string; name: string } | null = null;

/** Who started a save, or `null` when nobody is known to be signed in. */
export type SaveStarter = { id: string; name: string } | null;

/**
 * Read at the START of a save, before the first request. A save can outlive the
 * sign-in it began in: a colleague may be signed in by the time it falls back
 * to the queue, and the row must still carry whoever recorded it.
 */
export function saveStarter(): SaveStarter {
  return signedIn;
}

/**
 * Is whoever started a save still the one signed in? What is still to be sent
 * goes with the session of the moment, so photos of a record that just went up
 * must not be uploaded once this is false: they wait in the queue instead.
 */
export function ownerStillSignedIn(startedBy: SaveStarter): boolean {
  return startedBy === null || signedIn?.id === startedBy.id;
}

/** The two owner columns of a new row; the trigger fills them when unknown. */
export function ownerValues(
  startedBy: SaveStarter,
): [string | null, string | null] {
  return [startedBy?.id ?? null, startedBy?.name ?? null];
}

/** Who is signed in, kept in memory for the enqueue path. */
export function rememberSignedInUser(
  user: { id: string; name: string } | null,
): void {
  signedIn = user;
}

/**
 * Before a row is written: the database may still name the previous user (it
 * failed to open when this one signed in), and the trigger takes the owner from
 * it. Returns the refusal of `foreignRowError`, or `null`.
 */
export async function prepareEnqueue(
  database: OwnerDatabase,
  id: string,
  startedBy: SaveStarter,
): Promise<string | null> {
  if (signedIn) await establishDeviceUser(database, signedIn);
  return foreignRowError(database, id, startedBy?.id);
}

/**
 * The message to refuse an enqueue with, when the key is already taken by
 * another user's row. Without this the new recording would be dropped by
 * `INSERT OR IGNORE`, or merged into a row that only the other user can send.
 */
export async function foreignRowError(
  database: OwnerDatabase,
  id: string,
  ownerId?: string,
): Promise<string | null> {
  // measured against whoever records, who may no longer be the signed-in user
  const row = await database.getFirstAsync<{ id: string }>(
    `SELECT id FROM sync_queue
      WHERE id = ? AND owner_user_id IS NOT NULL
        AND owner_user_id <> COALESCE(?, (SELECT user_id FROM device_user WHERE id = 1), '')`,
    [id, ownerId ?? null],
  );
  return row ? FOREIGN_ROW_MESSAGE : null;
}
