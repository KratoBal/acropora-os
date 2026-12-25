import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { modeAllowsDose } from "./ai-product-search.dosing-mode.js";
import { AiProductSearchRepository } from "./ai-product-search.repository.js";

const PERSON = null;
const RULE = "AUTO_V1";
const fact = (
  status: string,
  value: string | null,
  acceptedByRule: string | null,
) => ({ status, value, acceptedByRule });
const result = (status: string, value: string | null) => ({ status, value });
const CONFLICT = result("CONFLICTING_SOURCES", null);

/*
  A DISPUTED MODE TAKES THE DOSE AWAY (card f492ae16). WHAT TURNS IT RED: a conflict read as "no mode recorded"; a mode the
  accept rule left to a person not looked at; a person's decision overruled by the conflict they resolved.
*/
describe("modeAllowsDose", () => {
  it("nothing known of the mode, or FIXED: the dose may be said", () => {
    for (const [f, latest] of [
      [null, null],
      [null, result("VERIFIED", "FIXED")],
      [null, result("SUGGESTED", "FIXED")],
      [fact("VERIFIED", "FIXED", RULE), result("VERIFIED", "FIXED")],
      [fact("VERIFIED", "FIXED", RULE), null],
      [fact("SUGGESTED", "FIXED", PERSON), result("SUGGESTED", "FIXED")],
    ] as const)
      assert.equal(
        modeAllowsDose(f, latest),
        true,
        JSON.stringify([f, latest]),
      );
  });

  it("the sources disagree: not, accepted as a conflict or not", () => {
    assert.equal(modeAllowsDose(null, CONFLICT), false);
    assert.equal(
      modeAllowsDose(fact("CONFLICTING_SOURCES", null, PERSON), CONFLICT),
      false,
    );
    // accepted as a conflict: a later run without it does not settle it
    assert.equal(
      modeAllowsDose(fact("CONFLICTING_SOURCES", null, PERSON), null),
      false,
    );
  });

  it("another mode, or an unproven one, that nobody has accepted: not", () => {
    for (const latest of [
      result("VERIFIED", "TEST_DEPENDENT"),
      result("SUGGESTED", "TEST_DEPENDENT"),
      result("VERIFIED", "NO_DATA"),
      result("UNVERIFIED", null),
      result("POSSIBLE_WRONG_VALUE", null),
      result("UNVERIFIED", "FIXED"),
    ])
      assert.equal(modeAllowsDose(null, latest), false, JSON.stringify(latest));
  });

  it("an accepted other mode: not, a suggested one too", () => {
    for (const status of ["VERIFIED", "SUGGESTED"])
      assert.equal(
        modeAllowsDose(fact(status, "TEST_DEPENDENT", PERSON), null),
        false,
      );
  });

  it("a person's FIXED settles the conflict it was picked from; the rule's does not settle a later one", () => {
    assert.equal(
      modeAllowsDose(fact("VERIFIED", "FIXED", PERSON), CONFLICT),
      true,
    );
    assert.equal(
      modeAllowsDose(fact("VERIFIED", "FIXED", RULE), CONFLICT),
      false,
    );
  });
});

describe("AiProductSearchRepository: the dose beside its mode", () => {
  interface Mode {
    fact?: ReturnType<typeof fact>;
    /** Newest first, as the query asks for them. */
    results?: ReturnType<typeof result>[];
  }

  /** The fields each product's hit carries, and how often the modes were asked for. */
  async function carried(
    products: Record<string, { fields: string[] } & Mode>,
    visible = ["dosing", "dosingMode", "dosingTests"],
  ) {
    const ids = Object.keys(products);
    let ranked = false;
    let asked = 0;
    const queries: unknown[] = [];
    const repository = new AiProductSearchRepository();
    Object.defineProperty(repository, "database", {
      value: {
        $queryRaw: async () => {
          if (ranked) return [{ total: BigInt(ids.length) }];
          ranked = true;
          return ids.map((productId) => ({ productId, score: 1 }));
        },
        warehouse: { findFirst: async () => null },
        product: {
          findMany: async () =>
            ids.map((id) => ({
              id,
              knowledgeFacts: products[id]!.fields.map((field) => ({
                field,
                acceptedByRule: PERSON,
              })),
            })),
        },
        attributeDefinition: {
          findMany: async () => visible.map((key) => ({ key })),
        },
        productKnowledgeFact: {
          findMany: async (args: {
            where: { productId: { in: string[] } };
          }) => {
            asked += 1;
            queries.push(args);
            return args.where.productId.in.flatMap((productId) => {
              const mode = products[productId]!.fact;
              return mode ? [{ productId, ...mode }] : [];
            });
          },
        },
        productEnrichmentFieldResult: {
          findMany: async (args: {
            where: { check: { productId: { in: string[] } } };
          }) => {
            queries.push(args);
            return args.where.check.productId.in.flatMap((productId) =>
              (products[productId]!.results ?? []).map((row) => ({
                ...row,
                check: { productId },
              })),
            );
          },
        },
      },
    });
    const { rows } = await repository.search("x", 10);
    return {
      asked,
      queries,
      fields: Object.fromEntries(
        rows.map((row) => [row.id, row.knowledgeFacts!.map((f) => f.field)]),
      ),
    };
  }

  it("only the disputed product loses its dose, and only the dose", async () => {
    const { fields } = await carried({
      disputed: { fields: ["dosing", "dosingTests"], results: [CONFLICT] },
      acceptedConflict: {
        fields: ["dosing"],
        fact: fact("CONFLICTING_SOURCES", null, PERSON),
      },
      missing: { fields: ["dosing"] },
      fixed: {
        fields: ["dosing", "dosingMode"],
        fact: fact("VERIFIED", "FIXED", RULE),
        results: [result("VERIFIED", "FIXED")],
      },
    });
    assert.deepEqual(fields, {
      disputed: ["dosingTests"],
      acceptedConflict: [],
      missing: ["dosing"],
      fixed: ["dosing", "dosingMode"],
    });
  });

  it("the newest result counts, an older one does not", async () => {
    const { fields } = await carried({
      settled: {
        fields: ["dosing"],
        results: [result("VERIFIED", "FIXED"), CONFLICT],
      },
      nowDisputed: {
        fields: ["dosing"],
        results: [CONFLICT, result("VERIFIED", "FIXED")],
      },
    });
    assert.deepEqual(fields, { settled: ["dosing"], nowDisputed: [] });
  });

  it("a run that found no mode disputes nothing, and ends no dispute", async () => {
    const MISSING = result("MISSING", null);
    const { fields } = await carried({
      never: { fields: ["dosing"], results: [MISSING, MISSING] },
      fixedBefore: {
        fields: ["dosing"],
        results: [MISSING, result("VERIFIED", "FIXED")],
      },
      disputedBefore: { fields: ["dosing"], results: [MISSING, CONFLICT] },
    });
    assert.deepEqual(fields, {
      never: ["dosing"],
      fixedBefore: ["dosing"],
      disputedBefore: [],
    });
  });

  it("asks for the product's own mode, and for finished runs only, the newest first", async () => {
    const { queries } = await carried({ a: { fields: ["dosing"] } });
    const [facts, results] = queries as {
      where: Record<string, unknown>;
      orderBy?: unknown;
    }[];
    assert.deepEqual(facts!.where, {
      productId: { in: ["a"] },
      // a variant's mode is not the product's
      scopeKey: "",
      field: "dosingMode",
    });
    assert.deepEqual(results!.where, {
      field: "dosingMode",
      check: {
        productId: { in: ["a"] },
        run: { status: { in: ["COMPLETED", "LIMIT_REACHED"] } },
      },
    });
    assert.deepEqual(results!.orderBy, [
      { check: { checkedAt: "desc" } },
      { id: "desc" },
    ]);
  });

  it("with no dose to say, the modes are not asked for", async () => {
    assert.equal((await carried({ a: { fields: ["dosingTests"] } })).asked, 0);
    assert.equal(
      (await carried({ a: { fields: ["dosing"] } }, ["dosingTests"])).asked,
      0,
    );
  });
});
