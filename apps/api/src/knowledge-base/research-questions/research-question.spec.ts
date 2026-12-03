import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import { parseDiscoveryInput } from "../discovery/discovery-run.js";
import type { KnowledgeDiscoveryService } from "../discovery/discovery-run.service.js";
import {
  MAX_TERMS,
  RESULTS_PER_TERM,
  discoveryInputFor,
  parseResearchQuestion,
} from "./research-question.js";
import {
  ResearchQuestionService,
  type ResearchQuestionStore,
} from "./research-question.service.js";

/*
  A KUTATÁSI KÉRDÉS (kártya 77f91576, R1). MI PIROSÍT: ha egy rossz alakú kérdés vagy kifejezés átmegy (és a felderítés utasítaná
  vissza, a kérdés felvétele után); ha a felderítés bemenete a felderítés saját ellenőrzésén elbukna; ha a futás nem a kérdéshez
  kötődik; ha egy nem induló felderítés (kikapcsolva, már fut) elvinné a kérdést, vagy a váratlan hibát elnyelné.
*/
const question = "Mennyi foszfát ideális egy SPS-akváriumban?";

describe("parseResearchQuestion", () => {
  it("takes a question with its terms, trimmed, with repeated terms once", () => {
    assert.deepEqual(
      parseResearchQuestion({
        question: `  ${question}  `,
        searchTerms: [" phosphate coral ", "Phosphate coral", "SPS  phosphate"],
      }),
      {
        ok: true,
        value: { question, searchTerms: ["phosphate coral", "SPS phosphate"] },
      },
    );
  });

  it("CONTROL: lists every problem: a short question, no list, an empty, comma or pipe term, too many terms", () => {
    const bad = parseResearchQuestion({ question: "ok?", searchTerms: "x" });
    assert.equal(bad.ok, false);
    if (!bad.ok)
      assert.deepEqual(
        bad.problems.map((p) => p.split(":")[0]),
        ["question", "searchTerms"],
      );
    for (const term of ["", "a", "phosphate, coral", "coral|reef"]) {
      const out = parseResearchQuestion({ question, searchTerms: [term] });
      assert.equal(out.ok, false, JSON.stringify(term));
    }
    const many = parseResearchQuestion({
      question,
      searchTerms: Array.from({ length: MAX_TERMS + 1 }, (_, i) => `term ${i}`),
    });
    assert.equal(many.ok, false);
    assert.equal(
      parseResearchQuestion({ question, searchTerms: [] }).ok,
      false,
    );
  });
});

describe("discoveryInputFor", () => {
  it("builds one OpenAlex and one Europe PMC query per term, and the discovery's own check accepts it", () => {
    const input = discoveryInputFor({
      question,
      searchTerms: ["phosphate coral", "SPS phosphate"],
    });
    assert.deepEqual(input, {
      label: question,
      openalex: [
        { search: "phosphate coral", maxResults: RESULTS_PER_TERM },
        { search: "SPS phosphate", maxResults: RESULTS_PER_TERM },
      ],
      europePmc: [
        { query: "phosphate coral", maxResults: RESULTS_PER_TERM },
        { query: "SPS phosphate", maxResults: RESULTS_PER_TERM },
      ],
    });
    assert.equal(parseDiscoveryInput(JSON.stringify(input)).ok, true);
  });

  it("a long question is cut to the run's 120-character label, and the discovery still accepts it", () => {
    const long = `${"Mennyi foszfát ".repeat(20)}?`;
    const input = discoveryInputFor({
      question: long,
      searchTerms: ["phosphate"],
    });
    assert.equal(input.label.length, 120);
    assert.equal(parseDiscoveryInput(JSON.stringify(input)).ok, true);
  });
});

const user = { id: "u-1" } as AuthenticatedUser;

function harness(start: KnowledgeDiscoveryService["start"]) {
  const created: { value: unknown; by: string }[] = [];
  const calls: { body: unknown; questionId: string | null }[] = [];
  const store: ResearchQuestionStore = {
    create: async (value, by) => {
      created.push({ value, by });
      return { id: "q-1" };
    },
    find: async (id) =>
      id === "q-1" ? { question, searchTerms: ["phosphate coral"] } : null,
    list: async () => [],
  };
  const discovery = {
    start: async (
      body: unknown,
      u: AuthenticatedUser,
      questionId: string | null = null,
    ) => {
      calls.push({ body, questionId });
      return start(body, u, questionId);
    },
  } as unknown as KnowledgeDiscoveryService;
  return {
    service: new ResearchQuestionService(discovery, store),
    created,
    calls,
  };
}

describe("ResearchQuestionService", () => {
  const body = { question, searchTerms: ["phosphate coral"] };

  it("stores the question, starts the discovery tied to it, and answers with the run", async () => {
    const h = harness(async () => ({ id: "run-1", status: "RUNNING" }));
    assert.deepEqual(await h.service.create(body, user), {
      id: "q-1",
      discovery: { started: true, runId: "run-1" },
    });
    assert.deepEqual(h.created, [
      { value: { question, searchTerms: ["phosphate coral"] }, by: "u-1" },
    ]);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0]!.questionId, "q-1");
    assert.equal((h.calls[0]!.body as { label: string }).label, question);
  });

  it("a discovery that may not start (switched off, or one already running) keeps the question and says why", async () => {
    for (const error of [
      new ForbiddenException(
        "A kutatási forrás-felderítés ki van kapcsolva (KNOWLEDGE_DISCOVERY).",
      ),
      new ConflictException("Már fut egy felderítés; egyszerre egy futhat."),
    ]) {
      const h = harness(async () => {
        throw error;
      });
      const out = await h.service.create(body, user);
      assert.deepEqual(out, {
        id: "q-1",
        discovery: { started: false, reason: error.message },
      });
      assert.equal(h.created.length, 1);
    }
  });

  it("CONTROL: an unexpected failure of the discovery is not swallowed", async () => {
    const h = harness(async () => {
      throw new Error("adatbázis elérhetetlen");
    });
    await assert.rejects(
      h.service.create(body, user),
      /adatbázis elérhetetlen/,
    );
  });

  it("CONTROL: a bad question is refused before anything is stored or started", async () => {
    const h = harness(async () => ({ id: "run-1", status: "RUNNING" }));
    await assert.rejects(
      h.service.create({ question: "?", searchTerms: [] }, user),
    );
    assert.deepEqual([h.created.length, h.calls.length], [0, 0]);
  });

  it("starts a stored question's discovery again, tied to it; an unknown question is 404", async () => {
    const h = harness(async () => ({ id: "run-2", status: "RUNNING" }));
    assert.deepEqual(await h.service.startDiscovery("q-1", user), {
      id: "run-2",
      status: "RUNNING",
    });
    assert.equal(h.calls[0]!.questionId, "q-1");
    await assert.rejects(
      h.service.startDiscovery("nincs", user),
      NotFoundException,
    );
  });
});
