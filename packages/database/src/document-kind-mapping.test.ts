import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * EVERY VALUE OF THE THREE ORIGINAL DOCUMENT TYPES MUST BE NAMED BY THE NEWEST `document_kind_for_type` (task
 * t-20261204-dokumodell-tar).
 *
 * The function maps `ServiceJobDocumentType`, `WorksheetDocumentType` and `AssetDocumentType` onto the shared `DocumentKind`, and
 * the mirror triggers call it on every write. An unknown value does not fail the upload (that would stop a photo for the sake of a
 * copy): it becomes OTHER, silently. So a new enum value with no line in the function would put, say, a new invoice type into
 * OTHER, and the retention step would treat it as one. This test is where that is loud.
 *
 * It reads TEXT (no database): the enum values from `schema.prisma`, the mapping from the newest migration that defines the
 * function. That the function applies and the triggers fire is the CI's `prisma migrate deploy` and the integration suite.
 */
const root = new URL("../prisma/", import.meta.url);

const MAPPED_ENUMS = [
  "ServiceJobDocumentType",
  "WorksheetDocumentType",
  "AssetDocumentType",
  // the partner order's documents, mirrored since step 2 (acrobot 66325)
  "PartnerOrderDocumentStep",
] as const;

function enumValues(schema: string, name: string): string[] {
  const match = new RegExp(`enum ${name} \\{([\\s\\S]*?)\\n\\}`).exec(schema);
  if (!match) throw new Error(`enum ${name} not found in the schema`);
  return match[1]!
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//"))
    .map((line) => line.split(/\s+/)[0]!);
}

/** The `WHEN '<value>'` literals of the newest migration that (re)defines the function. */
export function mappedTypes(
  migrations: readonly { name: string; sql: string }[],
): { name: string; values: string[] } {
  const defining = migrations
    .filter((m) => m.sql.includes('FUNCTION "document_kind_for_type"'))
    .sort((a, b) => a.name.localeCompare(b.name));
  const last = defining[defining.length - 1];
  if (!last) throw new Error("no migration defines document_kind_for_type");
  const body = last.sql.slice(
    last.sql.indexOf('FUNCTION "document_kind_for_type"'),
  );
  const end = body.indexOf("$$;");
  const values = [
    ...body
      .slice(0, end === -1 ? undefined : end)
      .matchAll(/WHEN '([A-Z_]+)'/g),
  ].map((m) => m[1]!);
  return { name: last.name, values };
}

export function unmapped(
  values: readonly string[],
  mapped: readonly string[],
): string[] {
  return values.filter((value) => !mapped.includes(value));
}

describe("the original document types and document_kind_for_type", () => {
  const schema = readFileSync(new URL("schema.prisma", root), "utf8");
  const migrations = readdirSync(new URL("migrations/", root), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      name: entry.name,
      sql: readFileSync(
        new URL(`migrations/${entry.name}/migration.sql`, root),
        "utf8",
      ),
    }));

  it("the newest mapping names every value of the three type enums", () => {
    const mapping = mappedTypes(migrations);
    for (const name of MAPPED_ENUMS) {
      const values = enumValues(schema, name);
      assert.ok(values.length >= 2, `${name} was read (not an empty list)`);
      assert.deepEqual(
        unmapped(values, mapping.values),
        [],
        `${name}, ${mapping.name}`,
      );
    }
  });

  // NEGATIVE CONTROL: the guard must be able to fail, or a green result proves nothing
  it("names a value the mapping forgot", () => {
    const { values } = mappedTypes([
      {
        name: "2026_a",
        sql: `CREATE OR REPLACE FUNCTION "document_kind_for_type"(p text) AS $$ CASE p WHEN 'PHOTO' THEN 'PHOTO' END $$;\nWHEN 'INVOICE'`,
      },
    ]);
    assert.deepEqual(
      values,
      ["PHOTO"],
      "a WHEN after the function body is not part of it",
    );
    assert.deepEqual(unmapped(["PHOTO", "INVOICE"], values), ["INVOICE"]);
  });

  it("reads the newest definition, not the first", () => {
    const fn = (v: string) =>
      `CREATE OR REPLACE FUNCTION "document_kind_for_type"(p text) AS $$ WHEN '${v}' $$;`;
    assert.deepEqual(
      mappedTypes([
        { name: "2027_b", sql: fn("NEW") },
        { name: "2026_a", sql: fn("OLD") },
        { name: "2028_c", sql: "unrelated" },
      ]),
      { name: "2027_b", values: ["NEW"] },
    );
  });
});
