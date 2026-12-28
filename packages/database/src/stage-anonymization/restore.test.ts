import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { configuredTokenIds, restoreStage } from "./restore.js";

const ID_A = "cmaaaaaaaaaaaaaaaaaaaaaaa";
const ID_B = "cmbbbbbbbbbbbbbbbbbbbbbbb";

describe("configuredTokenIds", () => {
  it("reads single ids and lists from the token id variables, and nothing else", () => {
    const { ids, notAnId } = configuredTokenIds({
      ACROPORA_WEBSHOP_MAIL_TOKEN_ID: ID_A,
      ACROPORA_CONTENT_AGENT_TOKEN_IDS: ` ${ID_B} , `,
      // a raw secret and a foreign variable are not id variables
      ACROPORA_AI_ACCESS_TOKEN: "svc_not-an-id",
      APNS_KEY_ID: ID_A,
      SUTYERAK_HANDOFF_TOKEN_ID: "",
    });
    assert.deepEqual(
      [...ids],
      [
        [ID_B, "ACROPORA_CONTENT_AGENT_TOKEN_IDS"],
        [ID_A, "ACROPORA_WEBSHOP_MAIL_TOKEN_ID"],
      ],
    );
    assert.deepEqual(notAnId, []);
  });

  it("names the variable holding something that is not a record id, never the value", () => {
    const { ids, notAnId } = configuredTokenIds({
      ACROPORA_WEBSHOP_TAX_TOKEN_ID: "svc_egy-nyers-ertek",
    });
    assert.equal(ids.size, 0);
    assert.deepEqual(notAnId, ["ACROPORA_WEBSHOP_TAX_TOKEN_ID"]);
  });

  it("covers every token id variable the environment template names", () => {
    const template = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../../../.env.example"),
      "utf8",
    );
    const names = [...template.matchAll(/^([A-Z0-9_]*TOKEN_IDS?)=/gm)].map(
      (match) => match[1] as string,
    );
    assert.ok(names.length >= 10, `found ${names.length} token id variables`);
    const { ids } = configuredTokenIds(
      Object.fromEntries(
        names.map((name, index) => [
          name,
          `cm${String(index).padStart(23, "0")}`,
        ]),
      ),
    );
    assert.equal(ids.size, names.length);
  });
});

/** A client that only answers the two questions the database guard asks. */
const fake = (name: string, anonymized: boolean) => {
  const queries: string[] = [];
  return {
    queries,
    $queryRawUnsafe: async <T>(query: string): Promise<T> => {
      queries.push(query);
      if (query.includes("current_database")) return [{ name }] as T;
      return [{ found: anonymized }] as T;
    },
    $executeRawUnsafe: async (): Promise<number> => {
      throw new Error("a refused restore must not write");
    },
    $transaction: async <T>(): Promise<T> => {
      throw new Error("a refused restore must not write");
    },
  };
};

describe("restoreStage refuses the wrong pair of databases before reading a row", () => {
  const refused = async (
    source: ReturnType<typeof fake>,
    target: ReturnType<typeof fake>,
    reason: RegExp,
  ) => {
    await assert.rejects(
      restoreStage({
        source,
        target,
        environment: {},
        apply: true,
        withUnas: false,
      }),
      reason,
    );
    assert.ok(
      [...source.queries, ...target.queries].every(
        (query) =>
          query.includes("current_database") || query.includes("EXISTS"),
      ),
    );
  };

  it("a source that is not a pre-run copy", () =>
    refused(
      fake("acropora_production", false),
      fake("acropora_staging", true),
      /pre_anon/,
    ));
  it("a target that is itself a pre-run copy", () =>
    refused(
      fake("stage_pre_anon_20270101", false),
      fake("stage_pre_anon_20270102", true),
      /stage database/,
    ));
  it("a source that is already anonymized", () =>
    refused(
      fake("stage_pre_anon_20270101", true),
      fake("acropora_staging", true),
      /already anonymized/,
    ));
  it("a target no run has been over, like production", () =>
    refused(
      fake("stage_pre_anon_20270101", false),
      fake("acropora_staging", false),
      /after the swap/,
    ));
});
