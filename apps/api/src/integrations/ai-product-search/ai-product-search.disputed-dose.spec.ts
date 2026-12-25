import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  doseStands,
  type DoseResult,
} from "./ai-product-search.disputed-dose.js";
import { AiProductSearchRepository } from "./ai-product-search.repository.js";

const DOSE = "1 ml/100 L/day";
const PAGE = "https://gyarto.example.invalid/amino";
const OTHER_PAGE = "https://gyarto.example.invalid/impresszum";
const RULE = "AUTO_V1";

const result = (
  status: string,
  value: string | null = null,
  read: string[] = [PAGE],
): DoseResult => ({ status, value, read });
const ACCEPTED = result("VERIFIED", DOSE);
const CONFLICT = result("CONFLICTING_SOURCES");
/** The run did not reach the page; it says nothing of the dose. */
const NOT_READ = result("MISSING", null, []);
/** The page was read, and no dose came from it. */
const READ_WITHOUT = result("MISSING");

const byRule = { value: DOSE, acceptedByRule: RULE, pages: [PAGE] };
const byPerson = { ...byRule, acceptedByRule: null };

/*
  A DOSE ONLY THE RULE ACCEPTED, AND A LATER RUN (task t-20261225-vitatott-adag). WHAT TURNS IT RED: a later conflict, another
  value or a page without the dose lets the old one out; a run that could not read the page takes it away, or hides an earlier
  conflict; a person's decision is overruled.
*/
describe("doseStands", () => {
  it("the newest result says the same dose: it stands", () => {
    assert.equal(doseStands(byRule, [ACCEPTED]), true);
    assert.equal(doseStands(byRule, [ACCEPTED, CONFLICT]), true);
  });

  it("the sources disagree now, or say another dose: it does not", () => {
    for (const later of [
      CONFLICT,
      // found on other pages than the dose's own: it still says something
      result("CONFLICTING_SOURCES", null, [OTHER_PAGE]),
      result("VERIFIED", "2 ml/100 L/day"),
      result("UNVERIFIED"),
      result("POSSIBLE_WRONG_VALUE"),
      result("SUGGESTED", DOSE),
    ])
      assert.equal(
        doseStands(byRule, [later, ACCEPTED]),
        false,
        JSON.stringify(later),
      );
  });

  it("the page was read again and gave no dose: it does not", () => {
    assert.equal(doseStands(byRule, [READ_WITHOUT, ACCEPTED]), false);
  });

  it("the page was not read: nothing was learned, the result before it counts", () => {
    assert.equal(doseStands(byRule, [NOT_READ, ACCEPTED]), true);
    // the brand's imprint was read, the product's page was not
    assert.equal(
      doseStands(byRule, [result("MISSING", null, [OTHER_PAGE]), ACCEPTED]),
      true,
    );
    assert.equal(doseStands(byRule, [NOT_READ, CONFLICT, ACCEPTED]), false);
    assert.equal(
      doseStands(byRule, [NOT_READ, NOT_READ, READ_WITHOUT, ACCEPTED]),
      false,
    );
  });

  it("with no result that says anything, it does not", () => {
    assert.equal(doseStands(byRule, []), false);
    assert.equal(doseStands(byRule, [NOT_READ]), false);
  });

  it("a person's dose stands, whatever a later run found", () => {
    for (const results of [[], [CONFLICT, ACCEPTED], [READ_WITHOUT]])
      assert.equal(doseStands(byPerson, results), true);
  });
});

describe("AiProductSearchRepository: a dose the rule accepted", () => {
  const evidence = [
    { sourceKind: "MANUFACTURER", sourceRef: PAGE, accepted: true },
    { sourceKind: "MANUFACTURER", sourceRef: OTHER_PAGE, accepted: false },
  ];

  async function searched(
    products: Record<string, { rule: string | null; results: DoseResult[] }>,
  ) {
    const queries: {
      where: Record<string, unknown>;
      orderBy?: unknown;
      select?: unknown;
    }[] = [];
    let ranked = false;
    const ids = Object.keys(products);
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
              knowledgeFacts: ["dosing", "dosingTests"].map((field) => ({
                field,
                value: DOSE,
                acceptedByRule: products[id]!.rule,
              })),
            })),
        },
        attributeDefinition: {
          findMany: async () => [{ key: "dosing" }, { key: "dosingTests" }],
        },
        productKnowledgeFact: {
          findMany: async (args: {
            where: { field: string; productId: { in: string[] } };
          }) => {
            if (args.where.field !== "dosing") return [];
            queries.push(args);
            return args.where.productId.in.map((productId) => ({
              productId,
              value: DOSE,
              acceptedByRule: products[productId]!.rule,
              fieldResult: { evidence },
            }));
          },
        },
        productEnrichmentFieldResult: {
          findMany: async (args: {
            where: { field: string; check: { productId: { in: string[] } } };
          }) => {
            if (args.where.field !== "dosing") return [];
            queries.push(args);
            return args.where.check.productId.in.flatMap((productId) =>
              products[productId]!.results.map(({ status, value, read }) => ({
                status,
                value,
                check: { productId, fetches: read.map((url) => ({ url })) },
              })),
            );
          },
        },
      },
    });
    const { rows } = await repository.search("x", 10);
    return {
      queries,
      fields: Object.fromEntries(
        rows.map((row) => [row.id, row.knowledgeFacts!.map((f) => f.field)]),
      ),
    };
  }

  it("goes out only while no later run disputes it; the other facts stay", async () => {
    const { fields } = await searched({
      same: { rule: RULE, results: [ACCEPTED] },
      disputed: { rule: RULE, results: [CONFLICT, ACCEPTED] },
      gone: { rule: RULE, results: [READ_WITHOUT, ACCEPTED] },
      notRead: { rule: RULE, results: [NOT_READ, ACCEPTED] },
      // an address the accepted dose did not come from
      imprint: {
        rule: RULE,
        results: [result("MISSING", null, [OTHER_PAGE]), ACCEPTED],
      },
      person: { rule: null, results: [CONFLICT, ACCEPTED] },
    });
    assert.deepEqual(fields, {
      same: ["dosing", "dosingTests"],
      disputed: ["dosingTests"],
      gone: ["dosingTests"],
      notRead: ["dosing", "dosingTests"],
      imprint: ["dosing", "dosingTests"],
      person: ["dosing", "dosingTests"],
    });
  });

  it("asks only for the rule's doses, the product's own, in finished runs, the newest first", async () => {
    const { queries } = await searched({
      a: { rule: RULE, results: [ACCEPTED] },
      b: { rule: null, results: [ACCEPTED] },
    });
    const [facts, results] = queries;
    assert.equal(queries.length, 2);
    assert.deepEqual(facts!.where, {
      productId: { in: ["a"] },
      scopeKey: "",
      field: "dosing",
    });
    assert.deepEqual(results!.where, {
      field: "dosing",
      check: {
        productId: { in: ["a"] },
        run: { status: { in: ["COMPLETED", "LIMIT_REACHED"] } },
      },
    });
    assert.deepEqual(results!.orderBy, [
      { check: { checkedAt: "desc" } },
      { id: "desc" },
    ]);
    // a page the run could not open is not a page it read
    assert.deepEqual(
      (
        results!.select as {
          check: { select: { fetches: { where: unknown } } };
        }
      ).check.select.fetches.where,
      { outcome: "FETCHED" },
    );
    assert.deepEqual(
      (await searched({ b: { rule: null, results: [] } })).queries,
      [],
    );
  });
});
