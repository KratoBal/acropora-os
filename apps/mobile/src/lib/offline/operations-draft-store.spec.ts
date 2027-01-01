import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DatabaseSync } from "node:sqlite";

import {
  draftIsFresh,
  DRAFT_MAX_AGE_MS,
  entryDraftKey,
  entryFormHasContent,
  parseEntryForm,
  serializeEntryForm,
} from "../operations-log/entry-draft";
import {
  emptyOperationsEntryForm,
  type OperationsEntryForm,
} from "../operations-log/entry-form";
import { applyMigrations, type MigrationDatabase } from "./migrations";
import {
  countUnfinishedDrafts,
  deleteOperationsDraft,
  forgetDraftsOfUser,
  forgetExpiredDrafts,
  loadOperationsDraft,
  saveOperationsDraft,
  type DraftDatabase,
} from "./operations-draft-store";

/*
  A FELBEHAGYOTT RÖGZÍTÉS PISZKOZATA (üzemeltetési napló kiléptetés, acrobot 63711). A mérés a lényeg: a zárolás a képernyőt
  megszünteti, az űrlap állapota (mezők, résztvevők, „Kezdés" ideje ÉS a kiválasztott képek) a lemezről jön vissza.

  MI PIROSIT: ha a visszatöltött űrlap bármelyik mezőben eltér a mentettől (a képek útvonala, a Kezdés ideje Date-ként); ha egy másik
  felhasználó, eszköz vagy sablon látja a piszkozatot; ha a 24 óránál régebbi piszkozat visszajön; ha az üres űrlap piszkozatot hagy; ha
  egy olvashatatlan sor hibát dob a betöltésben vagy félig töltődik be; ha egy elhasaló adatbázis kivételt dob a képernyő felé (a
  piszkozat kényelem, nem ronthat el egy működő rögzítést); ha a törlés után a piszkozat visszajön.
*/

/** VALÓDI SQLite (a node beépítettje), a VALÓDI lépésekkel: a tábla és az SQL együtt mérődik, nem külön-külön. */
async function realDatabase(): Promise<{
  db: DatabaseSync;
  draft: DraftDatabase;
}> {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE sync_queue (
    id TEXT PRIMARY KEY NOT NULL,
    operation TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  );`);
  const migrations: MigrationDatabase = {
    execAsync: async (source) => {
      db.exec(source);
    },
    getFirstAsync: async <T>(source: string) =>
      (db.prepare(source).get() as T | undefined) ?? null,
    getAllAsync: async <T>(source: string) => db.prepare(source).all() as T[],
  };
  await applyMigrations(migrations);
  const draft: DraftDatabase = {
    runAsync: async (sql, params) => db.prepare(sql).run(...params),
    getFirstAsync: async <T>(sql: string, params: (string | number)[]) =>
      (db.prepare(sql).get(...params) as T | undefined) ?? null,
  };
  return { db, draft };
}

const NOW = new Date("2026-11-30T20:00:00.000Z");
const KEY = entryDraftKey("user-1", "asset-1", "template-1");

function filledForm(): OperationsEntryForm {
  return {
    startedAt: new Date("2026-11-30T19:20:00.000Z"),
    values: { "field:ph": "7,4", "field:ok": true, "field:note": "" },
    participantIds: ["user-2", "user-3"],
    anomaly: true,
    anomalyNote: "A szűrő nyomása magas volt",
    internalNote: "",
    photos: {
      "field:before": [
        {
          uri: "file:///cache/ImagePicker/aaa.jpg",
          name: "aaa.jpg",
          type: "image/jpeg",
        },
        {
          uri: "file:///cache/ImagePicker/bbb.png",
          name: "bbb.png",
          type: "image/png",
        },
      ],
      "field:after": [
        {
          uri: "file:///cache/ImagePicker/ccc.jpg",
          name: "ccc.jpg",
          type: "image/jpeg",
        },
      ],
    },
  };
}

describe("a piszkozat táblája a valódi lépésekkel", () => {
  it("POZITÍV KONTROLL: a lépések után a tábla létezik, és a mentés beleír", async () => {
    const { db, draft } = await realDatabase();
    assert.equal(
      await saveOperationsDraft(draft, KEY, filledForm(), NOW),
      true,
    );
    const rows = db
      .prepare("SELECT draft_key FROM operations_entry_drafts")
      .all() as { draft_key: string }[];
    assert.deepEqual(
      rows.map((row) => row.draft_key),
      [KEY],
    );
  });
});

describe("zárolás és feloldás: az űrlap a lemezről jön vissza", () => {
  it("MINDEN mező megvan, a fotók útvonalával és a Kezdés idejével együtt", async () => {
    const { draft } = await realDatabase();
    const before = filledForm();
    await saveOperationsDraft(draft, KEY, before, NOW);
    // a zárolás: a képernyő és az állapota megszűnt; csak a lemez maradt
    const after = await loadOperationsDraft(
      draft,
      KEY,
      new Date(NOW.getTime() + 40 * 60 * 1000),
    );
    assert.deepEqual(after, before);
    assert.ok(after?.startedAt instanceof Date);
    assert.equal(after?.startedAt?.toISOString(), "2026-11-30T19:20:00.000Z");
    assert.deepEqual(
      after?.photos["field:before"]?.map((file) => file.uri),
      [
        "file:///cache/ImagePicker/aaa.jpg",
        "file:///cache/ImagePicker/bbb.png",
      ],
    );
    assert.equal(after?.photos["field:after"]?.length, 1);
  });

  it("egy újabb mentés felülírja az előzőt (egy sor kulcsonként)", async () => {
    const { db, draft } = await realDatabase();
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    const changed = { ...filledForm(), internalNote: "Kész a visszamosás" };
    await saveOperationsDraft(draft, KEY, changed, NOW);
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM operations_entry_drafts")
          .get() as {
          n: number;
        }
      ).n,
      1,
    );
    assert.equal(
      (await loadOperationsDraft(draft, KEY, NOW))?.internalNote,
      "Kész a visszamosás",
    );
  });
});

describe("kié a piszkozat", () => {
  it("más felhasználó, más eszköz és más sablon nem látja", async () => {
    const { draft } = await realDatabase();
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    for (const other of [
      entryDraftKey("user-2", "asset-1", "template-1"),
      entryDraftKey("user-1", "asset-2", "template-1"),
      entryDraftKey("user-1", "asset-1", "template-2"),
    ])
      assert.equal(await loadOperationsDraft(draft, other, NOW), null, other);
    assert.notEqual(await loadOperationsDraft(draft, KEY, NOW), null);
  });
});

describe("mikor nincs piszkozat", () => {
  it("a 24 óránál régebbi nem tér vissza, és a sora törlődik", async () => {
    const { db, draft } = await realDatabase();
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    const late = new Date(NOW.getTime() + DRAFT_MAX_AGE_MS + 1000);
    assert.equal(await loadOperationsDraft(draft, KEY, late), null);
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM operations_entry_drafts")
          .get() as {
          n: number;
        }
      ).n,
      0,
    );
    // ISMERT POZITÍV KONTROLL: ugyanez a piszkozat a határ előtt még visszajön
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    assert.notEqual(
      await loadOperationsDraft(
        draft,
        KEY,
        new Date(NOW.getTime() + DRAFT_MAX_AGE_MS - 1000),
      ),
      null,
    );
  });

  it("az üres űrlap nem hagy piszkozatot, és törli a korábbit", async () => {
    const { db, draft } = await realDatabase();
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    await saveOperationsDraft(draft, KEY, emptyOperationsEntryForm(), NOW);
    assert.equal(await loadOperationsDraft(draft, KEY, NOW), null);
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM operations_entry_drafts")
          .get() as {
          n: number;
        }
      ).n,
      0,
    );
  });

  it("a törlés után a piszkozat nem jön vissza (sikeres mentés, sorba tétel, Mégse)", async () => {
    const { draft } = await realDatabase();
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    assert.equal(await deleteOperationsDraft(draft, KEY), true);
    assert.equal(await loadOperationsDraft(draft, KEY, NOW), null);
  });

  it("az olvashatatlan vagy régi alakú sor üres űrlapot ad, nem hibát, és törlődik", async () => {
    const { db, draft } = await realDatabase();
    for (const payload of [
      "{nem json",
      JSON.stringify({ version: 2 }),
      JSON.stringify({
        ...JSON.parse(serializeEntryForm(filledForm())),
        startedAt: "nem idő",
      }),
      JSON.stringify({
        ...JSON.parse(serializeEntryForm(filledForm())),
        photos: { x: [{ uri: 1 }] },
      }),
    ]) {
      db.prepare(
        "INSERT OR REPLACE INTO operations_entry_drafts (draft_key, payload_json, saved_at) VALUES (?, ?, ?)",
      ).run(KEY, payload, NOW.toISOString());
      assert.equal(await loadOperationsDraft(draft, KEY, NOW), null, payload);
      assert.equal(
        (
          db
            .prepare("SELECT COUNT(*) AS n FROM operations_entry_drafts")
            .get() as {
            n: number;
          }
        ).n,
        0,
      );
    }
  });
});

describe("az elhasaló adatbázis nem dob a képernyő felé", () => {
  it("a mentés false-t, a betöltés null-t, a törlés false-t ad", async () => {
    const broken: DraftDatabase = {
      runAsync: async () => {
        throw new Error("database is locked");
      },
      getFirstAsync: async () => {
        throw new Error("database is locked");
      },
    };
    assert.equal(
      await saveOperationsDraft(broken, KEY, filledForm(), NOW),
      false,
    );
    assert.equal(await loadOperationsDraft(broken, KEY, NOW), null);
    assert.equal(await deleteOperationsDraft(broken, KEY), false);
  });
});

describe("a tiszta rész", () => {
  it("üres a névleges űrlap és az, amelyen csak üres vagy hamis érték áll; minden más tartalom", () => {
    assert.equal(entryFormHasContent(emptyOperationsEntryForm()), false);
    assert.equal(
      entryFormHasContent({
        ...emptyOperationsEntryForm(),
        values: { a: "", b: false },
        photos: { f: [] },
        anomalyNote: "  ",
      }),
      false,
    );
    const base = emptyOperationsEntryForm();
    for (const form of [
      { ...base, startedAt: NOW },
      { ...base, values: { a: "1" } },
      { ...base, values: { a: true } },
      { ...base, participantIds: ["x"] },
      { ...base, anomaly: true },
      { ...base, internalNote: "x" },
      {
        ...base,
        photos: {
          f: [{ uri: "file:///a.jpg", name: "a.jpg", type: "image/jpeg" }],
        },
      },
    ])
      assert.equal(entryFormHasContent(form), true);
  });

  it("a frissesség határa: a jövőbeli vagy érthetetlen idő nem friss", () => {
    assert.equal(draftIsFresh(NOW.toISOString(), NOW), true);
    assert.equal(
      draftIsFresh(new Date(NOW.getTime() + 60_000).toISOString(), NOW),
      false,
    );
    assert.equal(draftIsFresh("holnap", NOW), false);
  });

  it("a sorosítás körbe ér, és a kulcs a felhasználót, az eszközt és a sablont hordozza", () => {
    assert.deepEqual(
      parseEntryForm(serializeEntryForm(filledForm())),
      filledForm(),
    );
    assert.equal(KEY, "operations-entry:user-1:asset-1:template-1");
  });
});

describe("the drafts at the end of a session", () => {
  const OTHER = entryDraftKey("user-2", "asset-1", "template-1");
  const LATER = new Date(NOW.getTime() + DRAFT_MAX_AGE_MS + 1);

  it("counts and drops only the signing-out user's drafts", async () => {
    const { draft } = await realDatabase();
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    await saveOperationsDraft(draft, OTHER, filledForm(), NOW);
    assert.equal(await countUnfinishedDrafts(draft, "user-1", NOW), 1);
    await forgetDraftsOfUser(draft, "user-1");
    assert.equal(await countUnfinishedDrafts(draft, "user-1", NOW), 0);
    assert.equal(await countUnfinishedDrafts(draft, "user-2", NOW), 1);
  });

  it("does not ask about a draft that would never be restored", async () => {
    const { draft } = await realDatabase();
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    assert.equal(await countUnfinishedDrafts(draft, "user-1", LATER), 0);
  });

  it("the shared cleanup drops the expired drafts only", async () => {
    const { draft } = await realDatabase();
    await saveOperationsDraft(draft, KEY, filledForm(), NOW);
    await saveOperationsDraft(draft, OTHER, filledForm(), LATER);
    await forgetExpiredDrafts(draft, LATER);
    assert.equal(await loadOperationsDraft(draft, KEY, NOW), null);
    assert.notEqual(await loadOperationsDraft(draft, OTHER, LATER), null);
  });
});
