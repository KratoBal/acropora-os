import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { DOCUMENT_OWNERS } from "../service-assets/document-store/document-store.js";

import { sumDocumentBytesInUse } from "./document-bytes-in-use.js";
import {
  DOCUMENT_TABLES,
  type DocumentDb,
  type DocumentTable,
  VOLUME_TABLES,
} from "./document-tables.js";

/**
 * THE SHARED TABLE LIST AGREES WITH THE SCHEMA, AND THE QUOTA SUM READS IT.
 *
 * `document-bytes-in-use.spec.ts` already proves the quota covers every table of
 * the shape "sizeBytes and storageKey". This spec proves the OTHER half of the
 * list: that every table the list names exists, that a table the quota skips
 * says why and really has no size column, that the three database-only tables
 * really have no storage key, and that each counted entry sums the table it
 * names (a mislabelled closure would add the wrong table and stay green in a
 * text check).
 */

const SCHEMA = "../../packages/database/prisma/schema.prisma";

function models(): Map<string, string> {
  const schema = readFileSync(SCHEMA, "utf8");
  const found = new Map<string, string>();
  for (const model of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm))
    found.set(model[1]!, model[2] ?? "");
  return found;
}

const delegateOf = (table: string) =>
  table.charAt(0).toLowerCase() + table.slice(1);

describe("the shared document table list", () => {
  /** A control on the search: an empty schema map would let every later check pass on nothing. */
  it("finds the schema it checks against", () => {
    assert.ok(models().size > 100, `models found: ${models().size}`);
    assert.ok(models().has("AssetDocument"));
  });

  it("names a table once, and every name is a model in the schema", () => {
    const names = DOCUMENT_TABLES.map((table) => table.table);
    assert.equal(new Set(names).size, names.length, "a table is listed twice");
    const known = models();
    assert.deepEqual(
      names.filter((name) => !known.has(name)),
      [],
    );
  });

  it("has exactly one volume entry per owner, under the owner's own key", () => {
    assert.deepEqual(
      Object.keys(VOLUME_TABLES).sort(),
      [...DOCUMENT_OWNERS].sort(),
    );
    for (const owner of DOCUMENT_OWNERS)
      assert.equal(VOLUME_TABLES[owner].owner, owner);
  });

  it("names the three database-only tables, and none of them has a storage key", () => {
    const named = DOCUMENT_TABLES.filter(
      (table) => table.placement === "database-only",
    ).map((table) => table.table);
    assert.deepEqual(named.sort(), [
      "CashRegisterFile",
      "IncomingSupplierDocument",
      "ServiceDraftAttachment",
    ]);
    const known = models();
    for (const name of named) {
      const body = known.get(name) ?? "";
      assert.ok(
        !/^\s*\w*[Ss]torageKey\s/m.test(body),
        `${name} has a storage key: it belongs in a volume or inline entry now`,
      );
      assert.ok(
        /^\s*\w+\s+Bytes\??\s/m.test(body),
        `${name} has no Bytes column: it no longer holds bytes in the database`,
      );
    }
  });

  it("explains every table the quota skips, and each really has no size column", () => {
    const known = models();
    const skipped = DOCUMENT_TABLES.filter((table) => !table.quota.counts);
    assert.ok(skipped.length >= 7, "the skipped tables are not found");
    for (const table of skipped) {
      assert.ok(
        !table.quota.counts && table.quota.reason.length > 20,
        `${table.table}: the reason is missing`,
      );
    }
    // the volume tables the quota skips: "no size column" must be TRUE
    for (const table of skipped.filter((t) => t.placement === "volume")) {
      assert.ok(
        !/^\s*sizeBytes\s+Int/m.test(known.get(table.table) ?? ""),
        `${table.table} has sizeBytes: it can be summed, so it should count`,
      );
    }
  });

  it("names the four inline tables: a storage key column, and a size column", () => {
    const known = models();
    const inline = DOCUMENT_TABLES.filter((t) => t.placement === "inline");
    assert.deepEqual(inline.map((t) => t.table).sort(), [
      "CompletionCertificateDocument",
      "ContractDocument",
      "MaintenanceOrderDocument",
      "PartnerOrderDocument",
    ]);
    for (const table of inline) {
      const body = known.get(table.table) ?? "";
      assert.ok(/^\s*sizeBytes\s+Int/m.test(body), `${table.table}: no size`);
      assert.ok(
        /^\s*storageKey\s+String/m.test(body),
        `${table.table}: no key`,
      );
    }
  });

  /**
   * THE SHARED STORE COUNTS ITS OWN ROWS AND ONLY THOSE (t-20261204-dokumodell-tar). Its mirrored rows are left out because their
   * originals count: if one of the copied tables stopped counting (or left the list), leaving the mirror out would hide those
   * bytes from the quota instead of avoiding a double count. And if the filter went, every mirrored file would count twice.
   */
  it("sums the shared store's own rows only, and every table it copies is counted", async () => {
    const entry = DOCUMENT_TABLES.find((t) => t.table === "Document");
    assert.ok(
      entry && entry.placement === "volume",
      "Document is not a volume entry",
    );
    assert.ok(entry.quota.counts, "Document's own rows must count");
    assert.deepEqual(entry.mirrors, [
      "ServiceJobDocument",
      "WorksheetDocument",
      "AssetDocument",
      "PartnerOrderDocument",
    ]);
    for (const original of entry.mirrors ?? []) {
      const copied = DOCUMENT_TABLES.find((t) => t.table === original);
      assert.ok(
        copied?.quota.counts,
        `Document copies ${original}, which does not count toward the quota`,
      );
    }
    const asked: unknown[] = [];
    const db = new Proxy(
      {},
      {
        get: () => ({
          aggregate: async (args: unknown) => {
            asked.push(args);
            return { _sum: { sizeBytes: 0 } };
          },
        }),
      },
    ) as unknown as DocumentDb;
    await entry.quota.bytes(db);
    assert.deepEqual(asked, [
      { where: { mirrored: false }, _sum: { sizeBytes: true } },
    ]);
  });
});

/** A stand-in database: every delegate answers `aggregate` with its own number, and remembers it was asked. */
function standIn(values: Record<string, number>) {
  const asked: string[] = [];
  const db = new Proxy(
    {},
    {
      get: (_target, delegate: string) => ({
        aggregate: async () => {
          asked.push(delegate);
          return { _sum: { sizeBytes: values[delegate] ?? null } };
        },
      }),
    },
  ) as unknown as DocumentDb;
  return { db, asked };
}

describe("the quota sum over the shared list", () => {
  it("asks, for each counted entry, the model the entry names", async () => {
    for (const table of DOCUMENT_TABLES) {
      if (!table.quota.counts) continue;
      const { db, asked } = standIn({});
      await table.quota.bytes(db);
      assert.deepEqual(
        asked,
        [delegateOf(table.table)],
        `${table.table} sums another model`,
      );
    }
  });

  it("adds the counted tables, each once, and none of the skipped ones", async () => {
    const counted = DOCUMENT_TABLES.filter((t) => t.quota.counts);
    const values: Record<string, number> = {};
    // a distinct power of two per counted table: the total names which were added
    counted.forEach((table, index) => {
      values[delegateOf(table.table)] = 2 ** index;
    });
    // skipped tables get a value too, so an accidental call would show in the total
    for (const table of DOCUMENT_TABLES)
      if (!table.quota.counts) values[delegateOf(table.table)] = 2 ** 40;
    const { db, asked } = standIn(values);
    const total = await sumDocumentBytesInUse(DOCUMENT_TABLES, db);
    assert.equal(total, 2 ** counted.length - 1);
    assert.deepEqual(
      asked.sort(),
      counted.map((t) => delegateOf(t.table)).sort(),
    );
  });

  it("counts an empty table as zero, not as a failure", async () => {
    const { db } = standIn({});
    assert.equal(await sumDocumentBytesInUse(DOCUMENT_TABLES, db), 0);
  });

  it("adds exactly the tables it is handed", async () => {
    const one: DocumentTable[] = DOCUMENT_TABLES.filter(
      (t) => t.table === "AssetDocument",
    );
    const { db } = standIn({ assetDocument: 7, worksheetDocument: 100 });
    assert.equal(await sumDocumentBytesInUse(one, db), 7);
  });
});
