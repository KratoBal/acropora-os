import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  AQUARIUM_DOCUMENT_ROLES,
  PARTNER_DOCUMENT_ROLES,
  SOURCING_ITEM_DOCUMENT_ROLES,
  SUPPLIER_DOCUMENT_ROLES,
} from "@acropora/types";

import {
  DATED_RETENTION_CLASSES,
  RETENTION_CLASSES,
} from "./document-retention.js";

/**
 * THE SQL SIDE OF THE RETENTION CLASS AGREES WITH THE CODE SIDE (task t-20261204-dokumodell-leltar, plan step 3).
 *
 * Three things live in SQL and must not drift from the code and the schema, and a drift here is silent in production:
 *
 *   1. `document_retention_class_for` names EVERY value of the three original type enums. A value with no line is not an error at
 *      run time: the mirror writes NULL (keep), so a new invoice type would be kept without anyone having decided it. A line that
 *      says NULL is a decision (the owner has not decided) and passes; a missing line fails here.
 *   2. The function hands out a DATED class only where the owner decided one (`DECIDED_DATED`): a dated class anywhere else would
 *      start an expiry clock nobody approved. Since t-20261205-dokumodell-torlo (c2, Balázs 2026-12-05, memories 3007 and 3008) the
 *      documents that support an invoice are ACCOUNTING_8Y; nothing else is dated.
 *   3. The CHECK vocabulary of `Document.retentionClass` is the code's `RETENTION_CLASSES`, and the CHECK that allows a date is the
 *      code's `DATED_RETENTION_CLASSES`.
 *
 * It reads TEXT, no database: the enum values from `schema.prisma`, the rest from the newest migration that defines each part. That
 * the SQL applies and the constraints bite is the CI's `prisma migrate deploy` and `document-retention.integration.spec.ts`.
 */

const prisma = new URL(
  "../../../../packages/database/prisma/",
  import.meta.url,
);

const OWNER_ENUMS = {
  ASSET: "AssetDocumentType",
  WORKSHEET: "WorksheetDocumentType",
  SERVICE_JOB: "ServiceJobDocumentType",
  // the partner order's documents, mirrored since step 2 (acrobot 66325)
  ORDER: "PartnerOrderDocumentStep",
} as const;

/**
 * THE STORE'S OWN OWNERS AND THEIR ROLES (step 2, t-20261204-dokumodell-tar). Their roles are not a database enum but a code
 * constant (the upload DTO validates against it), so the list comes from there. Each slice adds its owner here, in the PR that
 * adds its lines to the function.
 */
const OWNED_ROLES: Record<string, readonly string[]> = {
  AQUARIUM: AQUARIUM_DOCUMENT_ROLES,
  SUPPLIER: SUPPLIER_DOCUMENT_ROLES,
  PARTNER: PARTNER_DOCUMENT_ROLES,
  SOURCING_REQUEST_ITEM: SOURCING_ITEM_DOCUMENT_ROLES,
};

export function enumValues(schema: string, name: string): string[] {
  const match = new RegExp(`enum ${name} \\{([\\s\\S]*?)\\n\\}`).exec(schema);
  if (!match) throw new Error(`enum ${name} not found in the schema`);
  return match[1]!
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//"))
    .map((line) => line.split(/\s+/)[0]!);
}

interface Migration {
  name: string;
  sql: string;
}

export function newestDefining(
  migrations: readonly Migration[],
  marker: string,
): Migration {
  const defining = migrations
    .filter((m) => m.sql.includes(marker))
    .sort((a, b) => a.name.localeCompare(b.name));
  const last = defining[defining.length - 1];
  if (!last) throw new Error(`no migration defines ${marker}`);
  return last;
}

/** `WHEN 'OWNER:ROLE' THEN NULL | 'CLASS'` lines of the function body: key to class (null for a decided NULL). */
export function classLines(sql: string): Map<string, string | null> {
  const start = sql.indexOf('FUNCTION "document_retention_class_for"');
  if (start === -1) throw new Error("the function is not in this migration");
  const body = sql.slice(start);
  const end = body.indexOf("$$;");
  const lines = new Map<string, string | null>();
  for (const m of body
    .slice(0, end === -1 ? undefined : end)
    .matchAll(/WHEN '([A-Z_]+:[A-Z_]+)' THEN (NULL|'([A-Z0-9_]+)')/g))
    lines.set(m[1]!, m[3] ?? null);
  return lines;
}

/** The literals inside `IN (...)` of the named CHECK. */
export function checkList(sql: string, constraint: string): string[] {
  const start = sql.indexOf(`CONSTRAINT "${constraint}"`);
  if (start === -1) throw new Error(`no ${constraint} in this migration`);
  const body = sql.slice(start);
  const end = body.indexOf(";");
  const inside = /IN \(([^)]*)\)/.exec(
    body.slice(0, end === -1 ? undefined : end),
  );
  if (!inside) throw new Error(`${constraint} has no IN list`);
  return [...inside[1]!.matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]!);
}

/**
 * THE PAIRS THE OWNER GAVE A DATED CLASS, AND WHICH (c2, Balázs 2026-12-05: "8 ev es az irat keltetol"). A new dated line in the
 * function needs a line here too, in the same PR, so the review sees the decision it rests on.
 */
const DECIDED_DATED: Record<string, string> = {
  "WORKSHEET:SIGNED_SHEET": "ACCOUNTING_8Y",
  "ORDER:SIGNED_ORDER_FORM": "ACCOUNTING_8Y",
  "ORDER:COMPLETION": "ACCOUNTING_8Y",
  "ORDER:SIGNED_COMPLETION": "ACCOUNTING_8Y",
  "ORDER:INVOICE": "ACCOUNTING_8Y",
  "SUPPLIER:CONTRACT": "ACCOUNTING_8Y",
  "PARTNER:CONTRACT": "ACCOUNTING_8Y",
};

describe("the SQL side of the retention class", () => {
  const schema = readFileSync(new URL("schema.prisma", prisma), "utf8");
  const migrations: Migration[] = readdirSync(new URL("migrations/", prisma), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      name: entry.name,
      sql: readFileSync(
        new URL(`migrations/${entry.name}/migration.sql`, prisma),
        "utf8",
      ),
    }));
  const fn = newestDefining(
    migrations,
    'FUNCTION "document_retention_class_for"',
  );
  const lines = classLines(fn.sql);

  it("the function has a line, class or decided NULL, for every original type", () => {
    assert.ok(lines.size >= 12, `the function was read (${lines.size} lines)`);
    for (const [owner, name] of Object.entries(OWNER_ENUMS)) {
      const values = enumValues(schema, name);
      assert.ok(values.length >= 2, `${name} was read (not an empty list)`);
      assert.deepEqual(
        values.filter((value) => !lines.has(`${owner}:${value}`)),
        [],
        `${name}, ${fn.name}: a value with no line is kept silently`,
      );
    }
  });

  it("no line of the function names a class that does not exist, and a dated class only where the owner decided it", () => {
    for (const [key, cls] of lines) {
      if (cls === null) continue;
      assert.ok(
        (RETENTION_CLASSES as readonly string[]).includes(cls),
        `${key} gives ${cls}, which is not in the vocabulary`,
      );
      if ((DATED_RETENTION_CLASSES as readonly string[]).includes(cls))
        assert.equal(
          DECIDED_DATED[key],
          cls,
          `${key} gives the dated class ${cls}, which the owner did not decide for it`,
        );
    }
  });

  it("every decided dated pair has exactly its class in the function", () => {
    for (const [key, cls] of Object.entries(DECIDED_DATED))
      assert.equal(lines.get(key), cls, `${fn.name}: ${key}`);
  });

  it("the function has a line for every role of the store's own owners", () => {
    for (const [owner, roles] of Object.entries(OWNED_ROLES)) {
      // not empty: a sourcing item has one role (PHOTO), so the bound is 1, not 2
      assert.ok(roles.length >= 1, `${owner}: the roles were read`);
      assert.deepEqual(
        roles.filter((role) => !lines.has(`${owner}:${role}`)),
        [],
        `${owner}, ${fn.name}: a role with no line is kept silently`,
      );
    }
  });

  it("the function never gives a line to a pair that is not an original type or an own owner's role", () => {
    const known = new Set([
      ...Object.entries(OWNER_ENUMS).flatMap(([owner, name]) =>
        enumValues(schema, name).map((value) => `${owner}:${value}`),
      ),
      ...Object.entries(OWNED_ROLES).flatMap(([owner, roles]) =>
        roles.map((role) => `${owner}:${role}`),
      ),
    ]);
    assert.deepEqual(
      [...lines.keys()].filter((key) => !known.has(key)),
      [],
    );
  });

  it("the CHECK vocabulary is the code's vocabulary", () => {
    const vocab = newestDefining(
      migrations,
      'CONSTRAINT "Document_retentionClass_known"',
    );
    assert.deepEqual(
      checkList(vocab.sql, "Document_retentionClass_known").sort(),
      [...RETENTION_CLASSES].sort(),
    );
  });

  it("the CHECK that allows a date lists exactly the dated classes", () => {
    const dated = newestDefining(
      migrations,
      'CONSTRAINT "Document_retentionUntil_dated_class"',
    );
    assert.deepEqual(
      checkList(dated.sql, "Document_retentionUntil_dated_class").sort(),
      [...DATED_RETENTION_CLASSES].sort(),
    );
  });

  // NEGATIVE CONTROLS: a guard that cannot fail proves nothing.
  it("notices an original type the function forgot, and tells a decided NULL from a missing line", () => {
    const sql =
      `CREATE OR REPLACE FUNCTION "document_retention_class_for"(a text, b text) AS $$ CASE a ` +
      `WHEN 'ASSET:INVOICE' THEN 'PERMANENT' WHEN 'ASSET:PHOTO' THEN NULL ELSE NULL END $$;`;
    const got = classLines(sql);
    assert.deepEqual(
      [...got],
      [
        ["ASSET:INVOICE", "PERMANENT"],
        ["ASSET:PHOTO", null],
      ],
    );
    assert.equal(got.has("ASSET:PHOTO"), true, "a decided NULL is a line");
    assert.equal(got.has("ASSET:MANUAL"), false, "a missing value is not");
  });

  it("reads the IN list of a CHECK, and fails on a missing constraint", () => {
    const sql = `ADD CONSTRAINT "X" CHECK ("c" IN ('A', 'B_1'));`;
    assert.deepEqual(checkList(sql, "X"), ["A", "B_1"]);
    assert.throws(() => checkList(sql, "Y"), /no Y/);
  });

  it("reads the newest definition, not the first", () => {
    const m = (name: string, v: string): Migration => ({
      name,
      sql: `FUNCTION "document_retention_class_for" ${v}`,
    });
    assert.equal(
      newestDefining(
        [m("2027_b", "NEW"), m("2026_a", "OLD"), { name: "2028_c", sql: "x" }],
        'FUNCTION "document_retention_class_for"',
      ).name,
      "2027_b",
    );
  });
});
