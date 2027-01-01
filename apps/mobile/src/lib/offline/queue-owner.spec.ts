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
  ownerValues,
  prepareEnqueue,
  ownerStillSignedIn,
  rememberSignedInUser,
  saveStarter,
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
    getFirstAsync: async <T>(sql: string, params: (string | null)[]) =>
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
      assert.equal(await prepareEnqueue(t.owner, "b-1", null), null);
    } finally {
      rememberSignedInUser(null);
    }
    t.record("b-1");
    assert.equal(t.ownerOf("b-1"), BELA.id);
  });

  it("a save that began as Anna and falls back after Béla signed in stays Anna's", async () => {
    const t = await database();
    await establishDeviceUser(t.owner, ANNA);
    rememberSignedInUser(ANNA);
    const startedBy = saveStarter();
    try {
      // Anna signs out and Béla signs in while her request is still on its way
      await establishDeviceUser(t.owner, BELA);
      rememberSignedInUser(BELA);
      assert.equal(await prepareEnqueue(t.owner, "a-late", startedBy), null);
      await t.owner.runAsync(
        `INSERT OR IGNORE INTO sync_queue
           (id, operation, entity_type, payload_json, created_at, owner_user_id, owner_name)
         VALUES ('a-late', 'create', 'asset', '{}', '2027-01-01T10:00:00Z', ?, ?)`,
        ownerValues(startedBy),
      );
    } finally {
      rememberSignedInUser(null);
    }
    assert.equal(t.ownerOf("a-late"), ANNA.id);
    assert.deepEqual(t.ownIds(), []);
    // her own pending row is not "another user's" for her late save
    assert.equal(await foreignRowError(t.owner, "a-late", ANNA.id), null);
    assert.match(
      (await foreignRowError(t.owner, "a-late")) ?? "",
      /másik felhasználó/,
    );
  });

  it("knows whether the one who started a save is still signed in", () => {
    rememberSignedInUser(ANNA);
    const startedBy = saveStarter();
    try {
      assert.equal(ownerStillSignedIn(startedBy), true);
      rememberSignedInUser(null);
      assert.equal(ownerStillSignedIn(startedBy), false);
      rememberSignedInUser(BELA);
      assert.equal(ownerStillSignedIn(startedBy), false);
      // nobody was known at the start: nothing to compare with
      assert.equal(ownerStillSignedIn(null), true);
    } finally {
      rememberSignedInUser(null);
    }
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

/** Source with the comments removed, relative to `src/`. */
const code = (path: string) =>
  readFileSync(join(__dirname, "..", "..", "..", "src", path), "utf8").replace(
    /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
    "",
  );

describe("every queued row names who started the save", () => {
  it("each enqueue function checks and writes the starter", () => {
    const bodies = code("lib/offline/queue-store.ts")
      .split(/^export async function /m)
      .filter((body) => body.startsWith("enqueue"));
    assert.equal(bodies.length, 11);
    for (const body of bodies) {
      const name = body.slice(0, body.indexOf("("));
      assert.match(
        body,
        /prepareEnqueue\(db, input\.id, input\.startedBy\)/,
        name,
      );
      assert.match(body, /owner_user_id, owner_name\)\s*VALUES/, name);
      assert.match(body, /\.\.\.ownerValues\(input\.startedBy\),?\s*\]/, name);
    }
  });

  // the compiler makes every caller pass one; it cannot tell when it was read
  it("no caller reads it at the moment of queueing", () => {
    const callers = [
      "app/aquariums/[id]/measurement.tsx",
      "app/aquariums/new.tsx",
      "app/assets/[id].tsx",
      "app/assets/edit/[id].tsx",
      "app/assets/new.tsx",
      "app/operations-log/group.tsx",
      "app/operations-log/record.tsx",
      "app/service-jobs/new.tsx",
      "app/worksheets/[id].tsx",
      "app/worksheets/new.tsx",
      "components/service-jobs/GeneralMaintenanceSteps.tsx",
      "components/worksheets/MaintenanceSteps.tsx",
    ];
    for (const path of callers) {
      const source = code(path);
      assert.match(source, /const startedBy = saveStarter\(\);/, path);
      assert.doesNotMatch(source, /startedBy: saveStarter\(\)/, path);
      // every read of it is the first statement of a handler, before any await
      for (const match of source.matchAll(/saveStarter\(\)/g))
        assert.match(
          source.slice(0, match.index),
          /=> \{\s*const startedBy = $/,
          path,
        );
    }
  });

  // the screens have no component test: each place that sends the photos of a fresh record has to ask who is signed in
  it("every photo send after a save asks whether the recorder is still there", () => {
    for (const path of [
      "app/assets/[id].tsx",
      "app/assets/new.tsx",
      "app/operations-log/group.tsx",
      "app/operations-log/record.tsx",
      "app/service-jobs/new.tsx",
      "app/worksheets/[id].tsx",
      "app/worksheets/new.tsx",
      "components/service-jobs/GeneralMaintenanceSteps.tsx",
      "components/worksheets/MaintenanceSteps.tsx",
    ])
      assert.match(
        code(path),
        /ownerGone: \(\) => !ownerStillSignedIn\(startedBy\),/,
        path,
      );
    // a chosen sign-out forgets the user before the server is asked, a session that ends by itself before the token goes
    const provider = code("lib/auth/AuthProvider.tsx");
    assert.match(
      provider,
      /rememberSignedInUser\(null\);\s*return authSessionStore\.clearSession\(\);/,
    );
    assert.equal(
      provider.match(/clearSession: forgetSessionAndUser,/g)?.length,
      2,
    );
    assert.match(
      provider,
      /forgetSignedInUser: \(\) => rememberSignedInUser\(null\),/,
    );
  });
});
