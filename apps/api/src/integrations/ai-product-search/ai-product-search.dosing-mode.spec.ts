import assert from "node:assert/strict";
import { describe, it } from "node:test";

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
