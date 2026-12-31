import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  knowledgeProjection,
  type CopyRow,
  type FactRow,
  type KnowledgeProjection,
} from "../../products/knowledge/knowledge.policy.js";
import {
  MedusaProductKnowledgeService,
  knowledgeRowsFor,
  projectKnowledgeEnabled,
} from "./medusa-product-knowledge.service.js";

/** Invented ids and values only. */
const FACTS: FactRow[] = [
  {
    field: "dosing",
    variantId: null,
    value: null,
    unit: null,
    status: "CONFLICTING_SOURCES",
    revision: 1,
    public: true,
    sourceType: null,
  },
  {
    field: "packSize",
    variantId: null,
    value: "100 ml",
    unit: null,
    status: "VERIFIED",
    revision: 1,
    public: true,
    sourceType: "MANUFACTURER_PAGE",
  },
];
const COPY: CopyRow[] = [
  {
    block: "lead",
    body: "Bevezető.",
    status: "APPROVED",
    revision: 2,
    basedOn: { dosing: 1, packSize: 1 },
    usedFields: [],
  },
];

function fakes(current: KnowledgeProjection | null, linked = true) {
  const writes: { id: string; body: KnowledgeProjection }[] = [];
  const reads: string[] = [];
  const service = new MedusaProductKnowledgeService(
    {
      findByProductId: async () =>
        linked ? ({ medusaProductId: "prod_kitalalt" } as never) : null,
    },
    {
      fetchProductKnowledge: async (id) => {
        reads.push(id);
        return current;
      },
      setProductKnowledge: async (id, body) => {
        writes.push({ id, body });
        return body;
      },
    },
  );
  return { service, writes, reads };
}

/**
 * A DEFINÍCIÓ-TÁBLA DUPLÁJA, KÉT KÉRDÉSRE (SEO P0 PR 8): a `public` kulcsok és a
 * natív célú kulcsok. Egy argumentumot nem néző dupla a natív kérdésre is a
 * publikus listát adná, és minden tényt natívnak látna.
 */
const natívKérdés = (args: unknown) =>
  Boolean(
    (args as { where?: { medusaNativeField?: unknown } }).where
      ?.medusaNativeField,
  );
const definiciok = (publikus: string[], nativ: string[] = []) => ({
  findMany: async (args: unknown) =>
    (natívKérdés(args) ? nativ : publikus).map((key) => ({ key })),
});

describe("the product knowledge projection, OS -> Medusa", () => {
  // D5 (kártya 4622f1ac): a konfliktus nem megy ki, és a mellette írt szöveg sem
  it("writes the contract body: the VERIFIED fact only; the lead written beside the conflict is held back", async () => {
    const { service, writes } = fakes(null);
    const outcome = await service.project(
      "p-kz",
      { facts: FACTS, copy: COPY },
      true,
    );
    assert.equal(outcome.action, "applied");
    assert.deepEqual(writes, [
      {
        id: "prod_kitalalt",
        body: {
          facts: [
            {
              field: "packSize",
              value: "100 ml",
              unit: null,
              status: "VERIFIED",
              source_type: "MANUFACTURER_PAGE",
              revision: 1,
              public: true,
            },
          ],
          copy: [],
        },
      },
    ]);
  });

  /**
   * THE DIFF BEFORE THE WRITE. WHAT TURNS IT RED: a projection that writes
   * every time (the report could no longer tell "already so" from "set now"),
   * or one that writes on a dry run.
   */
  it("the shop already holds it: unchanged, nothing written", async () => {
    const first = fakes(null);
    await first.service.project("p-kz", { facts: FACTS, copy: COPY }, true);
    const { service, writes } = fakes(first.writes[0]!.body);
    const outcome = await service.project(
      "p-kz",
      { facts: FACTS, copy: COPY },
      true,
    );
    assert.equal(outcome.action, "unchanged");
    assert.deepEqual(writes, []);
  });

  it("without apply it only plans", async () => {
    const { service, writes } = fakes(null);
    const outcome = await service.project(
      "p-kz",
      { facts: FACTS, copy: COPY },
      false,
    );
    assert.equal(outcome.action, "planned");
    assert.deepEqual(writes, []);
  });

  it("no knowledge row: skipped without asking the shop; not in the shop: skipped", async () => {
    const empty = fakes(null);
    assert.deepEqual(
      await empty.service.project("p", { facts: [], copy: [] }, true),
      { action: "skipped", reason: "no-knowledge" },
    );
    assert.deepEqual(empty.reads, []);
    const unlinked = fakes(null, false);
    assert.deepEqual(
      await unlinked.service.project("p", { facts: FACTS, copy: [] }, true),
      { action: "skipped", reason: "no-link" },
    );
    assert.deepEqual(unlinked.writes, []);
  });

  it("rows that project to nothing (drafts only) clear a record the shop still holds", async () => {
    const held = fakes({
      facts: [],
      copy: [{ block: "lead", body: "Régi.", revision: 1 }],
    });
    const outcome = await held.service.project(
      "p-kz",
      { facts: [], copy: [{ ...COPY[0]!, status: "DRAFT" }] },
      true,
    );
    assert.equal(outcome.action, "applied");
    assert.deepEqual(held.writes[0]!.body, { facts: [], copy: [] });
  });
});

describe("the knowledge rows the runner reads", () => {
  /**
   * THE COPY QUERY ASKS FOR `usedFields` (SEO P0 PR 1b; barracuda's preview,
   * point A). The table handle here is loosely typed, so the compiler does not
   * see a select that forgot the column (measured: removing it stays green).
   * Without it every block falls back to the product-wide rule in the shop,
   * while the panel counts per block, and nothing fails.
   *
   * WHAT TURNS IT RED: a select without one of the fields the rule reads.
   */
  /**
   * THE FACTS CARRY THEIR DEFINITION'S `public` FLAG (SEO P0 PR 2, decision 10).
   * The table handle is loosely typed, so a reader that skipped the
   * definitions would compile; this test is the guard. A fact with no
   * definition is not public.
   *
   * WHAT TURNS IT RED: the definitions are not asked for, or asked for
   * without the `public` filter, or a fact's flag ignores them.
   */
  it("every fact carries its definition's public flag", async () => {
    const kerdes: unknown[] = [];
    const tenyek = ["packSize", "application", "ismeretlenKulcs"].map(
      (field) => ({
        field,
        variantId: null,
        value: "x",
        unit: null,
        status: "VERIFIED",
        revision: 1,
        fieldResult: { status: "VERIFIED", sourceType: null, conflicts: null },
      }),
    );
    const rows = await knowledgeRowsFor(
      {
        productKnowledgeFact: { findMany: async () => tenyek },
        productCopy: { findMany: async () => [] },
        attributeDefinition: {
          findMany: async (args: unknown) => {
            kerdes.push(args);
            return natívKérdés(args) ? [] : [{ key: "packSize" }];
          },
        },
      },
      "p-kz",
    );
    assert.deepEqual(kerdes, [
      { where: { public: true, isActive: true }, select: { key: true } },
      {
        where: { medusaNativeField: { not: null }, isActive: true },
        select: { key: true },
      },
    ]);
    assert.deepEqual(
      rows.facts.map((f) => [f.field, f.public]),
      [
        ["packSize", true],
        ["application", false],
        ["ismeretlenKulcs", false],
      ],
    );
  });

  /**
   * THE FACT SELECT ASKS FOR `variantId` (SEO P0 PR 3), and the row keeps it.
   * Same loose handle as above: without the column every fact reads as the
   * product's, the variant's fact counts under the product's key, and the
   * projection's `variantId === null` filter lets it out.
   *
   * WHAT TURNS IT RED: the select without `variantId`, or a row that drops it.
   */
  it("the fact select asks for the variant, and a variant's fact keeps it", async () => {
    const asked: unknown[] = [];
    const rows = await knowledgeRowsFor(
      {
        productKnowledgeFact: {
          findMany: async (args: unknown) => {
            asked.push(args);
            return [
              {
                field: "weight",
                variantId: "v-a",
                value: "120",
                unit: "g",
                status: "VERIFIED",
                revision: 1,
                fieldResult: {
                  status: "VERIFIED",
                  sourceType: null,
                  conflicts: null,
                },
              },
            ];
          },
        },
        productCopy: { findMany: async () => [] },
        attributeDefinition: definiciok(["weight"]),
      },
      "p-kz",
    );
    const select = (asked[0] as { select: Record<string, unknown> }).select;
    assert.equal(select.variantId, true);
    assert.deepEqual(
      rows.facts.map((f) => [f.field, f.variantId]),
      [["weight", "v-a"]],
    );
  });

  /**
   * A NATIVE-FIELD FACT IS NOT KNOWLEDGE (SEO P0 PR 8, C2: one value, one
   * place). A weight fact goes to the Medusa variant's `weight`; a product-level
   * one used to reach product_knowledge as well. WHAT TURNS IT RED: the native
   * filter dropped, or applied to a field without a native target.
   */
  it("a fact whose definition has a native Medusa field is not a knowledge row", async () => {
    const tenyek = ["weight", "packSize"].map((field) => ({
      field,
      variantId: null,
      value: "120",
      unit: field === "weight" ? "g" : null,
      status: "VERIFIED",
      revision: 1,
      fieldResult: { status: "VERIFIED", sourceType: null, conflicts: null },
    }));
    const rows = await knowledgeRowsFor(
      {
        productKnowledgeFact: { findMany: async () => tenyek },
        productCopy: { findMany: async () => [] },
        attributeDefinition: definiciok(["weight", "packSize"], ["weight"]),
      },
      "p-kz",
    );
    assert.deepEqual(
      rows.facts.map((f) => f.field),
      ["packSize"],
    );
  });

  it("the copy select carries every field the publication rule reads", async () => {
    const asked: unknown[] = [];
    await knowledgeRowsFor(
      {
        productKnowledgeFact: { findMany: async () => [] },
        productCopy: {
          findMany: async (args: unknown) => {
            asked.push(args);
            return [];
          },
        },
        attributeDefinition: definiciok([]),
      },
      "p-kz",
    );
    const select = (asked[0] as { select: Record<string, boolean> }).select;
    for (const field of [
      "block",
      "body",
      "status",
      "revision",
      "basedOn",
      "usedFields",
    ])
      assert.equal(select[field], true, field);
  });

  it("the fact's source is read through the JEV pointer, never from the fact", async () => {
    const asked: unknown[] = [];
    const rows = await knowledgeRowsFor(
      {
        productKnowledgeFact: {
          findMany: async (args: unknown) => {
            asked.push(args);
            return [
              {
                field: "packSize",
                variantId: null,
                value: "100 ml",
                unit: null,
                status: "VERIFIED",
                revision: 1,
                public: true,
                fieldResult: {
                  status: "VERIFIED",
                  sourceType: "SUPPLIER_PAGE",
                  conflicts: null,
                },
              },
            ];
          },
        },
        productCopy: { findMany: async () => [] },
        attributeDefinition: definiciok(["packSize", "packageContents"]),
      },
      "p-kz",
    );
    assert.equal(rows.facts[0]!.sourceType, "SUPPLIER_PAGE");
    // only a person's fact leaves the OS (Product Knowledge step 2)
    assert.deepEqual((asked[0] as { where: unknown }).where, {
      productId: "p-kz",
      acceptedByRule: null,
    });
  });

  /**
   * KZ Amino stage run (#1431 comment 5972125293, finding 4): a fact resolved
   * from a conflict points at the conflict result, whose own source is null,
   * and it projected with `source_type: null`. WHAT TURNS IT RED: reading the
   * pointer's own `sourceType` for a resolved fact.
   */
  it("a resolved fact projects the chosen value's source, not the conflict's null", async () => {
    const rows = await knowledgeRowsFor(
      {
        productKnowledgeFact: {
          findMany: async () => [
            {
              field: "packageContents",
              variantId: null,
              value: "Üvegpalack pipettával",
              unit: null,
              status: "VERIFIED",
              revision: 2,
              public: true,
              fieldResult: {
                status: "CONFLICTING_SOURCES",
                sourceType: null,
                conflicts: [
                  {
                    value: "Üvegpalack pipettával",
                    sources: [
                      { sourceType: "OS_PRODUCT_MASTER" },
                      { sourceType: "MANUFACTURER_PAGE" },
                    ],
                  },
                  {
                    value: "Műanyag flakon",
                    sources: [{ sourceType: "SUPPLIER_PAGE" }],
                  },
                ],
              },
            },
          ],
        },
        productCopy: { findMany: async () => [] },
        attributeDefinition: definiciok(["packSize", "packageContents"]),
      },
      "p-kz",
    );
    assert.equal(rows.facts[0]!.sourceType, "MANUFACTURER_PAGE");
    assert.equal(
      knowledgeProjection(rows.facts, []).facts[0]!.source_type,
      "MANUFACTURER_PAGE",
    );
  });
});

/**
 * A DOSE WHOSE MODE IS DISPUTED STAYS IN THE OS (card c0625ab7): neither the
 * value nor a text built on it reaches the shop, and everything else does. The
 * dispute rule itself is measured beside `modeAllowsDose`.
 *
 * WHAT TURNS IT RED: the dispute not asked for, asked for another product,
 * applied to another field, or the row dropped (the text would look stale and
 * the product-wide rule would hold the other blocks back too).
 */
describe("a disputed dose is held back", () => {
  const fact = (field: string, more: object = {}) => ({
    productId: "p-kz",
    field,
    variantId: null,
    value: field === "dosing" ? "1 ml / 100 l" : "x",
    unit: null,
    status: "VERIFIED",
    revision: 1,
    acceptedByRule: null,
    fieldResult: { status: "VERIFIED", sourceType: null, conflicts: null },
    ...more,
  });
  const block = (name: string, usedFields: string[]) => ({
    block: name,
    body: `${name}.`,
    status: "APPROVED",
    revision: 1,
    basedOn: Object.fromEntries(usedFields.map((field) => [field, 1])),
    usedFields,
  });
  type Result = { status: string; value: string | null };
  async function read(
    accepted: ReturnType<typeof fact>[],
    results: Result[],
    copy = [block("lead", ["packSize"]), block("usage", ["dosing"])],
  ) {
    const asked: { field: unknown; productId: unknown }[] = [];
    const rows = await knowledgeRowsFor(
      {
        productKnowledgeFact: {
          findMany: async (args: { where: { field?: string } }) =>
            args.where.field === undefined
              ? accepted
              : accepted.filter((f) => f.field === args.where.field),
        },
        productEnrichmentFieldResult: {
          findMany: async (args: {
            where: { field: string; check: { productId: { in: string[] } } };
          }) => {
            asked.push({
              field: args.where.field,
              productId: args.where.check.productId.in,
            });
            return results.map((result) => ({
              ...result,
              check: { productId: "p-kz" },
            }));
          },
        },
        productCopy: { findMany: async () => copy },
        attributeDefinition: definiciok([
          "packSize",
          "dosing",
          "dosingText",
          "dosingAmount",
        ]),
      },
      "p-kz",
    );
    const sent = knowledgeProjection(rows.facts, rows.copy);
    return {
      asked,
      facts: sent.facts.map((f) => f.field),
      copy: sent.copy.map((c) => c.block),
      kept: rows.facts.map((f) => [f.field, f.value]),
    };
  }
  const both = [fact("dosing"), fact("packSize")];

  it("the latest run's sources disagree on the mode: the dose and the text built on it stay", async () => {
    const out = await read(both, [
      { status: "CONFLICTING_SOURCES", value: null },
    ]);
    assert.deepEqual(out.facts, ["packSize"]);
    assert.deepEqual(out.copy, ["lead"]);
    assert.deepEqual(out.kept, [
      ["dosing", "1 ml / 100 l"],
      ["packSize", "x"],
    ]);
    assert.deepEqual(out.asked, [{ field: "dosingMode", productId: ["p-kz"] }]);
  });

  it("nobody recorded a mode, or it is fixed: the dose goes", async () => {
    for (const results of [
      [],
      [{ status: "MISSING", value: null }],
      [{ status: "VERIFIED", value: "FIXED" }],
    ]) {
      const out = await read(both, results);
      assert.deepEqual(out.facts, ["dosing", "packSize"]);
      assert.deepEqual(out.copy, ["lead", "usage"]);
    }
  });

  it("an accepted mode that is not fixed keeps the dose; a person's FIXED lets it go", async () => {
    const mode = (value: string) => [...both, fact("dosingMode", { value })];
    const conflict = [{ status: "CONFLICTING_SOURCES", value: null }];
    assert.deepEqual((await read(mode("TEST_DEPENDENT"), [])).facts, [
      "packSize",
    ]);
    assert.deepEqual((await read(mode("FIXED"), conflict)).facts, [
      "dosing",
      "packSize",
    ]);
  });

  it("a dose in words is held back the same way, with or without the value beside it", async () => {
    const conflict = [{ status: "CONFLICTING_SOURCES", value: null }];
    const texts = [
      block("lead", ["packSize"]),
      block("usage", ["dosingText"]),
      block("body", ["dosingAmount"]),
    ];
    const words = [fact("dosingText"), fact("dosingAmount"), fact("packSize")];
    for (const accepted of [words, [fact("dosing"), ...words]]) {
      const held = await read(accepted, conflict, texts);
      assert.deepEqual(held.facts, ["packSize"]);
      assert.deepEqual(held.copy, ["lead"]);
      const goes = await read(accepted, [], texts);
      assert.deepEqual(goes.facts, accepted.map((f) => f.field).sort());
      assert.deepEqual(goes.copy, ["lead", "body", "usage"]);
    }
    // each of the two alone is enough to ask
    for (const field of ["dosingText", "dosingAmount"])
      assert.deepEqual((await read([fact(field)], conflict)).facts, []);
  });

  it("a product without an accepted dose asks nothing more", async () => {
    const out = await read(
      [fact("packSize"), fact("dosing", { variantId: "v-a" })],
      [{ status: "CONFLICTING_SOURCES", value: null }],
    );
    assert.deepEqual(out.asked, []);
    assert.deepEqual(out.facts, ["packSize"]);
  });
});

/**
 * A KAPCSOLO (`MEDUSA_PROJECT_KNOWLEDGE`, alapbol KI; kartya 8639ac2a). MI PIROSIT: ha a
 * "true"-tol eltero ertek bekapcsolna (egy elgepelt vagy "True" ertek egy jovahagyott S1
 * tenyt kiengedne a boltba); ha az alapertelmezes (nincs beallitva) BE lenne.
 */
describe("the product knowledge switch", () => {
  it("is on only for exactly 'true', and off when unset", () => {
    assert.equal(
      projectKnowledgeEnabled({ MEDUSA_PROJECT_KNOWLEDGE: "true" }),
      true,
    );
    for (const value of [
      "True",
      "TRUE",
      "1",
      "on",
      "yes",
      "",
      " true",
      "false",
    ])
      assert.equal(
        projectKnowledgeEnabled({ MEDUSA_PROJECT_KNOWLEDGE: value }),
        false,
        JSON.stringify(value),
      );
    assert.equal(projectKnowledgeEnabled({}), false);
  });
});
