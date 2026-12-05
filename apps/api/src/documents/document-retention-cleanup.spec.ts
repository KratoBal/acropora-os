import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  DocumentKey,
  DocumentStore,
} from "../service-assets/document-store/document-store.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";

import type { RetentionRow } from "./document-retention.js";
import {
  APPLY_ENV,
  applyRetentionCleanup,
  cleanupMode,
} from "./document-retention-cleanup.js";
import { main } from "./document-retention-cleanup.cli.js";

/**
 * THE RETENTION CLEANUP'S SWITCH AND ITS ORDER OF STEPS, WITHOUT A DATABASE (task t-20261205-dokumodell-torlo).
 *
 * The stand-in database below knows exactly what the cleanup asks of it: the `Document` row, its links, the four original tables,
 * the mirror trigger (an original's delete takes the copy, unless a test turns the trigger off), the audit row, and a rollback
 * when the transaction throws. What it cannot know is Postgres itself (the locks, the CHECKs, the real trigger): the integration
 * spec measures those. What this file measures is the decision and the order: what is asked again under the lock, what is deleted
 * where, that the file goes only after the commit, and what the exit code says.
 */

type Table =
  | "ServiceJobDocument"
  | "WorksheetDocument"
  | "AssetDocument"
  | "PartnerOrderDocument";

interface FakeDocument {
  mirrored: boolean;
  retentionClass: string | null;
  retentionUntil: Date | null;
  retentionHoldAt: Date | null;
  retentionHoldReason: string | null;
  storageKey: string | null;
  sizeBytes: number;
  kind: string;
}

interface State {
  documents: Map<string, FakeDocument>;
  links: Map<string, { ownerType: string; ownerId: string; role: string }[]>;
  originals: Map<
    string,
    { table: Table; ownerId: string; storageKey: string | null }
  >;
  audit: { entityId: string; action: string; metadata: unknown }[];
}

const clone = (state: State): State => ({
  documents: new Map([...state.documents].map(([id, row]) => [id, { ...row }])),
  links: new Map([...state.links].map(([id, l]) => [id, [...l]])),
  originals: new Map([...state.originals].map(([id, row]) => [id, { ...row }])),
  audit: [...state.audit],
});

function fakeDb(events: string[]) {
  let state: State = {
    documents: new Map(),
    links: new Map(),
    originals: new Map(),
    audit: [],
  };
  const options = { triggerWorks: true, failOn: null as string | null };

  const deleteOriginal = (table: Table) => ({
    delete: async ({ where }: { where: { id: string } }) => {
      const row = state.originals.get(where.id);
      if (!row || row.table !== table) throw new Error("no such row");
      if (options.failOn === where.id) throw new Error("database down");
      state.originals.delete(where.id);
      if (options.triggerWorks) {
        state.documents.delete(where.id);
        state.links.delete(where.id);
      }
      return { id: where.id };
    },
  });

  const tx = {
    document: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = state.documents.get(where.id);
        return row ? { mirrored: row.mirrored } : null;
      },
      count: async ({ where }: { where: { id: string } }) =>
        state.documents.has(where.id) ? 1 : 0,
      delete: async ({ where }: { where: { id: string } }) => {
        if (options.failOn === where.id) throw new Error("database down");
        state.documents.delete(where.id);
        state.links.delete(where.id);
        return { id: where.id };
      },
    },
    documentLink: {
      findMany: async ({ where }: { where: { documentId: string } }) =>
        state.links.get(where.documentId) ?? [],
    },
    auditLog: {
      create: async ({
        data,
      }: {
        data: { entityId: string; action: string; metadata: unknown };
      }) => {
        state.audit.push(data);
        return { id: `audit-${state.audit.length}` };
      },
    },
    serviceJobDocument: deleteOriginal("ServiceJobDocument"),
    worksheetDocument: deleteOriginal("WorksheetDocument"),
    assetDocument: deleteOriginal("AssetDocument"),
    partnerOrderDocument: deleteOriginal("PartnerOrderDocument"),
    $queryRaw: async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ): Promise<unknown[]> => {
      const text = strings.join("?");
      const id = values[0] as string;
      assert.match(text, /FOR UPDATE/, "every read under the cleanup locks");
      events.push(`lock:${/FROM "(\w+)"/.exec(text)![1]}:${id}`);
      if (text.includes('FROM "Document"')) {
        const row = state.documents.get(id);
        return row ? [row] : [];
      }
      const original = state.originals.get(id);
      return original && text.includes(`FROM "${original.table}"`)
        ? [{ ownerId: original.ownerId, storageKey: original.storageKey }]
        : [];
    },
  };

  const db = {
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
      const saved = clone(state);
      try {
        const result = await fn(tx);
        events.push("commit");
        return result;
      } catch (cause) {
        state = saved;
        events.push("rollback");
        throw cause;
      }
    },
  };
  return {
    db: db as never,
    options,
    state: () => state,
  };
}

const PAST = new Date("2026-01-01T00:00:00Z");
const NOW = new Date("2026-12-05T10:00:00Z");

const expired = (
  id: string,
  links: RetentionRow["links"] = [],
): RetentionRow => ({
  id,
  kind: "INCOMING",
  sizeBytes: 10,
  retentionClass: "TRANSIENT",
  retentionUntil: PAST,
  retentionHoldAt: null,
  retentionHoldReason: null,
  links,
});

const fakeDocument = (over: Partial<FakeDocument> = {}): FakeDocument => ({
  mirrored: false,
  retentionClass: "TRANSIENT",
  retentionUntil: PAST,
  retentionHoldAt: null,
  retentionHoldReason: null,
  storageKey: null,
  sizeBytes: 10,
  kind: "INCOMING",
  ...over,
});

/** A store that records each delete in the shared event list, so a test can see it came after the commit. */
function recordingStore(
  events: string[],
  answer: (key: DocumentKey) => boolean = () => true,
): DocumentStore {
  const inner = new InMemoryDocumentStore();
  return Object.assign(Object.create(inner) as DocumentStore, {
    delete: async (key: DocumentKey) => {
      events.push(`file:${key.owner}/${key.ownerId}/${key.documentId}`);
      return answer(key);
    },
  });
}

describe("A takarito kapcsoloja", () => {
  it("kapcsolo nelkul szaraz, a kornyezeti valtozotol sem", () => {
    assert.deepEqual(cleanupMode([], {}), { mode: "dry" });
    assert.deepEqual(cleanupMode([], { [APPLY_ENV]: "1" }), { mode: "dry" });
  });

  it("a --apply egymagaban elutasitva, es a 1-en kivul semmi nem engedely", () => {
    for (const value of [undefined, "", "true", "yes", "0", " 1"]) {
      const mode = cleanupMode(
        ["--apply"],
        value === undefined ? {} : { [APPLY_ENV]: value },
      );
      assert.equal(mode.mode, "refused", String(value));
    }
  });

  it("a ketto egyutt torol", () => {
    assert.deepEqual(cleanupMode(["--apply"], { [APPLY_ENV]: "1" }), {
      mode: "apply",
    });
  });
});

describe("A takarito parancs", () => {
  it("--apply engedely nelkul 3-mal all meg, es a sorokat sem olvassa", async () => {
    let read = false;
    const code = await main(["--apply"], () => undefined, {
      env: {},
      fetchAttachments: async () => [],
      fetchRows: async () => {
        read = true;
        return [];
      },
    });
    assert.equal(code, 3);
    assert.equal(read, false);
  });

  it("szaraz futasban listaz, 1-gyel jelez, es az adatbazishoz meg a tarolohoz nem nyul", async () => {
    let output = "";
    const code = await main([], (text) => (output += text), {
      env: { [APPLY_ENV]: "1" },
      fetchAttachments: async () => [],
      fetchRows: async () => [expired("d1")],
      now: () => NOW,
      db: {
        $transaction: () => {
          throw new Error("a szaraz futas tranzakciot nyitott");
        },
      } as never,
      store: {
        delete: () => {
          throw new Error("a szaraz futas fajlt torolt");
        },
      } as never,
    });
    assert.equal(code, 1, output);
    assert.match(output, /ELVINNE d1\b/);
    assert.match(output, /semmi nem torlodott/);
  });

  it("a lekerdezes hibaja 2", async () => {
    const code = await main([], () => undefined, {
      fetchAttachments: async () => [],
      fetchRows: async () => {
        throw new Error("nincs adatbazis");
      },
    });
    assert.equal(code, 2);
  });

  it("eles futasban torol, es 0-val ter vissza, ha minden ment", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    fake.state().documents.set("own", fakeDocument());
    let output = "";
    const code = await main(["--apply"], (text) => (output += text), {
      env: { [APPLY_ENV]: "1" },
      fetchAttachments: async () => [],
      fetchRows: async () => [expired("own")],
      now: () => NOW,
      db: fake.db,
      store: recordingStore(events),
    });
    assert.equal(code, 0, output);
    assert.match(
      output,
      /TOROLVE {3}own \(sajat dokumentum, bajtok a sorban\)/,
    );
    assert.match(output, /torolve: 1, maradt .*: 0, hiba: 0, arva fajl: 0/);
  });
});

describe("A takarito eles aga", () => {
  it("a sajat dokumentumot maga torli, a linkjeivel, audit-sorral, a fajlt a commit UTAN", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    fake
      .state()
      .documents.set("own", fakeDocument({ storageKey: "documents/own/own" }));
    fake
      .state()
      .links.set("own", [
        { ownerType: "AQUARIUM", ownerId: "aq1", role: "OTHER" },
      ]);
    const result = await applyRetentionCleanup([expired("own")], {
      db: fake.db,
      store: recordingStore(events),
      volumeEnabled: true,
      now: NOW,
    });
    assert.equal(result.removed, 1, result.lines.join("\n"));
    assert.equal(fake.state().documents.has("own"), false);
    assert.equal(fake.state().links.has("own"), false);
    assert.deepEqual(events, [
      "lock:Document:own",
      "commit",
      "file:document/own/own",
    ]);
    const [audit] = fake.state().audit;
    assert.equal(audit!.entityId, "own");
    assert.equal(audit!.action, "document.retention_removed");
    assert.deepEqual((audit!.metadata as { links: string[] }).links, [
      "AQUARIUM:aq1:OTHER",
    ]);
  });

  it("a tukrot az eredeti tablajabol torli (a trigger viszi a Document-et), elobb az eredetit zarolja, a fajl a gazda kulcsa alatt", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    const cases: [Table, string, string][] = [
      ["ServiceJobDocument", "job1", "service-job"],
      ["WorksheetDocument", "ws1", "worksheet"],
      ["AssetDocument", "as1", "asset"],
    ];
    for (const [table, ownerId, owner] of cases) {
      const id = `m-${owner}`;
      fake.state().documents.set(id, fakeDocument({ mirrored: true }));
      fake.state().originals.set(id, {
        table,
        ownerId,
        storageKey: null,
      });
    }
    const result = await applyRetentionCleanup(
      cases.map(([, , owner]) => expired(`m-${owner}`)),
      {
        db: fake.db,
        store: recordingStore(events),
        volumeEnabled: true,
        now: NOW,
      },
    );
    assert.equal(result.removed, 3, result.lines.join("\n"));
    assert.equal(fake.state().originals.size, 0);
    assert.equal(fake.state().documents.size, 0);
    // the original is locked before the Document, the host deletions' order
    const jobLocks = events.filter((e) => e.endsWith(":m-service-job"));
    assert.deepEqual(jobLocks, [
      "lock:ServiceJobDocument:m-service-job",
      "lock:Document:m-service-job",
    ]);
    for (const line of result.lines) assert.match(line, /^ {2}TOROLVE /, line);
  });

  it("a tukor fajlja a gazda kulcsa alatt megy, a commit utan", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    fake.state().documents.set("m1", fakeDocument({ mirrored: true }));
    fake.state().originals.set("m1", {
      table: "ServiceJobDocument",
      ownerId: "job1",
      storageKey: "service-jobs/job1/m1",
    });
    const result = await applyRetentionCleanup([expired("m1")], {
      db: fake.db,
      store: recordingStore(events),
      volumeEnabled: true,
      now: NOW,
    });
    assert.equal(result.removed, 1, result.lines.join("\n"));
    assert.deepEqual(events.slice(-2), ["commit", "file:service-job/job1/m1"]);
  });

  it("ha a listazas utan visszatartas kerult ra, zar alatt ujraellenorizve marad, es semmi nem torlodik", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    // the list (the argument) is the stale snapshot; the database has the hold
    fake.state().documents.set(
      "held",
      fakeDocument({
        retentionHoldAt: NOW,
        retentionHoldReason: "ado-ellenorzes",
        storageKey: "documents/held/held",
      }),
    );
    fake
      .state()
      .documents.set(
        "moved",
        fakeDocument({ retentionUntil: new Date("2030-01-01T00:00:00Z") }),
      );
    const result = await applyRetentionCleanup(
      [expired("held"), expired("moved")],
      {
        db: fake.db,
        store: recordingStore(events),
        volumeEnabled: true,
        now: NOW,
      },
    );
    assert.equal(result.removed, 0);
    assert.equal(result.kept, 2);
    assert.equal(fake.state().documents.size, 2);
    assert.equal(fake.state().audit.length, 0);
    assert.equal(events.filter((e) => e.startsWith("file:")).length, 0);
    assert.match(result.lines[0]!, /MARAD {5}held: zar alatt .*ado-ellenorzes/);
    assert.match(result.lines[1]!, /MARAD {5}moved: zar alatt .*2030-01-01/);
  });

  it("nem torli a sort, ha a fajlt nem tudna torolni: rossz alaku kulcs, kikapcsolt tarolo, megrendeles-tukor kulccsal", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    fake
      .state()
      .documents.set(
        "oddkey",
        fakeDocument({ storageKey: "regi/elrendezes/oddkey" }),
      );
    fake.state().documents.set("order", fakeDocument({ mirrored: true }));
    fake.state().originals.set("order", {
      table: "PartnerOrderDocument",
      ownerId: "o1",
      storageKey: "valahol/o1/order",
    });
    const first = await applyRetentionCleanup(
      [expired("oddkey"), expired("order")],
      {
        db: fake.db,
        store: recordingStore(events),
        volumeEnabled: true,
        now: NOW,
      },
    );
    assert.equal(first.kept, 2, first.lines.join("\n"));
    assert.match(first.lines[0]!, /nem a mai elrendezes szerint/);
    assert.match(first.lines[1]!, /PartnerOrderDocument .*nincs konyvtara/);

    fake
      .state()
      .documents.set(
        "volumeoff",
        fakeDocument({ storageKey: "documents/volumeoff/volumeoff" }),
      );
    const second = await applyRetentionCleanup([expired("volumeoff")], {
      db: fake.db,
      store: recordingStore(events),
      volumeEnabled: false,
      now: NOW,
    });
    assert.equal(second.kept, 1);
    assert.match(second.lines[0]!, /DOCUMENT_STORE_ROOT/);
    assert.equal(fake.state().documents.size, 3);
    assert.equal(fake.state().originals.size, 1);
    assert.equal(events.filter((e) => e.startsWith("file:")).length, 0);
  });

  it("a megrendeles-tukor a sorban tartott bajtokkal torolheto", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    fake.state().documents.set("order", fakeDocument({ mirrored: true }));
    fake.state().originals.set("order", {
      table: "PartnerOrderDocument",
      ownerId: "o1",
      storageKey: null,
    });
    const result = await applyRetentionCleanup([expired("order")], {
      db: fake.db,
      store: recordingStore(events),
      volumeEnabled: true,
      now: NOW,
    });
    assert.equal(result.removed, 1, result.lines.join("\n"));
    assert.equal(fake.state().originals.size, 0);
  });

  it("ha a tukor-trigger nem vitte el a Document-et, visszagorget: az eredeti sor es a fajl marad, HIBA", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    fake.options.triggerWorks = false;
    fake.state().documents.set("m1", fakeDocument({ mirrored: true }));
    fake.state().originals.set("m1", {
      table: "AssetDocument",
      ownerId: "as1",
      storageKey: "assets/as1/m1",
    });
    const result = await applyRetentionCleanup([expired("m1")], {
      db: fake.db,
      store: recordingStore(events),
      volumeEnabled: true,
      now: NOW,
    });
    assert.equal(result.failed, 1);
    assert.match(result.lines[0]!, /HIBA {6}m1: .*tukor-trigger nem futott/);
    assert.equal(fake.state().originals.has("m1"), true);
    assert.equal(fake.state().documents.has("m1"), true);
    assert.equal(fake.state().audit.length, 0);
    assert.ok(events.includes("rollback"));
    assert.equal(events.filter((e) => e.startsWith("file:")).length, 0);
  });

  it("egy dokumentum hibaja az ove: a futas megy tovabb, es a parancs 1-gyel jelez", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    fake.options.failOn = "bad";
    fake.state().documents.set("bad", fakeDocument());
    fake.state().documents.set("good", fakeDocument());
    let output = "";
    const code = await main(["--apply"], (text) => (output += text), {
      env: { [APPLY_ENV]: "1" },
      fetchAttachments: async () => [],
      fetchRows: async () => [expired("bad"), expired("good")],
      now: () => NOW,
      db: fake.db,
      store: recordingStore(events),
    });
    assert.equal(code, 1, output);
    assert.match(output, /HIBA {6}bad: .*database down/);
    assert.match(output, /TOROLVE {3}good\b/);
    assert.equal(fake.state().documents.has("bad"), true);
  });

  it("ha a fajl torlese nem sikerult, a sor torolve marad, ARVA sor, es a parancs 1", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    fake
      .state()
      .documents.set("own", fakeDocument({ storageKey: "documents/own/own" }));
    let output = "";
    const code = await main(["--apply"], (text) => (output += text), {
      env: { [APPLY_ENV]: "1", DOCUMENT_STORE_ROOT: "/nem-letezo" },
      fetchAttachments: async () => [],
      fetchRows: async () => [expired("own")],
      now: () => NOW,
      db: fake.db,
      store: recordingStore(events, () => false),
    });
    assert.equal(code, 1, output);
    assert.match(output, /ARVA {6}own \(sajat dokumentum\): a sor torolve/);
    assert.equal(fake.state().documents.has("own"), false);
  });

  it("csak a szaraz lista ELVINNE sorait nezi: a nem lejart sorhoz nem nyul", async () => {
    const events: string[] = [];
    const fake = fakeDb(events);
    const keep: RetentionRow = {
      ...expired("keep"),
      retentionClass: "HOST_LIFETIME",
      retentionUntil: null,
    };
    fake.state().documents.set("keep", fakeDocument());
    const result = await applyRetentionCleanup([keep], {
      db: fake.db,
      store: recordingStore(events),
      volumeEnabled: true,
      now: NOW,
    });
    assert.equal(result.removed + result.kept + result.failed, 0);
    assert.deepEqual(events, []);
  });
});
