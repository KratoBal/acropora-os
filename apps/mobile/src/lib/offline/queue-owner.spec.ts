import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { applyMigrations, type MigrationDatabase } from "./migrations";
import {
  establishDeviceUser,
  foreignRowError,
  OWN_ROW_SQL,
  prepareEnqueue,
  rememberSignedInUser,
  type OwnerDatabase,
} from "./queue-owner";

const ANNA = { id: "user-anna", name: "Anna" };
const BELA = { id: "user-bela", name: "Béla" };

async function database(before: (db: DatabaseSync) => void = () => undefined) {
  const db = new DatabaseSync(":memory:");
  // the shape `database.ts` creates before the migrations run
  db.exec(`CREATE TABLE sync_queue (
    id TEXT PRIMARY KEY NOT NULL, operation TEXT NOT NULL, entity_type TEXT NOT NULL,
    entity_id TEXT, payload_json TEXT NOT NULL, created_at TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0, last_error TEXT
  );`);
  before(db);
  const migrations: MigrationDatabase = {
    execAsync: async (source) => {
      db.exec(source);
    },
    getFirstAsync: async <T>(source: string) =>
      (db.prepare(source).get() as T | undefined) ?? null,
    getAllAsync: async <T>(source: string) => db.prepare(source).all() as T[],
  };
  await applyMigrations(migrations);
  const owner: OwnerDatabase = {
    runAsync: async (sql, params) => db.prepare(sql).run(...params),
    getFirstAsync: async <T>(sql: string, params: string[]) =>
      (db.prepare(sql).get(...params) as T | undefined) ?? null,
  };
  const record = (id: string) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO sync_queue (id, operation, entity_type, payload_json, created_at)
         VALUES (?, 'create', 'asset', '{}', '2027-01-01T10:00:00Z')`,
      )
      .run(id);
  const ownIds = () =>
    (
      db
        .prepare(`SELECT id FROM sync_queue WHERE ${OWN_ROW_SQL} ORDER BY id`)
        .all() as { id: string }[]
    ).map((row) => row.id);
  const ownerOf = (id: string) =>
    (
      db
        .prepare("SELECT owner_user_id FROM sync_queue WHERE id = ?")
        .get(id) as { owner_user_id: string | null }
    ).owner_user_id;
  return { db, owner, record, ownIds, ownerOf };
}

describe("the upload queue knows who recorded each row", () => {
  it("a new row gets the user now on the device, without the caller naming one", async () => {
    const t = await database();
    await establishDeviceUser(t.owner, ANNA);
    t.record("a-1");
    assert.equal(t.ownerOf("a-1"), ANNA.id);
    assert.deepEqual(t.ownIds(), ["a-1"]);
  });

  it("another user neither gets nor takes over the row", async () => {
    const t = await database();
    await establishDeviceUser(t.owner, ANNA);
    t.record("a-1");
    const { changed } = await establishDeviceUser(t.owner, BELA);
    t.record("b-1");
    assert.equal(changed, true);
    assert.equal(t.ownerOf("a-1"), ANNA.id);
    assert.deepEqual(t.ownIds(), ["b-1"]);
    // and it is still there, for when Anna signs in again
    await establishDeviceUser(t.owner, ANNA);
    assert.deepEqual(t.ownIds(), ["a-1"]);
  });

  it("the same user signing in again is not a change", async () => {
    const t = await database();
    assert.equal((await establishDeviceUser(t.owner, ANNA)).changed, true);
    assert.equal((await establishDeviceUser(t.owner, ANNA)).changed, false);
  });

  it("a row from before the owner was stored goes to the first user after the update", async () => {
    const t = await database((db) => {
      db.exec(`INSERT INTO sync_queue (id, operation, entity_type, payload_json, created_at)
               VALUES ('old', 'create', 'asset', '{}', '2026-12-31T10:00:00Z')`);
    });
    await establishDeviceUser(t.owner, ANNA);
    assert.equal(t.ownerOf("old"), ANNA.id);
    await establishDeviceUser(t.owner, BELA);
    assert.equal(t.ownerOf("old"), ANNA.id);
  });

  it("attributes a new row to who is signed in, even if the database still names the previous user", async () => {
    const t = await database();
    await establishDeviceUser(t.owner, ANNA);
    rememberSignedInUser(BELA);
    try {
      assert.equal(await prepareEnqueue(t.owner, "b-1"), null);
    } finally {
      rememberSignedInUser(null);
    }
    t.record("b-1");
    assert.equal(t.ownerOf("b-1"), BELA.id);
  });

  it("refuses a key that another user's row already holds", async () => {
    const t = await database();
    await establishDeviceUser(t.owner, ANNA);
    t.record("step-1");
    assert.equal(await foreignRowError(t.owner, "step-1"), null);
    await establishDeviceUser(t.owner, BELA);
    assert.match(
      (await foreignRowError(t.owner, "step-1")) ?? "",
      /másik felhasználó/,
    );
    assert.equal(await foreignRowError(t.owner, "step-2"), null);
  });
});

describe("the queue SQL runs on the migrated schema", () => {
  // the store itself needs the Expo runtime, so its statements are read from the source
  const statements = ["queue-store.ts", "forget-offline-data.ts"].flatMap(
    (name) => {
      const source = readFileSync(
        join(__dirname, "..", "..", "..", "src", "lib", "offline", name),
        "utf8",
      ).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
      return [
        ...source.matchAll(/`(\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*)`/g),
      ].map((match) =>
        match[1]!
          .replaceAll("${OWN_ROW_SQL}", OWN_ROW_SQL)
          .replace(/\$\{KULDHETO[^}]*\}/, "?, ?"),
      );
    },
  );

  it("prepares every statement", async () => {
    const t = await database();
    // a regex that stops matching must not pass by having nothing to check
    assert.ok(statements.length >= 20, `only ${statements.length} found`);
    for (const sql of statements) {
      assert.doesNotThrow(() => t.db.prepare(sql), sql);
    }
  });
});
